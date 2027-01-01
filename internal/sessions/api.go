package sessions

import (
	"context"
	"database/sql"
	"net/http"
	"strconv"
	"strings"

	"github.com/danielgtaylor/huma/v2"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/auth/webapi"
	"github.com/aurimasniekis/go-x/httpmw"
	"github.com/aurimasniekis/go-x/humakit"
	"github.com/aurimasniekis/go-x/mcpserver"

	"github.com/aurimasniekis/go-viewport/internal/httpapi"
	"github.com/aurimasniekis/go-viewport/internal/library"
	"github.com/aurimasniekis/go-viewport/internal/options"
	"github.com/aurimasniekis/go-viewport/internal/store"
)

// Ticket lets a browser attach once.
type Ticket struct {
	Ticket      string `json:"ticket" doc:"Send it as the second WebSocket subprotocol, ticket.<value>, within 30 seconds"`
	Subprotocol string `json:"subprotocol"`
}

// Status is what is known about a connection without connecting.
type Status struct {
	Open              []View   `json:"open" doc:"Your sessions on it that are open now"`
	Last              *View    `json:"last,omitempty" doc:"The latest session of it that you may see"`
	SavedLogin        bool     `json:"saved_login" doc:"Your password for it is saved, so none has to be typed"`
	SavedLoginMissing []string `json:"saved_login_missing,omitempty" doc:"Addresses of the connection your saved password does not go to, such as one that was added later. Starting a session with the password and remember covers them."`
}

func op(id, method, path, summary string) huma.Operation {
	o := huma.Operation{OperationID: id, Method: method, Path: path, Summary: summary, Tags: []string{"Sessions"}, DefaultStatus: http.StatusOK}
	return o
}

// browser marks what only the interface does: it is not a tool of the MCP server.
func browser(id, method, path, summary string) huma.Operation {
	o := op(id, method, path, summary)
	o.Extensions = map[string]any{mcpserver.ExtClass: "excluded"}
	return o
}

func person(ctx context.Context) (webapi.Principal, error) {
	p, _ := webapi.PrincipalFrom(ctx)
	if p.FromToken() {
		return p, apperr.New(apperr.CodeForbidden, "only a signed-in browser can do this")
	}
	return p, nil
}

// Operations declares the API of sessions.
func (m *Manager) Operations(ops *httpapi.Operations) {
	read, connect := httpapi.Can(library.Read), httpapi.Can(library.Connect)
	start := browser("start-session", "POST", "/sessions", "Open a remote desktop")
	start.DefaultStatus = http.StatusCreated
	httpapi.Add(ops, start, connect, func(ctx context.Context, in *struct{ Body StartInput }) (*httpapi.Body[View], error) {
		p, err := person(ctx)
		if err != nil {
			return nil, err
		}
		return httpapi.BodyOf(m.Start(ctx, p.UserID, in.Body, httpmw.ClientIPFrom(ctx)))
	})
	httpapi.Add(ops, op("list-my-sessions", "GET", "/sessions", "List open sessions"), read,
		func(ctx context.Context, in *struct {
			All bool `query:"all" doc:"Those of everybody. Needs sessions:read-all."`
		}) (*httpapi.List[View], error) {
			p, _ := webapi.PrincipalFrom(ctx)
			who := p.UserID
			if in.All {
				if !p.Can(ReadAll) {
					return nil, apperr.New(apperr.CodeForbidden, "this needs the permission %s", ReadAll)
				}
				who = ""
			}
			return httpapi.ListOf(m.Live(who), nil)
		})
	httpapi.Add(ops, op("get-session-status", "GET", "/sessions/{id}", "Get a session, open or ended"), read,
		func(ctx context.Context, in *httpapi.ByID) (*httpapi.Body[View], error) {
			p, _ := webapi.PrincipalFrom(ctx)
			if s, err := m.Get(p.UserID, in.ID); err == nil {
				return httpapi.BodyOf(s.View(), nil)
			}
			v, err := m.Row(ctx, in.ID)
			if err == nil && v.UserID != p.UserID && !p.Can(ReadAll) {
				err = apperr.New(apperr.CodeNotFound, "there is no such session")
			}
			return httpapi.BodyOf(v, err)
		})
	httpapi.Add(ops, browser("attach-session", "POST", "/sessions/{id}/attach", "Get a ticket to show a session in this browser"), connect,
		func(ctx context.Context, in *httpapi.ByID) (*httpapi.Body[Ticket], error) {
			p, err := person(ctx)
			if err != nil {
				return nil, err
			}
			t, err := m.Ticket(p.UserID, p.SessionID, in.ID)
			return httpapi.BodyOf(Ticket{Ticket: t, Subprotocol: Subprotocol}, err)
		})
	httpapi.Add(ops, browser("retry-session", "POST", "/sessions/{id}/retry", "Try a session that failed again"), connect,
		func(ctx context.Context, in *struct {
			httpapi.ByID
			Body struct {
				Username string `json:"username" required:"false" maxLength:"255"`
				Domain   string `json:"domain" required:"false" maxLength:"255"`
				Password string `json:"password,omitempty" required:"false" writeOnly:"true" maxLength:"1024" doc:"Leave it out to use the same one"`
				Remember bool   `json:"remember" required:"false" doc:"Save this password once the machine took it"`
			}
		}) (*httpapi.Body[View], error) {
			return with(ctx, m, in.ID, func(s *Session) error {
				return s.Retry(ctx, strings.TrimSpace(in.Body.Username), strings.TrimSpace(in.Body.Domain), in.Body.Password, in.Body.Remember)
			})
		})
	httpapi.Add(ops, browser("reconnect-session", "POST", "/sessions/{id}/reconnect", "Connect a session again, for options or a size that need it"), connect,
		func(ctx context.Context, in *struct {
			httpapi.ByID
			Body struct {
				Width  int `json:"width" required:"false" minimum:"0" maximum:"16384"`
				Height int `json:"height" required:"false" minimum:"0" maximum:"16384"`
			}
		}) (*httpapi.Body[View], error) {
			return with(ctx, m, in.ID, func(s *Session) error { return s.Restart(in.Body.Width, in.Body.Height) })
		})
	httpapi.Add(ops, browser("set-session-options", "PATCH", "/sessions/{id}/options", "Change options of a running session"), connect,
		func(ctx context.Context, in *struct {
			httpapi.ByID
			Body options.Options
		}) (*httpapi.Body[OptionsResult], error) {
			p, err := person(ctx)
			if err != nil {
				return nil, err
			}
			s, err := m.Get(p.UserID, in.ID)
			if err != nil {
				return nil, err
			}
			v, changes, err := s.SetOptions(ctx, in.Body)
			return httpapi.BodyOf(OptionsResult{Session: v, Changes: changes}, err)
		})
	end := op("end-session", "DELETE", "/sessions/{id}", "Disconnect a session. Programs on the remote machine keep running.")
	end.DefaultStatus = http.StatusNoContent
	httpapi.Add(ops, end, read, func(ctx context.Context, in *httpapi.ByID) (*struct{}, error) {
		p, _ := webapi.PrincipalFrom(ctx)
		return nil, m.End(ctx, p.UserID, in.ID, p.Can(Terminate))
	})
	m.fileOperations(ops)
	m.statusOperations(ops)
	httpapi.AddSettings(ops, m.Store, Section, nil)
	httpapi.AddSettings(ops, m.Store, PolicySection, nil)
}

// OptionsResult says what became of each changed option.
type OptionsResult struct {
	Session View     `json:"session"`
	Changes []Change `json:"changes"`
}

func with(ctx context.Context, m *Manager, id string, f func(*Session) error) (*httpapi.Body[View], error) {
	p, err := person(ctx)
	if err != nil {
		return nil, err
	}
	s, err := m.Get(p.UserID, id)
	if err != nil {
		return nil, err
	}
	if err := f(s); err != nil {
		return nil, err
	}
	return httpapi.BodyOf(s.View(), nil)
}

func (m *Manager) fileOperations(ops *httpapi.Operations) {
	mine := func(ctx context.Context, id string) (*Session, error) {
		p, err := person(ctx)
		if err != nil {
			return nil, err
		}
		return m.Get(p.UserID, id)
	}
	upload := httpapi.Can(Upload)
	begin := browser("start-upload", "POST", "/sessions/{id}/uploads", "Announce files to send to the remote machine")
	begin.DefaultStatus = http.StatusCreated
	httpapi.Add(ops, begin, upload, func(ctx context.Context, in *struct {
		httpapi.ByID
		Body struct {
			Files []NewFile `json:"files" minItems:"1" maxItems:"200"`
		}
	}) (*httpapi.Body[UploadView], error) {
		s, err := mine(ctx, in.ID)
		if err != nil {
			return nil, err
		}
		return httpapi.BodyOf(s.StartUpload(ctx, in.Body.Files))
	})
	cancel := browser("cancel-upload", "DELETE", "/sessions/{id}/uploads/{upload}", "Cancel an upload and remove its files from the server")
	cancel.DefaultStatus = http.StatusNoContent
	httpapi.Add(ops, cancel, upload, func(ctx context.Context, in *struct {
		httpapi.ByID
		Upload uint32 `path:"upload"`
	}) (*struct{}, error) {
		s, err := mine(ctx, in.ID)
		if err != nil {
			return nil, err
		}
		return nil, s.CancelUpload(ctx, in.Upload)
	})
	stop := browser("cancel-download", "DELETE", "/sessions/{id}/downloads/{transfer}", "Cancel a download")
	stop.DefaultStatus = http.StatusNoContent
	httpapi.Add(ops, stop, httpapi.Can(Download), func(ctx context.Context, in *struct {
		httpapi.ByID
		Transfer string `path:"transfer"`
	}) (*struct{}, error) {
		s, err := mine(ctx, in.ID)
		if err != nil {
			return nil, err
		}
		return nil, s.CancelDownload(in.Transfer)
	})
}

func (m *Manager) statusOperations(ops *httpapi.Operations) {
	read := httpapi.Can(library.Read)
	httpapi.Add(ops, op("get-connection-history", "GET", "/history", "List sessions, the newest first"), read,
		func(ctx context.Context, in *struct {
			humakit.PageParams
			ConnectionID string `query:"connection_id"`
			State        string `query:"state" enum:"disconnected,failed,expired" doc:"How the session ended"`
			All          bool   `query:"all" doc:"Those of everybody. Needs sessions:read-all."`
		}) (*httpapi.Body[humakit.Page[View]], error) {
			p, _ := webapi.PrincipalFrom(ctx)
			q := Query{UserID: p.UserID, ConnectionID: in.ConnectionID, State: in.State}
			if in.All {
				if !p.Can(ReadAll) {
					return nil, apperr.New(apperr.CodeForbidden, "this needs the permission %s", ReadAll)
				}
				q.UserID = ""
			}
			return httpapi.BodyOf(m.History(ctx, q, in.PageParams))
		})
	httpapi.Add(ops, op("get-connection-status", "GET", "/connections/{id}/status", "Get your open sessions and the last one of a connection"), read,
		func(ctx context.Context, in *httpapi.ByID) (*httpapi.Body[Status], error) {
			x, err := m.Library.Connection(ctx, in.ID)
			if err != nil {
				return nil, err
			}
			p, _ := webapi.PrincipalFrom(ctx)
			out := Status{Open: []View{}}
			if out.SavedLogin, out.SavedLoginMissing, err = m.Library.Remembered(ctx, x); err != nil {
				return nil, err
			}
			for _, v := range m.Live(p.UserID) {
				if v.ConnectionID == in.ID {
					out.Open = append(out.Open, v)
				}
			}
			page, err := m.History(ctx, Query{UserID: p.UserID, ConnectionID: in.ID}, humakit.PageParams{Limit: 1})
			if len(page.Items) > 0 {
				out.Last = &page.Items[0]
			}
			return httpapi.BodyOf(out, err)
		})
	httpapi.Add(ops, op("get-connection-url", "GET", "/connections/{id}/url", "Get the address that opens a connection in a browser"), read,
		func(ctx context.Context, in *httpapi.ByID) (*httpapi.Body[struct {
			URL string `json:"url" doc:"The person has to be signed in to ViewPort"`
		}], error) {
			x, err := m.Library.Connection(ctx, in.ID)
			if err != nil {
				return nil, err
			}
			return httpapi.BodyOf(struct {
				URL string `json:"url" doc:"The person has to be signed in to ViewPort"`
			}{m.Origin + "/connect/" + x.ID}, nil)
		})
	httpapi.Add(ops, op("get-effective-options", "GET", "/connections/{id}/effective", "Get the options a session of yours would have, and where each comes from"), read,
		func(ctx context.Context, in *httpapi.ByID) (*httpapi.Body[options.Effective], error) {
			x, err := m.Library.Connection(ctx, in.ID)
			if err != nil {
				return nil, err
			}
			eff, err := m.Library.Effective(ctx, x, nil)
			if err != nil {
				return nil, err
			}
			policy, err := PolicySection.Get(ctx, m.Store.Read())
			p, _ := webapi.PrincipalFrom(ctx)
			eff.Restrict(policy, m.limitOf(p.UserID))
			return httpapi.BodyOf(eff, err)
		})
}

// History lists sessions from the database.
func (m *Manager) History(ctx context.Context, q Query, page humakit.PageParams) (humakit.Page[View], error) {
	none := humakit.Page[View]{Items: []View{}}
	where, args := []string{"1 = 1"}, []any{}
	add := func(cond string, a ...any) { where, args = append(where, cond), append(args, a...) }
	if q.UserID != "" {
		add("user_id = ?", q.UserID)
	}
	if q.ConnectionID != "" {
		add("connection_id = ?", q.ConnectionID)
	}
	if q.State != "" {
		add("state = ?", q.State)
	}
	key, id, err := page.After()
	if err != nil {
		return none, err
	}
	if key != "" {
		at, err := strconv.ParseInt(key, 10, 64)
		if err != nil {
			return none, apperr.New(apperr.CodeInvalid, "the cursor is not one of this list")
		}
		add("(created_at, id) < (?, ?)", at, id)
	}
	size := page.Size()
	rows, err := m.Store.Read().QueryContext(ctx, `SELECT `+rowColumns+` FROM rdp_sessions WHERE `+strings.Join(where, " AND ")+` ORDER BY created_at DESC, id DESC LIMIT ?`, append(args, size+1)...)
	items, err := store.Collect(rows, err, func(r *sql.Rows) (View, error) { return scanRow(r.Scan) })
	if err != nil {
		return none, err
	}
	return humakit.Paginate(items, size, func(v View) (string, string) { return strconv.FormatInt(v.CreatedAt.UnixMilli(), 10), v.ID }), nil
}
