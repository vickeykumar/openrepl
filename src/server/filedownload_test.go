package server

import (
	"io/ioutil"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The Download of a file in the file browser sends that file, not the folder it is in (the workspace, for a file at its top).
func TestDownloadingAFileSendsTheFileAndNotItsFolder(t *testing.T) {
	s, _ := adminTestServer(t)
	c := sessionCookie(t, "uid-dl", "dl@example.com")
	probe := httptest.NewRequest("POST", "/ws_filebrowser", nil)
	probe.AddCookie(c)
	_, home := s.requestIdentity(httptest.NewRecorder(), probe)
	if home == "" {
		t.Skip("no workspace for the test user")
	}
	os.MkdirAll(filepath.Join(home, "sub"), 0o755)
	t.Cleanup(func() { os.RemoveAll(home) })
	ioutil.WriteFile(filepath.Join(home, "notes.txt"), []byte("hello notes"), 0o644)
	ioutil.WriteFile(filepath.Join(home, "other.txt"), []byte("not wanted"), 0o644)
	ioutil.WriteFile(filepath.Join(home, "sub", "inner.txt"), []byte("inner file"), 0o644)
	secret := filepath.Join(t.TempDir(), "secret.txt")
	ioutil.WriteFile(secret, []byte("outside the workspace"), 0o644)
	os.Symlink(secret, filepath.Join(home, "link.txt"))

	get := func(path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/ws_filebrowser?q=zip&filepath="+path, nil)
		req.AddCookie(c)
		rec := httptest.NewRecorder()
		s.handleFileBrowser(rec, req)
		return rec
	}
	// a file at the top of the workspace: the file itself, as an attachment with its own name
	rec := get(filepath.Join(home, "notes.txt"))
	if rec.Code != 200 || rec.Body.String() != "hello notes" {
		t.Fatalf("a file: %d %q", rec.Code, rec.Body.String())
	}
	if d := rec.Header().Get("Content-Disposition"); d != `attachment; filename=notes.txt` {
		t.Fatalf("disposition: %q", d)
	}
	if ct := rec.Header().Get("Content-Type"); strings.Contains(ct, "zip") || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("headers: %q", ct)
	}
	// a file in a folder
	if rec := get(filepath.Join(home, "sub", "inner.txt")); rec.Body.String() != "inner file" {
		t.Fatalf("an inner file: %q", rec.Body.String())
	}
	// a folder is still a zip of it
	rec = get(filepath.Join(home, "sub"))
	if rec.Code != 200 || !strings.Contains(rec.Header().Get("Content-Type"), "zip") || !strings.Contains(rec.Body.String(), "inner.txt") {
		t.Fatalf("a folder: %d %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	// a link that leaves the workspace is not sent
	if rec := get(filepath.Join(home, "link.txt")); rec.Code != http.StatusNotFound || strings.Contains(rec.Body.String(), "outside") {
		t.Fatalf("a link out of the workspace: %d %q", rec.Code, rec.Body.String())
	}
}
