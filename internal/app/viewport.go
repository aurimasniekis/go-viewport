package app

import (
	"context"

	"github.com/aurimasniekis/go-x/auth/rbac"
	"github.com/aurimasniekis/go-x/health"

	"github.com/aurimasniekis/terraform-provider-terralink/sdk/link"

	"github.com/aurimasniekis/go-viewport/internal/destination"
	"github.com/aurimasniekis/go-viewport/internal/httpapi"
	"github.com/aurimasniekis/go-viewport/internal/identity"
	"github.com/aurimasniekis/go-viewport/internal/library"
	"github.com/aurimasniekis/go-viewport/internal/modules"
	"github.com/aurimasniekis/go-viewport/internal/publish"
	"github.com/aurimasniekis/go-viewport/internal/rdp"
	"github.com/aurimasniekis/go-viewport/internal/sessions"
	"github.com/aurimasniekis/go-viewport/internal/settings"
	"github.com/aurimasniekis/go-viewport/internal/storage"
)

// wireViewPort makes the library and the sessions. A missing worker does not
// keep the server from starting: the library works, and the health page and
// every attempt to connect say what is wrong.
func (a *App) wireViewPort(ctx context.Context, o Options) error {
	a.Library = library.New(a.Store, a.Users, a.cfg.RDP.SecretsDir)
	path, missing := rdp.Find(a.cfg.RDP.Worker)
	if missing != nil {
		a.log.Error("remote desktops cannot be opened", "error", missing)
	}
	var err error
	a.Sessions, err = sessions.New(ctx, sessions.Config{
		Store: a.Store, Library: a.Library, Users: a.Users, Missing: missing, Dir: a.cfg.TransferDir(), Origin: a.cfg.PublicURL(), Watch: a.streamGuard,
		Resolver: o.Resolver, Dial: o.Dial, Log: a.log, Launcher: rdp.Launcher{Path: path, CAFile: a.cfg.RDP.CAFile, Log: a.log},
	})
	return err
}

// viewportModule is the product: it cannot be turned off.
func (a *App) viewportModule() modules.Module {
	perm := func(p rbac.Permission, from rbac.Role, label string) identity.Permission {
		return identity.Permission{Permission: p, Label: label, From: from}
	}
	event := func(name, description string) publish.EventType {
		return publish.EventType{Name: name, Description: description}
	}
	return modules.Module{
		ID: "viewport",
		Permissions: []identity.Permission{
			perm(library.Read, identity.RoleViewer, "See connections, and one's own sessions"),
			perm(library.Connect, identity.RoleViewer, "Open connections"),
			perm(sessions.Control, identity.RoleViewer, "Use keyboard and mouse in a session"),
			perm(sessions.ClipboardSend, identity.RoleViewer, "Send clipboard text to a remote machine"),
			perm(sessions.ClipboardReceive, identity.RoleViewer, "Receive clipboard text from a remote machine"),
			perm(sessions.Upload, identity.RoleViewer, "Send files to a remote machine"),
			perm(sessions.Download, identity.RoleViewer, "Fetch files from a remote machine"),
			perm(sessions.AudioOutput, identity.RoleViewer, "Hear the sound of a remote machine"),
			perm(library.CredentialsUse, identity.RoleViewer, "Use shared credentials, without seeing the password"),
			perm(library.CredentialsOwn, identity.RoleViewer, "Save credentials of one's own"),
			perm(library.Personal, identity.RoleEditor, "Have connections and folders of one's own"),
			perm(library.Quick, identity.RoleEditor, "Connect to machines that are not in the library"),
			perm(library.Write, identity.RoleEditor, "Create, change and delete shared connections"),
			perm(library.FoldersManage, identity.RoleEditor, "Manage shared folders"),
			perm(library.ProfilesManage, identity.RoleEditor, "Manage connection profiles"),
			perm(library.All, identity.RoleAdmin, "See every shared connection, whatever its access list"),
			perm(library.CredentialsManage, identity.RoleAdmin, "Manage shared credentials"),
			perm(library.CertificatesTrust, identity.RoleAdmin, "Decide which certificates of machines are trusted"),
			perm(sessions.ReadAll, identity.RoleAdmin, "See everybody's sessions and history"),
			perm(sessions.Terminate, identity.RoleAdmin, "End everybody's sessions"),
		},
		Operations: func(ops *httpapi.Operations) {
			a.Library.Operations(ops)
			a.Sessions.Operations(ops)
			httpapi.AddSettings(ops, a.Store, destination.Section, nil)
		},
		Settings: []settings.Raw{destination.Section, sessions.Section, sessions.PolicySection},
		Events: []publish.EventType{
			event("connection.created", "A connection was added to the library."),
			event("connection.updated", "A connection was changed."),
			event("connection.deleted", "A connection was deleted."),
			event("session.created", "Somebody asked for a session."),
			event("session.connected", "A session reached the remote desktop."),
			event("session.detached", "The browser of a session went away; the session goes on for a while."),
			event("session.resumed", "A browser came back to a session."),
			event("session.disconnected", "A session ended."),
			event("session.failed", "A session could not connect or broke."),
			event("session.expired", "A session ended because of a time limit."),
			event("transfer.started", "A file transfer began. The event does not name the file."),
			event("transfer.completed", "A file transfer was completed."),
			event("transfer.failed", "A file transfer failed or was canceled."),
			event("certificate.changed", "A machine showed another certificate than the trusted one."),
			event("access.denied", "Somebody tried to connect to what the rules do not allow."),
		},
		Kinds: map[string]rbac.Permission{
			"connection": library.Read, "folder": library.Read, "profile": library.Read, "credential": library.CredentialsUse,
			"certificate": library.CertificatesTrust, "session": library.Read,
		},
		Workers: []func(context.Context){func(ctx context.Context) { a.Sessions.Run(ctx) }},
		Checks:  []health.Check{{Name: "rdp_worker", Func: func(ctx context.Context) error { return a.Sessions.Check(ctx) }}},
		Storage: []storage.Category{
			storage.Table{Name: "rdp_sessions", Time: "created_at", Bytes: "300 + length(connection_name) + length(host) + length(end_message)", Keep: "ended_at = 0"}.
				Category(a.Store, "sessions", "Session history", "Who connected where and when. Open sessions are kept."),
			storage.Table{Name: "transfers", Time: "created_at", Bytes: "200 + length(name)", Keep: "ended_at = 0"}.
				Category(a.Store, "transfers", "Transfer history", "Names and sizes of transferred files, never their contents."),
		},
		TerraLink: func(l *link.Link) error { return a.Library.TerraLink(l, a.log) },
	}
}
