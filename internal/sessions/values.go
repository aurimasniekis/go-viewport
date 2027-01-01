package sessions

import (
	"time"

	"github.com/aurimasniekis/go-x/apperr"

	"github.com/aurimasniekis/go-viewport/internal/options"
	"github.com/aurimasniekis/go-viewport/internal/settings"
)

// Limits are the installation's limits of sessions.
type Limits struct {
	MaxSessions       int `json:"max_sessions" minimum:"1" maximum:"1000" doc:"Sessions at the same time"`
	MaxPerUser        int `json:"max_per_user" minimum:"1" maximum:"1000" doc:"Sessions of one person at the same time"`
	MaxPerHost        int `json:"max_per_host" minimum:"0" maximum:"1000" doc:"Sessions to one machine at the same time; 0: no limit"`
	DetachSeconds     int `json:"detach_seconds" minimum:"0" maximum:"86400" doc:"How long a session goes on without a browser"`
	IdleMinutes       int `json:"idle_minutes" minimum:"0" maximum:"10080" doc:"Minutes without keyboard, mouse or touch until a session ends; 0: never"`
	MaxHours          int `json:"max_hours" minimum:"0" maximum:"720" doc:"Hours until a session ends in any case; 0: never"`
	ReconnectAttempts int `json:"reconnect_attempts" minimum:"0" maximum:"20" doc:"How often a broken connection is tried again"`
	ClipboardKiB      int `json:"clipboard_kib" minimum:"1" maximum:"16384" doc:"The largest clipboard text"`
	FileMiB           int `json:"file_mib" minimum:"1" maximum:"102400" doc:"The largest file"`
	SessionFilesMiB   int `json:"session_files_mib" minimum:"1" maximum:"102400" doc:"Uploaded files one session may hold on the server"`
	Transfers         int `json:"transfers" minimum:"1" maximum:"20" doc:"Downloads of one session at the same time"`
}

// Section is the settings section of Limits.
//
//nolint:gochecknoglobals // read-only definition
var Section = settings.Define("sessions", "Sessions",
	func() Limits {
		return Limits{MaxSessions: 10, MaxPerUser: 3, DetachSeconds: 60, IdleMinutes: 30, MaxHours: 12, ReconnectAttempts: 5,
			ClipboardKiB: 4096, FileMiB: 1024, SessionFilesMiB: 5120, Transfers: 2}
	},
	func(s *Limits, v *apperr.Validation) {
		for _, c := range []struct {
			name            string
			val, low, upper int
		}{
			{"max_sessions", s.MaxSessions, 1, 1000}, {"max_per_user", s.MaxPerUser, 1, 1000}, {"max_per_host", s.MaxPerHost, 0, 1000},
			{"detach_seconds", s.DetachSeconds, 0, 86400}, {"idle_minutes", s.IdleMinutes, 0, 10080}, {"max_hours", s.MaxHours, 0, 720},
			{"reconnect_attempts", s.ReconnectAttempts, 0, 20}, {"clipboard_kib", s.ClipboardKiB, 1, 16384}, {"file_mib", s.FileMiB, 1, 102400},
			{"session_files_mib", s.SessionFilesMiB, 1, 102400}, {"transfers", s.Transfers, 1, 20},
		} {
			v.Check(c.val >= c.low && c.val <= c.upper, c.name, "must be %d to %d", c.low, c.upper)
		}
	}, nil)

// PolicySection holds what no connection, person or session can go beyond.
//
//nolint:gochecknoglobals // read-only definition
var PolicySection = settings.Define("policy", "Session policy",
	func() options.Policy {
		return options.Policy{Clipboard: "bidirectional", Files: "bidirectional", Audio: true, MaxPixels: 3840 * 2160, MaxFPS: 60}
	},
	func(s *options.Policy, v *apperr.Validation) {
		check := options.Options{Clipboard: &s.Clipboard, Files: &s.Files, MaxPixels: &s.MaxPixels, FPS: &s.MaxFPS}
		check.Check(v, "")
	}, nil)

const (
	ticketLife   = 30 * time.Second
	retryLife    = 2 * time.Minute
	recheckEvery = 5 * time.Second
	pingEvery    = 25 * time.Second
	pingTimeout  = 15 * time.Second
	writeTimeout = 30 * time.Second
	closeTimeout = 10 * time.Second // for what is on its way, the close and its answer
	stableAfter  = 30 * time.Second
	warnBefore   = time.Minute
)
