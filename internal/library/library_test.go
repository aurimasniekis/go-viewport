package library_test

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-viewport/internal/apptest"
	"github.com/aurimasniekis/go-viewport/internal/config"
	"github.com/aurimasniekis/go-viewport/internal/library"
	"github.com/aurimasniekis/go-viewport/internal/options"
)

type object = map[string]any

const pw = "correct horse battery staple"

func person(s *apptest.Server, admin *apptest.Client, name, role string) (*apptest.Client, string) {
	var u struct{ ID string }
	admin.Want(201, "POST", "/api/v1/users", object{"username": name, "password": pw, "roles": []string{role}}, &u)
	return s.SignIn(name, pw), u.ID
}

func create(c *apptest.Client, status int, path string, body object) string {
	var out struct{ ID string }
	c.Want(status, "POST", "/api/v1"+path, body, &out)
	return out.ID
}

func names(c *apptest.Client, query string) string {
	var out struct{ Items []library.Connection }
	c.Want(200, "GET", "/api/v1/connections"+query, nil, &out)
	list := []string{}
	for _, x := range out.Items {
		list = append(list, x.Name)
	}
	return strings.Join(list, ",")
}

func TestWhoSeesWhat(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	admin := s.Admin()
	ed, edID := person(s, admin, "ed", "editor")
	vi, viID := person(s, admin, "vi", "viewer")

	servers := create(admin, 201, "/folders?shared=true", object{"name": "Servers", "access": []string{"role:editor"}})
	inner := create(admin, 201, "/folders?shared=true", object{"name": "Inner", "parent_id": servers})
	create(admin, 201, "/connections?shared=true", object{"name": "all", "host": "a.example.com"})
	secret := create(admin, 201, "/connections?shared=true", object{"name": "inherited", "host": "b.example.com", "folder_id": inner})
	create(admin, 201, "/connections?shared=true", object{"name": "for vi", "host": "c.example.com", "folder_id": inner, "access": []string{"user:" + viID}})
	mine := create(ed, 201, "/connections", object{"name": "private", "host": "d.example.com"})
	create(vi, 403, "/connections", object{"name": "x", "host": "d.example.com"})
	create(vi, 403, "/connections?shared=true", object{"name": "x", "host": "d.example.com"})
	create(ed, 422, "/connections", object{"name": "x", "host": "d.example.com", "access": []string{"user:" + edID}})
	create(ed, 422, "/connections", object{"name": "x", "host": "d.example.com", "folder_id": servers})

	for _, c := range []struct {
		who  *apptest.Client
		want string
	}{{admin, "all,for vi,inherited"}, {ed, "all,inherited,private"}, {vi, "all,for vi"}} {
		if got := names(c.who, ""); got != c.want {
			t.Errorf("got %s, want %s", got, c.want)
		}
	}
	vi.Want(404, "GET", "/api/v1/connections/"+secret, nil, nil)
	vi.Want(404, "DELETE", "/api/v1/connections/"+secret, nil, nil)
	vi.Want(404, "PUT", "/api/v1/connections/"+secret+"/favorite", nil, nil)
	admin.Want(404, "GET", "/api/v1/connections/"+mine, nil, nil) // not even an administrator
	admin.Want(409, "DELETE", "/api/v1/folders/"+servers, nil, nil)
	admin.Put(422, "/api/v1/folders/"+servers, object{"name": "Servers", "parent_id": inner}, nil)

	// A folder nobody showed them is not there, also for who manages folders.
	closed := create(admin, 201, "/folders?shared=true", object{"name": "Closed", "access": []string{"role:admin"}})
	etag := admin.Want(200, "GET", "/api/v1/folders/"+closed, nil, nil).Get("ETag")
	ed.Want(404, "PUT", "/api/v1/folders/"+closed, object{"name": "Closed"}, nil, http.Header{"If-Match": {etag}})
	ed.Want(404, "DELETE", "/api/v1/folders/"+closed, nil, nil)
	create(ed, 422, "/connections?shared=true", object{"name": "x", "host": "d.example.com", "folder_id": closed})
	create(ed, 422, "/folders?shared=true", object{"name": "x", "parent_id": closed})
	// Stronger roles are in, and nobody shuts themselves out.
	for _, c := range []struct {
		status int
		access string
	}{{201, "role:viewer"}, {201, "role:editor"}, {422, "role:admin"}, {422, "user:" + viID}} {
		create(ed, c.status, "/folders?shared=true", object{"name": "to " + c.access, "access": []string{c.access}})
		create(ed, c.status, "/connections?shared=true", object{"name": "to " + c.access, "host": "e.example.com", "archived": true, "access": []string{c.access}})
	}

	if got := names(ed, "?q=EXAMPLE+inn"); got != "inherited" {
		t.Errorf("a search for the folder found %q", got)
	}
}

func TestFavorites(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	c := s.Admin()
	a, b := create(c, 201, "/connections", object{"name": "a", "host": "a"}), create(c, 201, "/connections", object{"name": "b", "host": "b"})
	c.Want(204, "PUT", "/api/v1/connections/"+a+"/favorite", nil, nil)
	c.Want(204, "PUT", "/api/v1/connections/"+b+"/favorite", nil, nil)
	c.Want(204, "PUT", "/api/v1/favorites", object{"connection_ids": []string{b, a}}, nil)
	var out struct{ Items []library.Connection }
	c.Want(200, "GET", "/api/v1/favorites", nil, &out)
	if len(out.Items) != 2 || out.Items[0].ID != b {
		t.Errorf("got %+v", out.Items)
	}
	c.Want(204, "DELETE", "/api/v1/connections/"+b+"/favorite", nil, nil)
	if got := names(c, "?favorites=true"); got != "a" {
		t.Errorf("got %s", got)
	}
}

func TestCredentialsStayInside(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "svc"), []byte("from a file\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := apptest.New(t, func(c *config.Config) { c.RDP.SecretsDir = dir })
	admin := s.Admin()
	ed, _ := person(s, admin, "ed", "editor")

	shared := create(admin, 201, "/credentials?shared=true", object{"name": "svc", "kind": "password", "username": "svc", "password": "hunter2", "hosts": []string{"*.example.com"}})
	create(admin, 201, "/credentials?shared=true", object{"name": "file", "kind": "external", "username": "svc", "reference": "svc"})
	create(admin, 422, "/credentials?shared=true", object{"name": "file2", "kind": "external", "reference": "../../etc/passwd"})
	own := create(ed, 201, "/credentials", object{"name": "mine", "kind": "password", "password": "hunter3"})
	create(ed, 422, "/credentials", object{"name": "steal", "kind": "external", "reference": "svc"})
	create(ed, 403, "/credentials?shared=true", object{"name": "x", "kind": "password", "password": "x"})
	admin.Want(404, "GET", "/api/v1/credentials/"+own, nil, nil)
	for _, path := range []string{"/credentials", "/credentials/" + shared, "/audit-events?limit=100"} {
		res := admin.Do(t.Context(), "GET", "/api/v1"+path, nil, nil)
		b, err := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if err != nil || strings.Contains(string(b), "hunter2") {
			t.Errorf("%s: %v %s", path, err, b)
		}
	}

	// Whoever may use a credential must not be able to send it elsewhere.
	conn := create(ed, 201, "/connections?shared=true", object{"name": "ok", "host": "pc.example.com", "credential_id": shared})
	create(ed, 422, "/connections?shared=true", object{"name": "mine", "host": "evil.test", "credential_id": shared})
	create(ed, 422, "/connections", object{"name": "mine", "host": "evil.test", "credential_id": shared})
	ed.Put(422, "/api/v1/connections/"+conn, object{"name": "ok", "host": "evil.test", "credential_id": shared}, nil)
	create(ed, 422, "/connections?shared=true", object{"name": "x", "host": "pc.example.com", "credential_id": own})
	admin.Want(409, "DELETE", "/api/v1/credentials/"+shared, nil, nil)

	// An update without a password keeps the stored one.
	var cr library.Credential
	admin.Put(200, "/api/v1/credentials/"+shared, object{"name": "svc", "kind": "password", "username": "other", "hosts": []string{"*.example.com"}}, &cr)
	if !cr.HasPassword || cr.Password != "" {
		t.Errorf("got %+v", cr)
	}
}

func TestEffectiveOptions(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	c := s.Admin()
	profile := create(c, 201, "/profiles", object{"name": "LAN", "options": object{"quality": "high", "audio": "off"}})
	folder := create(c, 201, "/folders?shared=true", object{"name": "F", "options": object{"files": "disabled"}})
	conn := create(c, 201, "/connections?shared=true", object{"name": "a", "host": "a", "profile_id": profile, "folder_id": folder, "options": object{"audio": "local"}})
	c.Want(200, "PUT", "/api/v1/me/options", object{"scaling": "actual"}, nil)
	c.Want(422, "PUT", "/api/v1/me/options", object{"require_nla": false}, nil)
	c.Put(200, "/api/v1/settings/policy", object{"clipboard": "disabled", "files": "bidirectional", "audio": true, "require_nla": false, "pinned_only": false, "max_pixels": 2073600, "max_fps": 30}, nil)
	var e options.Effective
	c.Want(200, "GET", "/api/v1/connections/"+conn+"/effective", nil, &e)
	for name, want := range map[string]string{"quality": "profile", "audio": "connection", "files": "folder", "scaling": "user", "clipboard": "policy", "max_pixels": "policy", "fps": "default"} {
		if e.Origins[name].Source != want {
			t.Errorf("%s is from %v, want %s", name, e.Origins[name], want)
		}
	}
	c.Want(200, "GET", "/api/v1/options/inherited?profile_id="+profile+"&folder_id="+folder, nil, &e)
	if e.Origins["audio"].Name != "LAN" || e.Origins["files"].Name != "F" || e.Origins["scaling"].Source != "default" {
		t.Errorf("inherited: %+v", e.Origins)
	}
	c.Want(409, "DELETE", "/api/v1/profiles/"+profile, nil, nil)
}

func TestImportAndExport(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	c := s.Admin()
	create(c, 201, "/connections", object{"name": "there", "host": "pc.example.com"})
	enc := func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }
	var items struct{ Items []library.ImportItem }
	c.Want(200, "POST", "/api/v1/import/preview", object{"files": []object{
		{"name": "PC.rdp", "content": enc("full address:s:pc.example.com\r\npassword 51:b:00\r\n")},
		{"name": "bad.rdp", "content": enc("nothing")},
		{"name": "bad.json", "content": enc("{}")},
	}}, &items)
	if len(items.Items) != 3 || items.Items[0].Duplicate != "there" || items.Items[0].Connection.Name != "PC" || items.Items[1].Error == "" || items.Items[2].Error == "" {
		t.Fatalf("got %+v", items.Items)
	}
	if names(c, "") != "there" {
		t.Error("the preview saved something")
	}
	c.Want(422, "POST", "/api/v1/import", object{"connections": []any{items.Items[0].Connection, object{"name": "x", "host": "not a host"}}}, nil)
	if names(c, "") != "there" {
		t.Error("half of an import was saved")
	}
	c.Want(201, "POST", "/api/v1/import", object{"connections": []any{items.Items[0].Connection}}, nil)
	var out json.RawMessage
	c.Want(200, "GET", "/api/v1/export", nil, &out)
	res := c.Do(t.Context(), "GET", "/api/v1/export/yaml", nil, nil)
	inYAML, err := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if err != nil || !strings.HasPrefix(string(inYAML), "connections:") {
		t.Fatalf("%v: %s", err, inYAML)
	}
	for name, content := range map[string]string{"export.json": string(out), "export.yaml": string(inYAML)} {
		c.Want(200, "POST", "/api/v1/import/preview", object{"files": []object{{"name": name, "content": enc(content)}}}, &items)
		if len(items.Items) != 2 || items.Items[0].Error != "" || items.Items[0].Connection.Host != "pc.example.com" {
			t.Errorf("%s came back as %+v", name, items.Items)
		}
	}
}
