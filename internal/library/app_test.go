package library_test

import (
	"encoding/binary"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-viewport/internal/appicon"
	"github.com/aurimasniekis/go-viewport/internal/apptest"
	"github.com/aurimasniekis/go-viewport/internal/config"
)

type manifest struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	ShortName string `json:"short_name"`
	StartURL  string `json:"start_url"`
	Scope     string `json:"scope"`
	Icons     []struct{ Src, Sizes, Type, Purpose string }
}

func get(t *testing.T, c *apptest.Client, status int, path string) (http.Header, []byte) {
	t.Helper()
	res := c.Do(t.Context(), "GET", path, nil, nil)
	defer func() { _ = res.Body.Close() }()
	b, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != status {
		t.Fatalf("GET %s: got %d, want %d: %s", path, res.StatusCode, status, b)
	}
	return res.Header, b
}

func TestWhoReadsAManifest(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	admin := s.Admin()
	vi, _ := person(s, admin, "vi", "viewer")
	open := create(admin, 201, "/connections?shared=true", object{"name": "open", "host": "a.example.com"})
	closed := create(admin, 201, "/connections?shared=true", object{"name": "closed", "host": "b.example.com", "access": []string{"role:admin"}})
	path := func(id string) string { return "/api/v1/connections/" + id + "/manifest" }

	s.Anonymous().Want(401, "GET", path(open), nil, nil)
	s.Anonymous().Want(401, "GET", path("con_nothing"), nil, nil)
	get(t, admin, 200, path(closed))
	// The same answer, up to what names the request.
	var hidden, missing struct{ Title, Detail, Code string }
	vi.Want(404, "GET", path(closed), nil, &hidden)
	vi.Want(404, "GET", path("con_nothing"), nil, &missing)
	if hidden != missing {
		t.Errorf("hidden %+v, missing %+v", hidden, missing)
	}
	get(t, s.WithToken(admin.Token("connections:read")), 403, path(open))
	get(t, s.WithToken(admin.Token("connections:connect")), 200, path(open))
}

func TestManifestOfAConnection(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	admin := s.Admin()
	name := `Web "1" \ 🚀 </script>`
	input := object{"name": name, "host": "secret-host.example.com", "fallback_hosts": []string{"other-host.example.com"},
		"username": "secret-user", "domain": "SECRETDOMAIN", "description": "secret words", "tags": []string{"secret-tag"}}
	id := create(admin, 201, "/connections?shared=true", input)
	path := "/api/v1/connections/" + id + "/manifest"

	header, body := get(t, admin, 200, path)
	if header.Get("Content-Type") != "application/manifest+json" || header.Get("Cache-Control") != "no-store" {
		t.Errorf("headers %v", header)
	}
	if low := strings.ToLower(string(body)); strings.Contains(low, "secret") || strings.Contains(low, "other-host") {
		t.Errorf("the manifest tells too much: %s", body)
	}
	var m manifest
	admin.Want(200, "GET", path, nil, &m)
	app := "/connect/" + id
	if m.ID != app || m.StartURL != app+"?app=1" || m.Scope != app || m.Name != name || m.ShortName != name {
		t.Errorf("manifest %+v", m)
	}

	sizes := []string{}
	for _, i := range m.Icons {
		sizes = append(sizes, i.Sizes+" "+i.Purpose)
		// Without a cookie, as an iPhone may ask.
		header, png := get(t, s.Anonymous(), 200, i.Src)
		if header.Get("Content-Type") != i.Type || header.Get("Cache-Control") != "public, max-age=604800" {
			t.Errorf("%s: headers %v", i.Src, header)
		}
		// Colour type 2 has no transparency, which an iPhone shows as black.
		if len(png) < 26 || string(png[1:4]) != "PNG" || pngSize(png) != i.Sizes || png[25] != 2 {
			t.Errorf("%s: no opaque PNG of %s", i.Src, i.Sizes)
		}
	}
	if want := []string{"180x180 any", "192x192 any", "512x512 any", "512x512 maskable"}; !slices.Equal(sizes, want) {
		t.Fatalf("icons %v, want %v", sizes, want)
	}

	input["name"] = "Database"
	admin.Put(200, "/api/v1/connections/"+id, input, nil)
	var renamed manifest
	admin.Want(200, "GET", path, nil, &renamed)
	if renamed.ID != m.ID || renamed.Name != "Database" || renamed.Icons[0].Src == m.Icons[0].Src {
		t.Errorf("after a rename: %+v", renamed)
	}
	if colour(renamed.Icons[0].Src) != colour(m.Icons[0].Src) {
		t.Errorf("the colour changed with the name: %s, %s", m.Icons[0].Src, renamed.Icons[0].Src)
	}

	// Two connections look different.
	other := create(admin, 201, "/connections?shared=true", object{"name": "Web 2", "host": "a.example.com"})
	var second manifest
	admin.Want(200, "GET", "/api/v1/connections/"+other+"/manifest", nil, &second)
	_, one := get(t, admin, 200, m.Icons[0].Src)
	_, two := get(t, admin, 200, second.Icons[0].Src)
	if slices.Equal(one, two) {
		t.Errorf("%s and %s look the same", m.Icons[0].Src, second.Icons[0].Src)
	}
}

func pngSize(b []byte) string {
	return fmt.Sprintf("%dx%d", binary.BigEndian.Uint32(b[16:]), binary.BigEndian.Uint32(b[20:]))
}

func colour(src string) string {
	c, _, _ := strings.Cut(strings.TrimPrefix(src, "/api/v1/app-icons/"), "/")
	return c
}

func TestAppIcons(t *testing.T) {
	t.Parallel()
	c := apptest.New(t).Anonymous()
	// The API knows the same colours as the drawing.
	for _, x := range appicon.Colours() {
		get(t, c, 200, "/api/v1/app-icons/"+x.Name+"/180")
	}
	get(t, c, 200, "/api/v1/app-icons/red/maskable?initials=W12")
	for _, path := range []string{
		"/black/180", "/red/181", "/red/1024",
		"/red/180?initials=ABCD", "/red/180?initials=ABC", "/red/180?initials=" + strings.Repeat("A", 4000),
		"/red/180?initials=a", "/red/180?initials=%3C",
	} {
		get(t, c, 422, "/api/v1/app-icons"+path)
	}
}

// Neither operation is a tool of the MCP server.
func TestAppsAreNoTools(t *testing.T) {
	t.Parallel()
	s := apptest.New(t, func(c *config.Config) { c.Features = config.AllFeatures() })
	var tools struct{ Items []struct{ Name string } }
	s.Admin().Want(200, "GET", "/api/v1/mcp-tools", nil, &tools)
	if len(tools.Items) == 0 {
		t.Fatal("no tools at all")
	}
	for _, x := range tools.Items {
		if n := strings.ReplaceAll(x.Name, "_", "-"); strings.Contains(n, "manifest") || strings.Contains(n, "app-icon") {
			t.Errorf("%s is a tool", x.Name)
		}
	}
}
