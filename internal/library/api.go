package library

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"go.yaml.in/yaml/v3"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/httpmw"
	"github.com/aurimasniekis/go-x/humakit"
	"github.com/aurimasniekis/go-x/mcpserver"
	"github.com/aurimasniekis/go-x/ratelimit"
	"github.com/aurimasniekis/go-x/sqlitedb"

	"github.com/aurimasniekis/go-viewport/internal/appicon"
	"github.com/aurimasniekis/go-viewport/internal/httpapi"
	"github.com/aurimasniekis/go-viewport/internal/options"
	"github.com/aurimasniekis/go-viewport/internal/rdpfile"
)

type listInput struct {
	Q         string `query:"q" maxLength:"200" doc:"Words the name, description, host, tags or folder contain"`
	Tag       string `query:"tag"`
	FolderID  string `query:"folder_id"`
	Favorites bool   `query:"favorites" doc:"Only your favorites"`
	Archived  bool   `query:"archived" doc:"The archived connections instead of the others"`
}

// ImportItem is one connection found in a file.
type ImportItem struct {
	File       string          `json:"file"`
	Error      string          `json:"error,omitempty" doc:"Why the file cannot be used"`
	Connection ConnectionInput `json:"connection"`
	Notes      []rdpfile.Note  `json:"notes"`
	Duplicate  string          `json:"duplicate,omitempty" doc:"Name of a connection that leads to the same machine already"`
}

// Exported is the file format of exports. It holds no password and no access lists.
type Exported struct {
	Format      string            `json:"format" enum:"viewport/1"`
	Connections []ConnectionInput `json:"connections"`
}

// noTools keeps an operation from being a tool of the MCP server.
func noTools() map[string]any { return map[string]any{mcpserver.ExtClass: "excluded"} }

func op(id, method, path, summary, tag string) huma.Operation {
	o := huma.Operation{OperationID: id, Method: method, Path: path, Summary: summary, Tags: []string{tag}}
	if method == http.MethodPost {
		o.DefaultStatus = http.StatusCreated
	}
	return o
}

// appManifest is the web app manifest of one connection. It holds nothing about
// the machine: Chrome on Android sends it to Google to build the app.
type appManifest struct {
	// The ID is how a browser knows an installed app again. It never changes.
	ID              string    `json:"id"`
	Name            string    `json:"name"`
	ShortName       string    `json:"short_name"`
	StartURL        string    `json:"start_url"`
	Scope           string    `json:"scope"`
	Display         string    `json:"display"`
	ThemeColor      string    `json:"theme_color"`
	BackgroundColor string    `json:"background_color"`
	Icons           []appLogo `json:"icons"`
}

type appLogo struct {
	Src     string `json:"src"`
	Sizes   string `json:"sizes"`
	Type    string `json:"type"`
	Purpose string `json:"purpose"`
}

// appPath is where the app of a connection starts and stays. Its start address
// has a mark, by which the page tells it from a window that a link opened.
const appPath = "/connect/"

func manifestOf(id, name string) appManifest {
	colour, initials := appicon.ColourOf(id), appicon.Initials(name)
	icon := func(size appicon.Size, purpose string) appLogo {
		src := httpapi.Prefix + "/app-icons/" + colour.Name + "/" + string(size)
		if initials != "" {
			src += "?initials=" + url.QueryEscape(initials)
		}
		return appLogo{Src: src, Sizes: fmt.Sprintf("%dx%d", size.Pixels(), size.Pixels()), Type: "image/png", Purpose: purpose}
	}
	return appManifest{
		ID: appPath + id, StartURL: appPath + id + "?app=1", Scope: appPath + id,
		Name: name, ShortName: name, Display: "standalone",
		ThemeColor: colour.Hex(), BackgroundColor: "#ffffff",
		// The page takes the one of 180 pixels as its apple-touch-icon.
		Icons: []appLogo{icon(appicon.Touch, "any"), icon(appicon.Small, "any"), icon(appicon.Large, "any"), icon(appicon.Maskable, "maskable")},
	}
}

// How many icons are drawn, for one client address and for all together. A
// manifest has four, asked for at once. Behind a proxy that is not trusted
// everybody has the address of the proxy, so one address gets enough for ten
// apps at once and then more than one a second. All together are for a small
// server: on a core four times slower than a fast one the largest icon takes
// about 20 ms, so ten a second are about a fifth of it. That is an estimate,
// not a measurement of such a machine.
const (
	iconRate, iconBurst         = 5, 40
	allIconsRate, allIconsBurst = 10, 80
)

// oneAtATime has a place for one drawing, so that a burst the limit lets
// through does not take every core and the memory of many pictures at once.
type oneAtATime chan struct{}

// draw waits for the place, unless the request is given up first.
func (o oneAtATime) draw(ctx context.Context, draw func() ([]byte, error)) ([]byte, error) {
	select {
	case o <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-o }()
	// With the place free and the request given up, select takes either.
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return draw()
}

// served is a file for a browser, with how long it may be kept.
type served struct {
	ContentType  string `header:"Content-Type"`
	CacheControl string `header:"Cache-Control"`
	Body         []byte
}

func (s *Service) appOperations(ops *httpapi.Operations) {
	const tag = "Apps"
	manifest := op("get-connection-manifest", "GET", "/connections/{id}/manifest", "Get the web app manifest that installs a connection as an app", tag)
	manifest.Extensions = noTools()
	httpapi.Add(ops, manifest, httpapi.Can(Connect), func(ctx context.Context, in *httpapi.ByID) (*served, error) {
		x, err := s.Connection(ctx, in.ID)
		if err != nil {
			return nil, err
		}
		body, err := json.Marshal(manifestOf(x.ID, x.Name))
		return &served{ContentType: "application/manifest+json", CacheControl: "no-store", Body: body}, err
	})
	// Public, as an iPhone may ask for icons without the cookie. It looks
	// nothing up, but drawing costs milliseconds of a core and there are
	// millions of addresses to ask for, so how often it draws is limited.
	drawings := ratelimit.NewBucket(iconRate, iconBurst, ratelimit.WithCeiling(allIconsRate, allIconsBurst),
		ratelimit.WithClock(func() time.Time { return s.iconClock() }))
	turn := make(oneAtATime, 1)
	icon := op("get-app-icon", "GET", "/app-icons/{colour}/{size}", "Draw an icon of an app", tag)
	icon.Extensions = noTools()
	httpapi.Add(ops, icon, httpapi.Public(), func(ctx context.Context, in *struct {
		Colour   string `path:"colour" enum:"red,orange,amber,lime,green,teal,cyan,blue,violet,fuchsia,pink,slate"`
		Size     string `path:"size" enum:"180,192,512,maskable" doc:"Pixels, or the 512 pixel icon that may be cut to a shape"`
		Initials string `query:"initials" maxLength:"3" doc:"One or two capital letters or digits, or one and two digits. Without them the icon has the mark of ViewPort."`
	}) (*served, error) {
		size := appicon.Size(in.Size)
		// What is refused costs nothing and takes nothing from the limit.
		if appicon.Check(in.Colour, in.Initials, size) != nil {
			return nil, apperr.New(apperr.CodeInvalid, "there is no such icon")
		}
		// Clients whose address is not known share one limit.
		if ok, wait := drawings.Allow(ratelimit.IPKey(httpmw.ClientIPFrom(ctx).String())); !ok {
			e := apperr.New(apperr.CodeRateLimited, "too many icons at once; wait and try again")
			e.RetryAfter = max(wait, time.Second)
			return nil, e
		}
		body, err := turn.draw(ctx, func() ([]byte, error) { return s.drawIcon(in.Colour, in.Initials, size) })
		if err != nil {
			return nil, err
		}
		// A week and not for ever: a release may draw them differently.
		return &served{ContentType: "image/png", CacheControl: "public, max-age=604800", Body: body}, nil
	})
}

// Operations declares the API of the library.
func (s *Service) Operations(ops *httpapi.Operations) {
	const tag = "Library"
	read := httpapi.Can(Read)
	httpapi.Add(ops, op("list-connections", "GET", "/connections", "List and search connections", tag), read,
		func(ctx context.Context, in *listInput) (*httpapi.List[Connection], error) {
			return httpapi.ListOf(s.Connections(ctx, Filter{Search: in.Q, Tag: in.Tag, FolderID: in.FolderID, Favorites: in.Favorites, Archived: in.Archived}))
		})
	httpapi.Add(ops, op("get-connection", "GET", "/connections/{id}", "Get a connection", tag), read,
		func(ctx context.Context, in *httpapi.ByID) (*httpapi.Versioned[Connection], error) {
			return httpapi.VersionedOf(s.Connection(ctx, in.ID))
		})
	// The rule is only that of the entrance: the service asks for
	// connections:write or connections:personal, by what is created.
	httpapi.Add(ops, op("create-connection", "POST", "/connections", "Create a connection", tag), read,
		func(ctx context.Context, in *struct {
			Shared bool `query:"shared" doc:"Make it for everyone with access instead of only for you. Needs connections:write; without it connections:personal."`
			Body   ConnectionInput
		}) (*httpapi.Versioned[Connection], error) {
			return httpapi.VersionedOf(s.CreateConnection(ctx, in.Body, in.Shared))
		})
	httpapi.Add(ops, op("update-connection", "PUT", "/connections/{id}", "Replace a connection", tag), read,
		func(ctx context.Context, in *struct {
			httpapi.ByID
			humakit.IfMatchInput
			Body ConnectionInput
		}) (*httpapi.Versioned[Connection], error) {
			return httpapi.VersionedOf(s.UpdateConnection(ctx, in.ID, in.Body, httpapi.Matches[Connection](in.IfMatchInput)))
		})
	httpapi.Add(ops, op("delete-connection", "DELETE", "/connections/{id}", "Delete a connection", tag), read,
		func(ctx context.Context, in *httpapi.ByID) (*struct{}, error) {
			return nil, s.DeleteConnection(ctx, in.ID)
		})
	httpapi.Add(ops, op("list-favorites", "GET", "/favorites", "List your favorite connections in your order", tag), read,
		func(ctx context.Context, _ *struct{}) (*httpapi.List[Connection], error) {
			list, err := s.Connections(ctx, Filter{Favorites: true})
			slices.SortStableFunc(list, func(a, b Connection) int { return a.Position - b.Position })
			return httpapi.ListOf(list, err)
		})
	httpapi.Add(ops, op("set-favorites", "PUT", "/favorites", "Put your favorites in order", tag), read,
		func(ctx context.Context, in *struct {
			Body struct {
				ConnectionIDs []string `json:"connection_ids" maxItems:"500" doc:"In this order. One that is not a favorite yet becomes one. Favorites not named stay where they are; none is taken out."`
			}
		}) (*struct{}, error) {
			return nil, s.SetFavorites(ctx, in.Body.ConnectionIDs)
		})
	httpapi.Add(ops, op("add-favorite", "PUT", "/connections/{id}/favorite", "Add a connection to your favorites", tag), read,
		func(ctx context.Context, in *httpapi.ByID) (*struct{}, error) {
			return nil, s.Favorite(ctx, in.ID, true)
		})
	httpapi.Add(ops, op("remove-favorite", "DELETE", "/connections/{id}/favorite", "Take a connection out of your favorites", tag), read,
		func(ctx context.Context, in *httpapi.ByID) (*struct{}, error) {
			return nil, s.Favorite(ctx, in.ID, false)
		})

	httpapi.Add(ops, op("list-folders", "GET", "/folders", "List folders", tag), read,
		func(ctx context.Context, _ *struct{}) (*httpapi.List[Folder], error) {
			return httpapi.ListOf(s.Folders(ctx))
		})
	httpapi.Add(ops, op("get-folder", "GET", "/folders/{id}", "Get a folder", tag), read,
		func(ctx context.Context, in *httpapi.ByID) (*httpapi.Versioned[Folder], error) {
			return httpapi.VersionedOf(s.Folder(ctx, in.ID))
		})
	httpapi.Add(ops, op("create-folder", "POST", "/folders", "Create a folder", tag), read,
		func(ctx context.Context, in *struct {
			Shared bool `query:"shared" doc:"Make it for everyone with access. Needs folders:manage; without it connections:personal."`
			Body   FolderInput
		}) (*httpapi.Versioned[Folder], error) {
			return httpapi.VersionedOf(s.CreateFolder(ctx, in.Body, in.Shared))
		})
	httpapi.Add(ops, op("update-folder", "PUT", "/folders/{id}", "Replace a folder", tag), read,
		func(ctx context.Context, in *struct {
			httpapi.ByID
			humakit.IfMatchInput
			Body FolderInput
		}) (*httpapi.Versioned[Folder], error) {
			return httpapi.VersionedOf(s.UpdateFolder(ctx, in.ID, in.Body, httpapi.Matches[Folder](in.IfMatchInput)))
		})
	httpapi.Add(ops, op("delete-folder", "DELETE", "/folders/{id}", "Delete an empty folder", tag), read,
		func(ctx context.Context, in *httpapi.ByID) (*struct{}, error) { return nil, s.DeleteFolder(ctx, in.ID) })

	manage := httpapi.Can(ProfilesManage)
	httpapi.Add(ops, op("list-connection-profiles", "GET", "/profiles", "List connection profiles", "Profiles"), read,
		func(ctx context.Context, _ *struct{}) (*httpapi.List[Profile], error) {
			return httpapi.ListOf(s.Profiles(ctx))
		})
	httpapi.Add(ops, op("get-connection-profile", "GET", "/profiles/{id}", "Get a connection profile", "Profiles"), read,
		func(ctx context.Context, in *httpapi.ByID) (*httpapi.Versioned[Profile], error) {
			return httpapi.VersionedOf(s.Profile(ctx, in.ID))
		})
	httpapi.Add(ops, op("create-connection-profile", "POST", "/profiles", "Create a connection profile", "Profiles"), manage,
		func(ctx context.Context, in *struct{ Body ProfileInput }) (*httpapi.Versioned[Profile], error) {
			return httpapi.VersionedOf(s.SaveProfile(ctx, "", in.Body, nil))
		})
	httpapi.Add(ops, op("update-connection-profile", "PUT", "/profiles/{id}", "Replace a connection profile", "Profiles"), manage,
		func(ctx context.Context, in *struct {
			httpapi.ByID
			humakit.IfMatchInput
			Body ProfileInput
		}) (*httpapi.Versioned[Profile], error) {
			return httpapi.VersionedOf(s.SaveProfile(ctx, in.ID, in.Body, httpapi.Matches[Profile](in.IfMatchInput)))
		})
	httpapi.Add(ops, op("delete-connection-profile", "DELETE", "/profiles/{id}", "Delete a connection profile", "Profiles"), manage,
		func(ctx context.Context, in *httpapi.ByID) (*struct{}, error) {
			return nil, s.DeleteProfile(ctx, in.ID)
		})

	httpapi.Add(ops, op("get-my-options", "GET", "/me/options", "Get your preferences for every connection", "Library"), read,
		func(ctx context.Context, _ *struct{}) (*httpapi.Body[options.Options], error) {
			return httpapi.BodyOf(s.UserOptions(ctx))
		})
	httpapi.Add(ops, op("set-my-options", "PUT", "/me/options", "Replace your preferences for every connection", "Library"), read,
		func(ctx context.Context, in *struct{ Body options.Options }) (*httpapi.Body[options.Options], error) {
			return httpapi.BodyOf(s.SetUserOptions(ctx, in.Body))
		})
	inherited := op("get-inherited-options", "GET", "/options/inherited", "Get the options a new connection would inherit, and where each comes from", "Library")
	inherited.Extensions = noTools()
	httpapi.Add(ops, inherited, read, func(ctx context.Context, in *struct {
		ProfileID string `query:"profile_id"`
		FolderID  string `query:"folder_id"`
	}) (*httpapi.Body[options.Effective], error) {
		return httpapi.BodyOf(s.Inherited(ctx, in.ProfileID, in.FolderID))
	})
	s.credentialOperations(ops)
	s.certificateOperations(ops)
	s.fileOperations(ops)
	s.appOperations(ops)
}

// Passwords do not travel through a model, so credentials are no tools.
func (s *Service) credentialOperations(ops *httpapi.Operations) {
	const tag = "Credentials"
	in := httpapi.Can(Read) // the service decides by the owner
	hide := func(o huma.Operation) huma.Operation { o.Extensions = noTools(); return o }
	httpapi.Add(ops, hide(op("list-credentials", "GET", "/credentials", "List credentials, without their passwords", tag)), in,
		func(ctx context.Context, _ *struct{}) (*httpapi.List[Credential], error) {
			return httpapi.ListOf(s.Credentials(ctx))
		})
	httpapi.Add(ops, hide(op("get-credential", "GET", "/credentials/{id}", "Get a credential, without its password", tag)), in,
		func(ctx context.Context, in *httpapi.ByID) (*httpapi.Versioned[Credential], error) {
			return httpapi.VersionedOf(s.Credential(ctx, in.ID))
		})
	httpapi.Add(ops, hide(op("create-credential", "POST", "/credentials", "Save a credential", tag)), in,
		func(ctx context.Context, in *struct {
			Shared bool `query:"shared" doc:"For shared connections. Needs credentials:manage; without it credentials:personal."`
			Body   CredentialInput
		}) (*httpapi.Versioned[Credential], error) {
			return httpapi.VersionedOf(s.CreateCredential(ctx, in.Body, in.Shared))
		})
	httpapi.Add(ops, hide(op("update-credential", "PUT", "/credentials/{id}", "Replace a credential; without a password the stored one stays", tag)), in,
		func(ctx context.Context, in *struct {
			httpapi.ByID
			humakit.IfMatchInput
			Body CredentialInput
		}) (*httpapi.Versioned[Credential], error) {
			return httpapi.VersionedOf(s.UpdateCredential(ctx, in.ID, in.Body, httpapi.Matches[Credential](in.IfMatchInput)))
		})
	httpapi.Add(ops, hide(op("delete-credential", "DELETE", "/credentials/{id}", "Delete a credential", tag)), in,
		func(ctx context.Context, in *httpapi.ByID) (*struct{}, error) {
			return nil, s.DeleteCredential(ctx, in.ID)
		})
}

func (s *Service) certificateOperations(ops *httpapi.Operations) {
	const tag = "Certificates"
	hide := func(o huma.Operation) huma.Operation { o.Extensions = noTools(); return o }
	trust := httpapi.Can(CertificatesTrust)
	httpapi.Add(ops, op("list-certificates", "GET", "/certificates", "List certificates machines showed", tag), trust,
		func(ctx context.Context, _ *struct{}) (*httpapi.List[Certificate], error) {
			return httpapi.ListOf(s.Certificates(ctx))
		})
	httpapi.Add(ops, hide(op("add-certificate", "POST", "/certificates", "Trust a fingerprint for a machine", tag)), trust,
		func(ctx context.Context, in *struct {
			Body struct {
				Host   string `json:"host"`
				Port   int    `json:"port" minimum:"1" maximum:"65535"`
				SHA256 string `json:"sha256" doc:"SHA-256 fingerprint, with or without colons"`
			}
		}) (*httpapi.Versioned[Certificate], error) {
			return httpapi.VersionedOf(s.AddCertificate(ctx, in.Body.Host, in.Body.Port, in.Body.SHA256))
		})
	o := hide(op("trust-certificate", "POST", "/certificates/{id}/trust", "Trust a certificate a machine showed", tag))
	o.DefaultStatus = http.StatusOK
	httpapi.Add(ops, o, trust, func(ctx context.Context, in *struct {
		httpapi.ByID
		Body struct {
			Replace bool `json:"replace" required:"false" doc:"Trust the others of this machine no longer"`
		}
	}) (*httpapi.Versioned[Certificate], error) {
		return httpapi.VersionedOf(s.Trust(ctx, in.ID, in.Body.Replace))
	})
	httpapi.Add(ops, op("delete-certificate", "DELETE", "/certificates/{id}", "Forget a certificate", tag), trust,
		func(ctx context.Context, in *httpapi.ByID) (*struct{}, error) {
			return nil, s.ForgetCertificate(ctx, in.ID)
		})
}

func (s *Service) fileOperations(ops *httpapi.Operations) {
	const tag = "Import and export"
	read := httpapi.Can(Read)
	hide := func(o huma.Operation) huma.Operation { o.Extensions = noTools(); return o }
	preview := hide(op("preview-import", "POST", "/import/preview", "Read .rdp files or an export without saving anything", tag))
	preview.DefaultStatus = http.StatusOK
	preview.MaxBodyBytes = 4 << 20
	httpapi.Add(ops, preview, read, func(ctx context.Context, in *struct {
		Body struct {
			Files []struct {
				Name    string `json:"name" maxLength:"255"`
				Content []byte `json:"content" doc:"The file in Base64"`
			} `json:"files" minItems:"1" maxItems:"200"`
		}
	}) (*httpapi.List[ImportItem], error) {
		out := []ImportItem{}
		for _, f := range in.Body.Files {
			out = append(out, readFile(f.Name, f.Content)...)
		}
		if len(out) > 1000 {
			return nil, apperr.New(apperr.CodeInvalid, "an import may have 1000 connections")
		}
		have, err := s.Connections(ctx, Filter{})
		if err != nil {
			return nil, err
		}
		for i := range out {
			for _, x := range have {
				if out[i].Error == "" && x.SameMachine(out[i].Connection) {
					out[i].Duplicate = x.Name
				}
			}
		}
		return httpapi.ListOf(out, nil)
	})
	imp := hide(op("import-connections", "POST", "/import", "Create several connections, all or none", tag))
	imp.MaxBodyBytes = 4 << 20
	httpapi.Add(ops, imp, read, func(ctx context.Context, in *struct {
		Body struct {
			Shared      bool              `json:"shared" required:"false"`
			Connections []ConnectionInput `json:"connections" minItems:"1" maxItems:"1000"`
		}
	}) (*httpapi.List[Connection], error) {
		return httpapi.ListOf(s.Import(ctx, in.Body.Connections, in.Body.Shared))
	})
	type exportInput struct {
		IDs []string `query:"ids" doc:"Only these connections"`
	}
	httpapi.Add(ops, hide(op("export-connections", "GET", "/export", "Export the connections you see, without passwords", tag)), read,
		func(ctx context.Context, in *exportInput) (*exportedJSON, error) {
			e, err := s.export(ctx, in.IDs)
			if err != nil {
				return nil, err
			}
			return &exportedJSON{Disposition: `attachment; filename="viewport-connections.json"`, Body: e}, nil
		})
	httpapi.Add(ops, hide(op("export-connections-yaml", "GET", "/export/yaml", "Export the connections you see as YAML, without passwords", tag)), read,
		func(ctx context.Context, in *exportInput) (*download, error) {
			e, err := s.export(ctx, in.IDs)
			if err != nil {
				return nil, err
			}
			body, err := toYAML(e)
			return &download{ContentType: "application/yaml", Disposition: `attachment; filename="viewport-connections.yaml"`, Body: body}, err
		})
	httpapi.Add(ops, hide(op("export-rdp-file", "GET", "/connections/{id}/rdp", "Export a connection as a .rdp file, without a password", tag)), read,
		func(ctx context.Context, in *httpapi.ByID) (*download, error) {
			x, err := s.Connection(ctx, in.ID)
			if err != nil {
				return nil, err
			}
			eff, err := s.Effective(ctx, x, nil)
			if err != nil {
				return nil, err
			}
			return &download{ContentType: "application/x-rdp", Disposition: `attachment; filename="` + asciiName(x.Name) + `.rdp"`,
				Body: rdpfile.Write(x.Host, x.Port, x.Username, x.Domain, eff.Options)}, nil
		})
}

// exportedJSON is a file for people too, but its shape is part of the API.
type exportedJSON struct {
	Disposition string `header:"Content-Disposition"`
	Body        Exported
}

// download is a file for people.
type download struct {
	ContentType string `header:"Content-Type"`
	Disposition string `header:"Content-Disposition"`
	Body        []byte
}

func (s *Service) export(ctx context.Context, ids []string) (Exported, error) {
	list, err := s.Connections(ctx, Filter{})
	out := Exported{Format: "viewport/1", Connections: []ConnectionInput{}}
	for _, x := range list {
		if len(ids) > 0 && !slices.Contains(ids, x.ID) {
			continue
		}
		c := x.ConnectionInput
		// IDs and people mean nothing to another installation.
		c.FolderID, c.ProfileID, c.CredentialID, c.Access = "", "", "", []string{}
		out.Connections = append(out.Connections, c)
	}
	return out, err
}

// toYAML goes through JSON, so that both formats have the same names.
func toYAML(v any) ([]byte, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var plain any
	if err := yaml.Unmarshal(b, &plain); err != nil {
		return nil, err
	}
	return yaml.Marshal(plain)
}

func fromYAML(b []byte, v any) error {
	var plain any
	if err := yaml.Unmarshal(b, &plain); err != nil {
		return err
	}
	j, err := json.Marshal(plain)
	if err != nil {
		return err
	}
	return json.Unmarshal(j, v)
}

func asciiName(s string) string {
	s = strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' || r == ' ' {
			return r
		}
		return '-'
	}, s)
	return s
}

// readFile reads a .rdp file or an export of ViewPort.
func readFile(name string, content []byte) []ImportItem {
	failed := func(err error) []ImportItem {
		return []ImportItem{{File: name, Error: err.Error(), Notes: []rdpfile.Note{}, Connection: emptyInput()}}
	}
	if ext := strings.ToLower(filepath.Ext(name)); ext == ".json" || ext == ".yaml" || ext == ".yml" {
		read := json.Unmarshal
		if ext != ".json" {
			read = fromYAML
		}
		var e Exported
		if err := read(content, &e); err != nil || e.Format != "viewport/1" {
			return failed(errors.New("this is not an export of ViewPort"))
		}
		out := []ImportItem{}
		for _, c := range e.Connections {
			c.FolderID, c.ProfileID, c.CredentialID, c.Access = "", "", "", []string{}
			it := ImportItem{File: name, Connection: c, Notes: []rdpfile.Note{}}
			if err := it.Connection.validate(""); err != nil {
				it.Error = err.Error()
			}
			out = append(out, it)
		}
		return out
	}
	f, err := rdpfile.Parse(content)
	if err != nil {
		return failed(err)
	}
	c := emptyInput()
	c.Name, c.Host, c.Port, c.Username, c.Domain, c.Options = strings.TrimSuffix(name, ".rdp"), f.Host, f.Port, f.Username, f.Domain, f.Options
	if c.Name == "" {
		c.Name = f.Host
	}
	it := ImportItem{File: name, Connection: c, Notes: f.Notes}
	if err := it.Connection.validate(""); err != nil {
		it.Error = err.Error()
	}
	return []ImportItem{it}
}

func emptyInput() ConnectionInput {
	return ConnectionInput{Port: 3389, FallbackHosts: []string{}, Tags: []string{}, Access: []string{}}
}

// Import creates several connections, all or none.
func (s *Service) Import(ctx context.Context, list []ConnectionInput, shared bool) ([]Connection, error) {
	c, err := s.caller(ctx)
	if err != nil {
		return nil, err
	}
	owner := c.UserID
	if shared {
		owner = ""
	}
	if err := c.edits(owner, Write, Personal); err != nil {
		return nil, err
	}
	out := []Connection{}
	for i := range list {
		if err := list[i].validate(owner); err != nil {
			return nil, err
		}
	}
	err = s.st.Tx(ctx, "connections.import", func(tx *sqlitedb.Tx) error {
		out = out[:0]
		for _, in := range list {
			x, err := s.insert(ctx, tx, c, owner, in)
			if err != nil {
				return err
			}
			out = append(out, x)
		}
		return nil
	})
	return out, err
}
