package library_test

import (
	"net/http"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-viewport/internal/apptest"
)

// A proxy that compresses an answer rewrites its entity tag: Nginx and
// Cloudflare make it weak, Caddy puts the name of the encoding inside. The
// browser sends back what it got.
func TestSaveThroughAProxyThatCompresses(t *testing.T) {
	t.Parallel()
	admin := apptest.New(t).Admin()
	path := "/api/v1/connections/" + create(admin, 201, "/connections?shared=true", object{"name": "pc", "host": "pc.example.com"})
	body := object{"name": "pc", "host": "pc.example.com"}
	for name, rewrite := range map[string]func(string) string{
		"weak":          func(tag string) string { return "W/" + tag },
		"gzip":          func(tag string) string { return strings.TrimSuffix(tag, `"`) + `-gzip"` },
		"zstd":          func(tag string) string { return strings.TrimSuffix(tag, `"`) + `-zstd"` },
		"one of a list": func(tag string) string { return `"other", W/` + tag },
	} {
		t.Run(name, func(t *testing.T) {
			old := admin.Want(http.StatusOK, "GET", path, nil, nil).Get("ETag")
			admin.Want(http.StatusOK, "PUT", path, body, nil, http.Header{"If-Match": {rewrite(old)}})
			// An outdated version is refused, however its tag was rewritten.
			admin.Want(http.StatusPreconditionFailed, "PUT", path, body, nil, http.Header{"If-Match": {rewrite(old)}})
		})
	}
}
