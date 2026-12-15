package server

import (
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// serveFileDownload sends one file of a workspace as it is, as a download. The file browser's Download of a file asks for
// /ws_filebrowser?q=zip&filepath=<the file>; filebrowser.New makes the parent folder the root of a file's browser, so zipping the
// browser sent the whole folder (the whole workspace for a file at its top) instead of the file. A file that is a link out of the workspace
// is refused, as it was never to be sent.
func serveFileDownload(rw http.ResponseWriter, req *http.Request, homedir, path string) {
	real, err := filepath.EvalSymlinks(path)
	home, herr := filepath.EvalSymlinks(homedir)
	if err != nil || herr != nil || (real != home && !strings.HasPrefix(real, home+string(filepath.Separator))) {
		http.Error(rw, "not found", http.StatusNotFound)
		return
	}
	f, err := os.Open(real)
	if err != nil {
		http.Error(rw, "not found", http.StatusNotFound)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		http.Error(rw, "not found", http.StatusNotFound)
		return
	}
	name := filepath.Base(path)
	rw.Header().Set("Content-Type", "application/octet-stream")
	rw.Header().Set("X-Content-Type-Options", "nosniff")
	rw.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	http.ServeContent(rw, req, name, info.ModTime(), f)
}
