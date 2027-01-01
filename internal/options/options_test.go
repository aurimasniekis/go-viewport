package options

import (
	"reflect"
	"testing"

	"github.com/aurimasniekis/go-x/apperr"
)

func all() Limit { return Limit{true, true, true, true, true, true} }

func open() Policy {
	return Policy{Clipboard: "bidirectional", Files: "bidirectional", Audio: true, MaxPixels: 7680 * 4320}
}

func TestDefaultsAreComplete(t *testing.T) {
	o := Defaults()
	fields(&o, func(name string, v reflect.Value) {
		if v.IsNil() {
			t.Errorf("%s has no default", name)
		}
	})
	var v apperr.Validation
	if o.Check(&v, ""); v.Err() != nil {
		t.Error(v.Err())
	}
}

func TestTheLastLayerWins(t *testing.T) {
	e := Resolve(
		Layer{Source: "profile", Name: "Office", Options: Options{Quality: ptr("high"), Audio: ptr("off")}},
		Layer{Source: "folder", Name: "Servers", Options: Options{Quality: ptr("balanced")}},
		Layer{Source: "connection", Options: Options{ViewOnly: ptr(true)}},
	)
	if *e.Options.Quality != "balanced" || e.Origins["quality"] != (Origin{Source: "folder", Name: "Servers"}) {
		t.Errorf("quality is %s from %v", *e.Options.Quality, e.Origins["quality"])
	}
	if *e.Options.Audio != "off" || e.Origins["audio"].Name != "Office" || e.Origins["view_only"].Source != "connection" || e.Origins["fps"].Source != "default" {
		t.Errorf("%+v", e.Origins)
	}
}

// Who may only use a connection cannot lift what those who may change it set.
func TestAPersonCannotLiftRestrictions(t *testing.T) {
	want := Options{Clipboard: ptr("bidirectional"), Files: ptr("bidirectional"), Audio: ptr("local"), ViewOnly: ptr(false)}
	for _, from := range []string{"profile", "folder", "connection"} {
		e := Resolve(
			Layer{Source: from, Options: Options{Clipboard: ptr("disabled"), Files: ptr("upload_only"), Audio: ptr("off"), ViewOnly: ptr(true)}},
			Layer{Source: "user", Options: Options{ViewOnly: ptr(false)}},
			Layer{Source: "session", Options: want},
		)
		o := e.Options
		if *o.Clipboard != "disabled" || *o.Files != "upload_only" || *o.Audio != "off" || !*o.ViewOnly {
			t.Errorf("%s: lifted to %s", from, o.Stored())
		}
		for name, locked := range map[string]bool{"clipboard": true, "files": false, "audio": true, "view_only": true} {
			if got := e.Origins[name]; got.Source != from || got.Locked != locked {
				t.Errorf("%s: %s is from %+v", from, name, got)
			}
			if o.Has(name, want) {
				t.Errorf("%s: %s counts as changed", from, name)
			}
		}
	}
	// Less is always possible.
	e := Resolve(Layer{Source: "connection", Options: Options{Clipboard: ptr("remote_to_local")}},
		Layer{Source: "session", Options: Options{Clipboard: ptr("local_to_remote"), Files: ptr("download_only"), ViewOnly: ptr(true)}})
	if o := e.Options; *o.Clipboard != "disabled" || *o.Files != "download_only" || !*o.ViewOnly || e.Origins["files"].Source != "session" {
		t.Errorf("got %s", o.Stored())
	}
}

func TestNothingOverridesThePolicy(t *testing.T) {
	p := open()
	p.Clipboard, p.Files, p.Audio, p.RequireNLA, p.MaxFPS = "remote_to_local", "disabled", false, true, 20
	e := Resolve(Layer{Source: "session", Options: Options{Clipboard: ptr("bidirectional"), Files: ptr("upload_only"), Audio: ptr("local"), RequireNLA: ptr(false), FPS: ptr(0)}})
	e.Restrict(p, all())
	o := e.Options
	if *o.Clipboard != "remote_to_local" || *o.Files != "disabled" || *o.Audio != "off" || !*o.RequireNLA || *o.FPS != 20 {
		t.Errorf("got %s", o.Stored())
	}
	for _, name := range []string{"clipboard", "files", "audio", "require_nla", "fps"} {
		if e.Origins[name].Source != "policy" {
			t.Errorf("%s says it is from %q", name, e.Origins[name].Source)
		}
	}
	if got := EncodingOf(o, p.MaxFPS).FPS; got != 20 {
		t.Errorf("encodes %d frames", got)
	}
}

func TestVideoPassesOnlyWithoutALimit(t *testing.T) {
	for _, c := range []struct {
		quality string
		limit   int
		want    bool
	}{{"automatic", 0, true}, {"high", 60, true}, {"automatic", 30, false}, {"balanced", 0, false}, {"low_bandwidth", 0, false}} {
		o := Resolve().Options
		o.Quality = &c.quality
		if got := EncodingOf(o, c.limit).Video; got != c.want {
			t.Errorf("%s below %d: got %v", c.quality, c.limit, got)
		}
	}
}

func TestPermissionsLowerTheOptions(t *testing.T) {
	e := Resolve()
	e.Restrict(open(), Limit{ClipboardReceive: true, Upload: true})
	o := e.Options
	if *o.Clipboard != "remote_to_local" || *o.Files != "upload_only" || *o.Audio != "off" || !*o.ViewOnly {
		t.Errorf("got %s", o.Stored())
	}
}

func TestOppositeDirectionsLeaveNothing(t *testing.T) {
	p := open()
	p.Clipboard = "local_to_remote"
	e := Resolve(Layer{Source: "connection", Options: Options{Clipboard: ptr("remote_to_local")}})
	if e.Restrict(p, all()); *e.Options.Clipboard != "disabled" {
		t.Errorf("got %s", *e.Options.Clipboard)
	}
}

func TestOnlyKeepsWhatAUserMaySet(t *testing.T) {
	o := Options{Quality: ptr("high"), RequireNLA: ptr(false), Clipboard: ptr("disabled")}.Only(Personal)
	if got := o.Names(); len(got) != 1 || got[0] != "quality" {
		t.Errorf("got %v", got)
	}
}

func TestLayoutID(t *testing.T) {
	for in, want := range map[string]uint32{"": 0, "0x00000427": 0x427, "0x00010409": 0x10409} {
		if got, ok := LayoutID(in); !ok || got != want {
			t.Errorf("%q gave %x %v", in, got, ok)
		}
	}
	for _, in := range []string{"427", "0x427", "0x0000zz27"} {
		if _, ok := LayoutID(in); ok {
			t.Errorf("%q was accepted", in)
		}
	}
}
