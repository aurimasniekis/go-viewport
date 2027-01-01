package library_test

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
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

// atOnce sends one request per path at the same moment and wants each done.
func atOnce(t *testing.T, c *apptest.Client, method string, paths []string) {
	t.Helper()
	start := make(chan struct{})
	var wg sync.WaitGroup
	for _, p := range paths {
		wg.Go(func() {
			<-start
			res := c.Do(t.Context(), method, p, nil, nil)
			_ = res.Body.Close()
			if res.StatusCode != http.StatusNoContent {
				t.Errorf("%s %s: got %d", method, p, res.StatusCode)
			}
		})
	}
	close(start)
	wg.Wait()
}

func TestFavoritesAtTheSameTime(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	c := s.Admin()
	var paths []string
	for _, n := range strings.Split("abcdefghijkl", "") {
		id := create(c, 201, "/connections", object{"name": n, "host": n})
		paths = append(paths, "/api/v1/connections/"+id+"/favorite")
	}
	atOnce(t, c, "PUT", paths)
	if got := names(c, "?favorites=true"); got != "a,b,c,d,e,f,g,h,i,j,k,l" {
		t.Errorf("after adding at once: %s", got)
	}
	atOnce(t, c, "DELETE", paths[:6])
	if got := names(c, "?favorites=true"); got != "g,h,i,j,k,l" {
		t.Errorf("after removing at once: %s", got)
	}
}

// order is the caller's favorites, in their order.
func order(c *apptest.Client) string {
	var out struct{ Items []library.Connection }
	c.Want(200, "GET", "/api/v1/favorites", nil, &out)
	list := []string{}
	for _, x := range out.Items {
		list = append(list, x.Name)
	}
	return strings.Join(list, ",")
}

func TestFavoritesOutOfSightStay(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	admin := s.Admin()
	vi, _ := person(s, admin, "vi", "viewer")
	ids := map[string]string{}
	for _, n := range []string{"a", "archived", "hidden", "z", "later"} {
		ids[n] = create(admin, 201, "/connections?shared=true", object{"name": n, "host": n})
	}
	favorite := func(n string) string { return "/api/v1/connections/" + ids[n] + "/favorite" }
	for _, n := range []string{"a", "archived", "hidden", "z"} {
		vi.Want(204, "PUT", favorite(n), nil, nil)
	}
	change := func(n string, body object) {
		body["name"], body["host"] = n, n
		admin.Put(200, "/api/v1/connections/"+ids[n], body, nil)
	}
	change("archived", object{"archived": true})
	change("hidden", object{"access": []string{"role:admin"}})

	vi.Want(204, "PUT", favorite("later"), nil, nil)
	vi.Want(204, "DELETE", favorite("a"), nil, nil)
	vi.Want(404, "PUT", favorite("hidden"), nil, nil)
	if got := order(vi); got != "z,later" {
		t.Errorf("while two are out of sight: %s", got)
	}

	change("archived", object{})
	change("hidden", object{})
	if got := order(vi); got != "archived,hidden,z,later" {
		t.Errorf("after they came back: %s", got)
	}

	// Taking out what is out of sight works, and says nothing about it.
	change("hidden", object{"access": []string{"role:admin"}})
	vi.Want(204, "DELETE", favorite("hidden"), nil, nil)
	change("hidden", object{})
	if got := order(vi); got != "archived,z,later" {
		t.Errorf("after taking out a hidden one: %s", got)
	}
}

func TestFavoritesOrderKeepsTheUnnamed(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	admin := s.Admin()
	vi, _ := person(s, admin, "vi", "viewer")
	ids := map[string]string{}
	for _, n := range []string{"a", "archived", "hidden", "z", "added", "new"} {
		ids[n] = create(admin, 201, "/connections?shared=true", object{"name": n, "host": n})
	}
	favorite := func(n string) { vi.Want(204, "PUT", "/api/v1/connections/"+ids[n]+"/favorite", nil, nil) }
	put := func(status int, names ...string) {
		list := []string{}
		for _, n := range names {
			list = append(list, ids[n])
		}
		vi.Want(status, "PUT", "/api/v1/favorites", object{"connection_ids": list}, nil)
	}
	change := func(n string, body object) {
		body["name"], body["host"] = n, n
		admin.Put(200, "/api/v1/connections/"+ids[n], body, nil)
	}
	for _, n := range []string{"a", "archived", "hidden", "z"} {
		favorite(n)
	}
	change("archived", object{"archived": true})
	change("hidden", object{"access": []string{"role:admin"}})
	favorite("added") // in another window, after the page was loaded

	put(204, "z", "a")
	if got := order(vi); got != "z,a,added" {
		t.Errorf("what is shown: %s", got)
	}
	put(404, "a", "hidden") // as for one that does not exist
	put(204)
	change("archived", object{})
	change("hidden", object{})
	if got := order(vi); got != "z,archived,hidden,a,added" {
		t.Errorf("after they came back: %s", got)
	}

	// One that is not a favorite yet becomes one, and a second mention is none.
	put(204, "new", "a", "z", "a")
	if got := order(vi); got != "new,archived,hidden,a,added,z" {
		t.Errorf("after naming a new one: %s", got)
	}
}

// What the numbers say must not depend on whether one that is out of sight is
// still there or was deleted.
func TestFavoritePlacesTellNothing(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	admin := s.Admin()
	vi, _ := person(s, admin, "vi", "viewer")
	ids := map[string]string{}
	for _, n := range []string{"a", "z", "hidden", "new"} {
		ids[n] = create(admin, 201, "/connections?shared=true", object{"name": n, "host": n})
	}
	favorite := func(n string) { vi.Want(204, "PUT", "/api/v1/connections/"+ids[n]+"/favorite", nil, nil) }
	put := func(names ...string) {
		list := []string{}
		for _, n := range names {
			list = append(list, ids[n])
		}
		vi.Want(204, "PUT", "/api/v1/favorites", object{"connection_ids": list}, nil)
	}
	// Every answer that holds a number: the favorites, the library, one alone.
	places := func(when, want string) {
		t.Helper()
		for _, path := range []string{"/api/v1/favorites", "/api/v1/connections"} {
			var out struct{ Items []library.Connection }
			vi.Want(200, "GET", path, nil, &out)
			list := []string{}
			for _, x := range out.Items {
				if !x.Favorite {
					continue
				}
				list = append(list, fmt.Sprintf("%s=%d", x.Name, x.Position))
				var one library.Connection
				vi.Want(200, "GET", "/api/v1/connections/"+x.ID, nil, &one)
				if one.Position != x.Position {
					t.Errorf("%s: %s alone has %d, in %s %d", when, x.Name, one.Position, path, x.Position)
				}
			}
			slices.Sort(list) // by name: the positions say the order
			if got := strings.Join(list, ","); got != want {
				t.Errorf("%s, %s: %s, want %s", when, path, got, want)
			}
		}
	}

	for _, n := range []string{"a", "z", "hidden"} {
		favorite(n)
	}
	admin.Put(200, "/api/v1/connections/"+ids["hidden"], object{"name": "hidden", "host": "hidden", "access": []string{"role:admin"}}, nil)
	places("while the last one is hidden", "a=1,z=2")
	favorite("new")
	places("a new one after the hidden one", "a=1,new=3,z=2")
	admin.Want(204, "DELETE", "/api/v1/connections/"+ids["hidden"], nil, nil)
	places("after the hidden one was deleted", "a=1,new=3,z=2")
	put("new", "a")
	put()
	places("after ordering", "a=3,new=1,z=2")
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
	// An app on an iPhone saves only what is sent as a file.
	res := c.Do(t.Context(), "GET", "/api/v1/export", nil, nil)
	_ = res.Body.Close()
	if got := res.Header.Get("Content-Disposition"); got != `attachment; filename="viewport-connections.json"` {
		t.Errorf("the JSON export says %q", got)
	}
	res = c.Do(t.Context(), "GET", "/api/v1/export/yaml", nil, nil)
	if !strings.HasPrefix(res.Header.Get("Content-Disposition"), "attachment") {
		t.Error("the YAML export is not sent as a file")
	}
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

func TestFallbackHosts(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	c := s.Admin()
	ed, _ := person(s, c, "ed", "editor")
	var x library.Connection
	c.Want(201, "POST", "/api/v1/connections?shared=true", object{"name": "Mac", "host": "mac.example.com", "fallback_hosts": []string{" WIFI.example.com. ", "192.0.2.7"}}, &x)
	if got := strings.Join(x.FallbackHosts, " "); got != "wifi.example.com 192.0.2.7" {
		t.Errorf("got %q", got)
	}
	path := "/api/v1/connections/" + x.ID
	for _, list := range [][]string{{"mac.example.com"}, {"a", "b", "A"}, {"2001:db8::1", "2001:DB8:0::1"}, {"a b"}, {""}, {"a:3390"}, {"a", "b", "c", "d", "e", "f"}} {
		c.Put(422, path, object{"name": "Mac", "host": "mac.example.com", "fallback_hosts": list}, nil)
	}
	if got := names(c, "?q=wifi"); got != "Mac" {
		t.Errorf("a search for the second address found %q", got)
	}

	// An export has them in their order, a .rdp file has the first.
	enc := func(b []byte) string { return base64.StdEncoding.EncodeToString(b) }
	read := func(path string) []byte {
		res := c.Do(t.Context(), "GET", "/api/v1"+path, nil, nil)
		defer func() { _ = res.Body.Close() }()
		b, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != http.StatusOK {
			t.Fatalf("%s: %d %v", path, res.StatusCode, err)
		}
		return b
	}
	for name, path := range map[string]string{"a.json": "/export", "a.yaml": "/export/yaml"} {
		var items struct{ Items []library.ImportItem }
		c.Want(200, "POST", "/api/v1/import/preview", object{"files": []object{{"name": name, "content": enc(read(path))}}}, &items)
		if len(items.Items) != 1 || strings.Join(items.Items[0].Connection.FallbackHosts, " ") != "wifi.example.com 192.0.2.7" || items.Items[0].Duplicate != "Mac" {
			t.Errorf("%s came back as %+v", name, items.Items)
		}
		var saved struct{ Items []library.Connection }
		c.Want(201, "POST", "/api/v1/import", object{"connections": []any{items.Items[0].Connection}}, &saved)
		if len(saved.Items) != 1 || len(saved.Items[0].FallbackHosts) != 2 {
			t.Errorf("%s was saved as %+v", name, saved.Items)
		}
		c.Want(204, "DELETE", "/api/v1/connections/"+saved.Items[0].ID, nil, nil)
	}
	if rdp := string(read("/connections/" + x.ID + "/rdp")); !strings.Contains(rdp, "full address:s:mac.example.com:3389") || strings.Contains(rdp, "wifi") {
		t.Errorf("the .rdp file holds %s", rdp)
	}

	// A body without the list clears it, as it does tags: PUT replaces.
	c.Put(200, path, object{"name": "Mac", "host": "mac.example.com"}, &x)
	if x.FallbackHosts == nil || len(x.FallbackHosts) != 0 {
		t.Errorf("got %v", x.FallbackHosts)
	}

	// A shared credential is checked for each of them.
	cred := create(c, 201, "/credentials?shared=true", object{"name": "svc", "kind": "password", "username": "svc", "password": "hunter2", "hosts": []string{"*.example.com"}})
	with := func(hosts ...string) object {
		return object{"name": "Mac", "host": "mac.example.com", "fallback_hosts": hosts, "credential_id": cred}
	}
	create(ed, 422, "/connections?shared=true", with("wifi.example.com", "evil.test"))
	create(ed, 422, "/connections", with("evil.test"))
	conn := create(ed, 201, "/connections?shared=true", with("wifi.example.com"))
	ed.Put(422, "/api/v1/connections/"+conn, with("wifi.example.com", "evil.test"), nil)
	c.Put(200, "/api/v1/connections/"+conn, with("wifi.example.com", "elsewhere.test"), nil)
	// What a manager allowed stays, also in another order. Nothing is added to it.
	ed.Put(200, "/api/v1/connections/"+conn, with("elsewhere.test", "wifi.example.com"), nil)
	ed.Put(422, "/api/v1/connections/"+conn, with("elsewhere.test", "evil.test"), nil)
}

// A connection from before there was a list.
func TestAnOldRowHasOneAddress(t *testing.T) {
	t.Parallel()
	s := apptest.New(t)
	c := s.Admin()
	if _, err := s.Store.Write().ExecContext(t.Context(), `INSERT INTO connections (id, name, host, port, created_at, updated_at) VALUES ('con_old', 'Old', 'old.example.com', 3389, 1, 1)`); err != nil {
		t.Fatal(err)
	}
	var x library.Connection
	c.Want(200, "GET", "/api/v1/connections/con_old", nil, &x)
	if x.Host != "old.example.com" || x.FallbackHosts == nil || len(x.FallbackHosts) != 0 {
		t.Errorf("got %+v", x)
	}
	c.Put(200, "/api/v1/connections/con_old", object{"name": "Old", "host": "old.example.com", "port": 3389}, nil)
}
