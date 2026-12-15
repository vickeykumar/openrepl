package server

import (
	"bytes"
	"containers"
	"context"
	"encoding/json"
	"fmt"
	"html/template"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"sync/atomic"
	"time"
	"strings"

	"github.com/gorilla/websocket"
	"github.com/pkg/errors"

	"gateway"
	"webtty"
	"filebrowser"
	"fileload"
	"meters"
	"utils"
	"cookie"
	"io"
	"io/ioutil"
	"encoding/base64"
	"crypto/sha256"
	"os"
	"archive/zip"
	"path/filepath"
	"encoder"
)


// reservedParams are decided by the server from who the user is. What the browser sends (the
// arguments of the connection and the payload of its init message) must not be able to name them:
// usermode=admin would give a guest the admin's REPL, which has no sandbox, and homedir or uid
// would put a guest in another user's workspace.
var reservedParams = []string{utils.UidKey, utils.HOME_DIR_KEY, utils.USER_PRIVILEGE_KEY, utils.HomeSigKey}

// launchParams are the parameters a REPL is started with: what the browser asked for, then what the
// server decided about the user, which wins.
func launchParams(query url.Values, requestPayload, initPayload map[string]string) url.Values {
	params := url.Values{}
	for k, v := range query {
		params[k] = v
	}
	updateparams(&params, initPayload)
	for _, k := range reservedParams {
		params.Del(k)
	}
	updateparams(&params, requestPayload)
	return params
}

func updateparams(params *url.Values, payload map[string]string) {
	for key, value := range payload {
		params.Set(key,value)
	}
}

func (server *Server) fetchRequestedPayload(w http.ResponseWriter, r *http.Request) (req_payload map[string]string) {
	req_payload = make(map[string]string)
	if isTrusted(r) {
		// On a worker the gateway has already decided who the user is.
		uid, homedir, privilege := server.trustedIdentity(r)
		req_payload[utils.UidKey] = uid
		req_payload[utils.HOME_DIR_KEY] = homedir
		req_payload[utils.USER_PRIVILEGE_KEY] = privilege
		return
	}
	uid, homedir := server.requestIdentity(w, r)
	req_payload[utils.UidKey] = uid
	req_payload[utils.HOME_DIR_KEY] = homedir
	if IsUserAdmin(w, r) {
		req_payload[utils.USER_PRIVILEGE_KEY] = utils.ADMIN
	} else {
		req_payload[utils.USER_PRIVILEGE_KEY] = utils.GUEST
	}
	return
}

func (server *Server) generateHandleWS(ctx context.Context, cancel context.CancelFunc, counter *counter, commands ...string) http.HandlerFunc {
	once := new(int64)

	go func() {
		select {
		case <-counter.timer().C:
			cancel()
		case <-ctx.Done():
		}
	}()

	return func(w http.ResponseWriter, r *http.Request) {
		var command string
		if len(commands) > 0 {
			command = commands[0]
		}
		if server.options.Once {
			success := atomic.CompareAndSwapInt64(once, 0, 1)
			if !success {
				http.Error(w, "Server is shutting down", http.StatusServiceUnavailable)
				return
			}
		}

		num := counter.add(1)
		// the dashboard's live map counts the terminals of each program
		replName := replLabel(command)
		meters.GaugeAdd(meters.Repl+replName, 1)
		wieght := containers.GetCommandWieght(command)
		totalWieght := counter.addWieght(int(wieght))
		closeReason := "unknown reason"
		closeCode := websocket.CloseNormalClosure

		defer func() {
			meters.GaugeAdd(meters.Repl+replName, -1)
			num := counter.done()
			totalWieght := counter.removeWieght(int(wieght))
			log.Printf(
				"Connection closed by %s: %s, connections: %d/%d, TotalUsage(MB): %d",
				closeReason, r.RemoteAddr, num, server.options.MaxConnection, totalWieght,
			)

			if server.options.Once {
				cancel()
			}
		}()

		if r.Method != "GET" {
			http.Error(w, "Method not allowed", 405)
			return
		}

		req_payload := server.fetchRequestedPayload(w, r)
		if err := server.waitWorkspace(r, req_payload[utils.HOME_DIR_KEY]); err != nil {
			http.Error(w, "workspace is synchronizing, please try again", http.StatusServiceUnavailable)
			return
		}
		// any cookie needs to be saved before upgrading to websocket
		conn, err := server.upgrader.Upgrade(w, r, nil)
		if err != nil {
			closeReason = err.Error()
			log.Println("Can not upgrade connection: " + closeReason)
			return
		}
		
		peer := newPeerEnd()
		defer func() {
			log.Println("close status: ", closeCode)
			writeEndNotice(conn, closeCode, closeReason)
			conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(closeCode , closeReason), time.Now().Add(time.Second))
			// Let the client answer the close before the connection goes, so it is not reset under it; but do not
			// wait a fixed time: the answer usually comes in milliseconds, and a client that does not answer is
			// let go after 2 s.
			peer.waitForReply(conn, 2*time.Second)
			conn.Close()
		}()

		// placed this statement here as we need to notify the closereason and close
		if int64(server.options.MaxConnection) != 0 {
			if num > server.options.MaxConnection || totalWieght > server.options.MaxConnection {
				closeReason = "exceeding max number of connections"
				WriteMessageToTerminal(conn, closeReason+", Please try after sometimes. ")
				return
			}
		}
		
		log.Printf("New client (uid: %s) connected: %s, connections: %d/%d, TotalUsage(MB): %d",
			req_payload[utils.UidKey], r.RemoteAddr, num, server.options.MaxConnection, totalWieght,
		)

		log.Println("Connection upgraded successfully: ")
		err = server.processWSConn(ctx, conn, peer, r, command, req_payload)

		switch err {
		case ctx.Err():
			closeReason = "cancelation"
		case webtty.ErrSlaveClosed:
			closeReason = server.factory.Name()
		case errParentEnded:
			// the terminal this one was forked from ended (forks.go); the page says so
			closeReason = server.factory.Name() + ": parent ended"
		case errSlaveKilled:
			closeReason = server.factory.Name() + ": killed"
		case errSessionEnded:
			closeReason = gateway.EndedReason
		case webtty.ErrMasterClosed:
			closeReason = "client"
		default:
			closeReason = fmt.Sprintf("an error: %s", err)
		}
		log.Println("WS connection closed due to: " + closeReason)
	}
}


// process websocket connection for uid (user)
// req_payload is initial payload carried by request
// Note: Any time consuming API in this same routing will lead to performance issue with websocket
func (server *Server) processWSConn(ctx context.Context, conn *websocket.Conn, peer *peerEnd, r *http.Request, command string, req_payload map[string]string) error {
	conn.SetWriteDeadline(time.Now().Add(utils.DEADLINE_MINUTES * time.Minute)) // only 15 min sessions for services are allowed

	// An admin who ends the session cancels the request (gateway/terminals.go).
	ctx, endTerminal := context.WithCancel(ctx)
	defer endTerminal()
	go func() {
		select {
		case <-r.Context().Done():
			endTerminal()
		case <-ctx.Done():
		}
	}()

	typ, initLine, err := conn.ReadMessage()
	if err != nil {
		return errors.Wrapf(err, "failed to authenticate websocket connection")
	}
	if typ != websocket.TextMessage {
		return errors.New("failed to authenticate websocket connection: invalid message type")
	}
	log.Println("init message read: ", typ, string(initLine))
	var init InitMessage
	err = json.Unmarshal(initLine, &init)
	if err != nil {
		return errors.Wrapf(err, "failed to authenticate websocket connection")
	}
	if init.AuthToken != server.credentialFor(r) {
		return errors.New("failed to authenticate websocket connection")
	}

	queryPath := "?"
	if server.options.PermitArguments && init.Arguments != "" {
		queryPath = init.Arguments
	}

	query, err := url.Parse(queryPath)
	if err != nil {
		return errors.Wrapf(err, "failed to parse arguments")
	}
	// the user's identity and privilege come from the server, not from the browser
	params := launchParams(query.Query(), req_payload, init.Payload)
	//log.Println("updated params: ", params)

	var slave Slave
	slave, err = server.factory.NewWithCommand(command, params)
	if err != nil {
		if startRefusedByParent(err, params) {
			// a fork of a terminal that is not there: the page says so, not "could not start"
			log.Printf("fork of terminal %d refused: %v", forkParent(params), err)
			return errParentEnded
		}
		return errors.Wrapf(err, "failed to create backend")
	}
	defer slave.Close()

	// Let a fork link opened from another session find this process.
	defer server.announce(r).jidOpen(slave.WindowTitleVariables()["pid"])()

	titleVars := server.titleVariables(
		[]string{"server", "master", "slave"},
		map[string]map[string]interface{}{
			"server": server.serverTitleVariables(command),
			"master": map[string]interface{}{
				"remote_addr": conn.RemoteAddr(),
			},
			"slave": slave.WindowTitleVariables(),
		},
	)

	titleBuf := new(bytes.Buffer)
	err = server.titleTemplate.Execute(titleBuf, titleVars)
	if err != nil {
		return errors.Wrapf(err, "failed to fill window title template")
	}
	log.Println("template executed successfully: ", titleVars)
	opts := []webtty.Option{
		webtty.WithWindowTitle(titleBuf.Bytes()),
	}
	if server.options.PermitWrite {
		opts = append(opts, webtty.WithPermitWrite())
	}
	if server.options.EnableReconnect {
		opts = append(opts, webtty.WithReconnect(server.options.ReconnectTime))
	}
	if server.options.Width > 0 {
		opts = append(opts, webtty.WithFixedColumns(server.options.Width))
	}
	if server.options.Height > 0 {
		opts = append(opts, webtty.WithFixedRows(server.options.Height))
	}
	if server.options.Preferences != nil {
		opts = append(opts, webtty.WithMasterPreferences(server.options.Preferences))
	}

	tty, err := webtty.New(&wsWrapper{Conn: conn, peer: peer}, slave, opts...)
	if err != nil {
		return errors.Wrapf(err, "failed to create webtty")
	}

	homedir := req_payload[utils.HOME_DIR_KEY]
	root := homedir
	deferwatch := utils.Iscompiled(params)
	if deferwatch {
		// watch only parent/filename being run, will betaken care by browser
		filename := utils.GetIdeFileName(params)
		if filename != "" {
			root = filename
		}
	}
	// defer any browser notifications till compilation and execution is done, (performance)
	fb, err := filebrowser.New(root, tty, true, deferwatch)
	if err != nil {
		log.Println("failed to create filebrowser: ", err)
		//error in filebrowser, let the user delete unwanted files and reconnect again
		WriteMessageToTerminal(conn, err.Error())
		return err
	} else {
		fb.StartWatching()
	}
	defer fb.Close()


	log.Println("running webtty: ")
	peer.reading() // from here the terminal's own reader reads the connection, and sees the client's close
	err = tty.Run(ctx)
	if err == context.Canceled && r.Context().Err() != nil {
		return errSessionEnded
	}
	if ppid := forkParent(params); ppid != -1 {
		status := ""
		if es, ok := slave.(interface{ ExitStatus() string }); ok {
			status = es.ExitStatus()
		}
		if forkEnded(ppid, err, status) {
			return errParentEnded
		}
	}
	if err == webtty.ErrSlaveClosed {
		// tell the browser when the program was killed (usually the memory limit)
		if er, ok := slave.(interface{ ExitReason() string }); ok && er.ExitReason() == "killed" {
			return errSlaveKilled
		}
	}

	return err
}

// errSlaveKilled means the command ended because it was killed, which is how
// the container's memory limit stops a program.
var errSlaveKilled = errors.New("slave killed")

// errSessionEnded means an admin ended the session while this terminal ran.
var errSessionEnded = errors.New("session ended")

func (server *Server) errorHandler(w http.ResponseWriter, r *http.Request, status int) {
	w.WriteHeader(status)
	if status == http.StatusNotFound {
		indexVars := map[string]interface{}{
			"title": "404 Page Not Found",
			"body":  template.HTML("<h1>404 Page Not Found</h1>"),
		}
		indexTemplate, err := template.New("index").Parse(CommonTemplate)
		if err != nil {
			log.Println("index template parse failed") // must be valid
			w.Write([]byte("404 Page Not Found"))
			return
		}
		indexBuf := new(bytes.Buffer)
		err = indexTemplate.Execute(indexBuf, indexVars)
		if err != nil {
			http.Error(w, "Internal Server Error", 500)
			return
		}

		w.Write(indexBuf.Bytes())
	}
}

func (server *Server) handleIndex(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-cache") // the page is made for the visitor (their cookie, their settings): it is asked for again each time
	if _, isLangPage := langPageFor(r.URL.Path); r.URL.Path != "/" && r.URL.Path != "/practice" && !isLangPage {
		server.errorHandler(w, r, http.StatusNotFound)
		return
	}
	uid := cookie.Get_Uid(r)
	var homedir string
	if ownsWorkspace(r) {
		// we need this here as first API to be hit to generate homedir and save it to cookie
		_, homedir = server.requestIdentity(w, r)
	} else {
		// The session runs on a worker, which creates the workspace itself.
		// Still refresh the guest session cookie as the call above would.
		cookie.UpdateGuestSessionCookieAge(w, r, utils.DEADLINE_MINUTES*60)
	}
	defer func () {
                if uid == "" && homedir != "" {
                                // reset the job to delete the guests working dir after a certain deadline 
                                jobname := utils.REMOVE_JOB_KEY+homedir
                                utils.GottyJobs.ResetJob(jobname, utils.DEADLINE_MINUTES*time.Minute, func() {
                                        utils.RemoveDir(homedir)
                                })
                }
        }()

	titleVars := server.titleVariables(
		[]string{"server", "master"},
		map[string]map[string]interface{}{
			"server": server.options.TitleVariables,
			"master": map[string]interface{}{
				"remote_addr": r.RemoteAddr,
			},
		},
	)

	titleBuf := new(bytes.Buffer)
	err := server.titleTemplate.Execute(titleBuf, titleVars)
	if err != nil {
		http.Error(w, "Internal Server Error", 500)
		log.Println("Error while executing title template: ",err.Error())
		return
	}

	indexVars := map[string]interface{}{
		"title": titleBuf.String(),
		"Page":  indexPageFor(r), // title, meta tags and hero for "/" or a language page (T12)
	}

	indexBuf := new(bytes.Buffer)
	err = server.indexTemplate.Execute(indexBuf, indexVars)
	if err != nil {
		http.Error(w, "Internal Server Error", 500)
		log.Println("Error while executing Index template: ",err.Error())
		return
	}

	w.Write(indexBuf.Bytes())
}

func (server *Server) handleAuthToken(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	w.Header().Set("Content-Type", "application/javascript")
	// @TODO hashing?
	w.Write([]byte("var gotty_auth_token = '" + server.options.Credential + "';"))
}

func (server *Server) handleConfig(w http.ResponseWriter, r *http.Request) {
	noStore(w) // it carries the visitor's own secret and sets their cookie
	w.Header().Set("Content-Type", "application/javascript")
	w.Write([]byte("var gotty_term = '" + server.options.Term + "';"))
	
	w.Write(firebaseConfigJS())

    _, secret := cookie.GetOpenApiAccessToken(r) 
	// check if already a secret present from prev active session.
	if string(secret)=="" {
		secret = encoder.GenerateLargePrime().Bytes()
	}
    access_token, err := encoder.Encrypt([]byte(openAIToken()), secret)
    if err == nil {
    	err = cookie.SetOpenApiAccessToken(w, r, access_token, secret)
    	if err != nil {
    		log.Println("Error: saving access_token: ", err)
    	}
    	w.Write([]byte("var openai_access_token = '" + string(access_token) + "';"))
    	// the page offers the OpenRouter models only when the server can call them
    	w.Write([]byte("\nvar openrouter_enabled = " + strconv.FormatBool(utils.OpenRouterKey() != "") + ";"))
    	// and the Workers AI models only when the token and the account id are both set
    	w.Write([]byte("\nvar cloudflare_enabled = " + strconv.FormatBool(utils.CloudflareEnabled()) + ";"))
    } else {
    	log.Println("Error: encrypting access_token: ", err)
    }
}

// noFirebaseConfig is what /config.js says when the server has no Firebase config: nothing of any project, and a line in the
// console of the page that says what to do. The pages that sign in or share a session cannot work without one.
const noFirebaseConfig = "\nconst firebaseconfig = null;\nconsole.error(\"OpenREPL: this server has no Firebase config. Set OPENREPL_FIREBASE_CONFIG (README, Environment).\");\n\n"

// firebaseConfigJS is the part of config.js that defines `firebaseconfig`: the one OPENREPL_FIREBASE_CONFIG names. There is no
// built-in project: a server started without one must not quietly use somebody else's (the production project's), so what it
// serves says plainly that there is none.
func firebaseConfigJS() []byte {
	if js, ok := utils.FirebaseConfigJS(); ok {
		return js
	}
	return []byte(noFirebaseConfig)
}

// serverTitleVariables returns the title variables for one connection. The
// command is per connection, so it is set on a copy rather than on the shared
// options map.
func (server *Server) serverTitleVariables(command string) map[string]interface{} {
	vars := make(map[string]interface{}, len(server.options.TitleVariables)+1)
	for k, v := range server.options.TitleVariables {
		vars[k] = v
	}
	if command != "" {
		vars["command"] = command
	}
	return vars
}

// titleVariables merges maps in a specified order.
// varUnits are name-keyed maps, whose names will be iterated using order.
func (server *Server) titleVariables(order []string, varUnits map[string]map[string]interface{}) map[string]interface{} {
	titleVars := map[string]interface{}{}

	for _, name := range order {
		vars, ok := varUnits[name]
		if !ok {
			panic("title variable name error")
		}
		for key, val := range vars {
			titleVars[key] = val
		}
	}

	// safe net for conflicted keys
	for _, name := range order {
		titleVars[name] = varUnits[name]
	}

	return titleVars
}


func (server *Server) handleFileBrowser(rw http.ResponseWriter, req *http.Request) {
	bodybuf, err := ioutil.ReadAll(req.Body)
	if err != nil {
		log.Println("error reading body : ", err)
	}
   	log.Println("body: ", string(bodybuf))
	req.ParseForm()
	log.Println("method: ", req.Method, " Form: ", req.Form, " body: ", req.Body)
	uid, homedir := server.requestIdentity(rw, req)
	if err := server.waitWorkspace(req, homedir); err != nil {
		http.Error(rw, "workspace is synchronizing, please try again", http.StatusServiceUnavailable)
		return
	}
	//command := req.Form.Get("command")
	defer func () {
		if uid == "" {
				// reset the job to delete the guests working dir after a certain deadline 
				jobname := utils.REMOVE_JOB_KEY+homedir
				utils.GottyJobs.ResetJob(jobname, utils.DEADLINE_MINUTES*time.Minute, func() {
					utils.RemoveDir(homedir)
				})
		}
	}()

	query := req.Form.Get("q")
	path := req.Form.Get("filepath")
	if path!="" && !strings.HasPrefix(path, homedir) {	// something fishy, bad request, return
		http.Error(rw, path+" not Found", http.StatusNotFound)
		return
	}
	if path == "" {
		path = homedir
	}
	fb, err := filebrowser.New(path, nil, false, true)	// without watcher on path directories, deferwatch=true
	if err != nil {
		log.Println("failed to create filebrowser: ", err)
		// still proceed as user can take necessary actions like free up the space
	}

	if req.Method == "GET" {
		if query == "load" {
			if !utils.IsFile(path) {
				log.Println("Not a File: ", path)
				http.Error(rw, path+" is not a Valid file", http.StatusBadRequest)
				return
			}
			// the file as base64; a size limit (max=) or a piece (offset=, length=) can be asked for (package fileload)
			fileload.Serve(rw, req, path)
		} else if query == "zip" {
			if utils.IsFile(path) {
				serveFileDownload(rw, req, homedir, path) // a file is downloaded as it is, not with the folder it is in
				return
			}
			parentDir := filepath.Dir(homedir)	// get parent of homedir
			filename := strings.TrimPrefix(path, parentDir+"/")
			// Set the content type and attachment header
			rw.Header().Set("Content-Type", "application/zip")
			rw.Header().Set("Content-Disposition", "attachment; filename="+filename+".zip")

			// Create a new zip archive
			zipWriter := zip.NewWriter(rw)
			defer zipWriter.Close()
			fb.Writezip(zipWriter)
		} else if query == "usage" {
			// workspace size for the Files panel (T7)
			used := 0.0
			if fb != nil {
				used = fb.GetSize()
			}
			rw.Header().Set("Content-Type", "application/json")
			rw.Header().Set("Cache-Control", "no-store")
			rw.Write(utils.JsonMarshal(map[string]interface{}{
				"usedMB":             used,
				"limitMB":            filebrowser.MAXDISKUSAGE_MB,
				"guest":              uid == "",
				"deleteAfterMinutes": utils.DEADLINE_MINUTES,
			}))
		} else {
			tree, err := fb.GetJsonTree()
		    if err != nil {
		        log.Println("Error: ",err)
		    }
		    log.Println("file Tree: ", tree)
			if tree.Id == homedir {
				tree.HomeSig = utils.SignHome(homedir)
			}
			rw.Write(utils.JsonMarshal(tree))
		}
	} else if req.Method == "POST" {
		if query == "save" {
			decoded, err := base64.StdEncoding.DecodeString(string(bodybuf))
			if err != nil {
				http.Error(rw, err.Error(), http.StatusBadRequest)
				return
			}

			// Write the decoded data to a file
			err = ioutil.WriteFile(path, decoded, os.ModePerm)
			if err != nil {
				http.Error(rw, err.Error(), http.StatusInternalServerError)
				return
			}
			// Return a success response
			rw.WriteHeader(http.StatusOK)
		} else {
			var event filebrowser.Event
		    err := json.Unmarshal(bodybuf, &event)
		    if err != nil {
		    	log.Println("failed unmarhalling body : ", err)
		        http.Error(rw, err.Error(), http.StatusBadRequest)
		        return
		    }
		    if !strings.HasPrefix(event.Name, homedir) {	// something fishy, bad request, return
		    	http.Error(rw, event.Name+" not Found", http.StatusNotFound)
		    	return
		    }
		    fb.ProcessEventRequests(rw, req, event)
		}
	}
}

func (server *Server) handleFileUpload(w http.ResponseWriter, req *http.Request) {
	// Parse the form data and get the file and its properties
	req.ParseMultipartForm(5 << 20) // Limit the amount of memory used to parse the form data
	log.Println("method: ", req.Method, " Form: ", req.Form, " body: ", req.Body)
	_, homedir := server.requestIdentity(w, req)
	if err := server.waitWorkspace(req, homedir); err != nil {
		http.Error(w, "workspace is synchronizing, please try again", http.StatusServiceUnavailable)
		return
	}

	fb, err := filebrowser.New(homedir, nil, false, true)	// without watcher on path directories, deferwatch=true
	if err != nil {
		log.Println("failed to create filebrowser: ", err)
		http.Error(w, err.Error(), http.StatusInternalServerError)
        return
	}

	// prevent create requests if dir quota is reached
    if fb.GetSize() > float64(filebrowser.MAXDISKUSAGE_MB) {
        errstr := fmt.Sprintf("Max Disk Usage Limit of %dMB Reached for : %s Please delete unwanted files and try again.\n", filebrowser.MAXDISKUSAGE_MB, homedir)
        http.Error(w, errstr, http.StatusInsufficientStorage)
        return
    }

	file, handler, err := req.FormFile("file")
	if err != nil {
		log.Println("Failed to retrieve file from request: ", err)
		http.Error(w, "Failed to retrieve file from request", http.StatusBadRequest)
		return
	}
	defer file.Close()

	filename := handler.Filename

	// Get the checksum of the file from the form data
	checksum := req.FormValue("checksum")

	// Create a buffer to store the file contents
	buf := bytes.NewBuffer(nil)
	if _, err := io.Copy(buf, file); err != nil {
		log.Println("Failed to read file from request: ", err)
		http.Error(w, "Failed to read file from request", http.StatusInternalServerError)
		return
	}

	 // Remove the BOM from the file contents, if it has
    if bytes.HasPrefix(buf.Bytes(), []byte("\xef\xbb\xbf")) {
        buf.Next(3)
    }

	//log.Println("buffer: ", buf.String())
	localchecksum := fmt.Sprintf("%x", sha256.Sum256(buf.Bytes()))
	// Verify the checksum of the file
	if localchecksum != checksum {
		log.Println("Checksum verification failed: still proceeding..", localchecksum, checksum)
		//http.Error(w, "Checksum verification failed", http.StatusBadRequest)
		//return
	}

	// Save the file to disk
	f, err := os.OpenFile(homedir+"/"+filename, os.O_WRONLY|os.O_CREATE, 0644)
	if err != nil {
		log.Println("Failed to create file on server: ", err)
		http.Error(w, "Failed to create file on server", http.StatusInternalServerError)
		return
	}
	defer f.Close()

	if _, err := io.Copy(f, buf); err != nil {
		log.Println("Failed to save file on server: ", err)
		http.Error(w, "Failed to save file on server", http.StatusInternalServerError)
		return
	}

	// Return a success response
	w.Write([]byte("File uploaded successfully"))
}
