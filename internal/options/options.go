// Package options says how a session looks and behaves, and where each choice
// came from.
//
// An option that is not set is inherited: from the user's preferences, the
// connection, its folders, its profile and last from the defaults. A policy
// may lower what comes out, and nothing overrides a policy.
package options

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-x/apperr"
)

// Options are the choices for a session. A nil field is inherited.
type Options struct {
	DisplayMode *string `json:"display_mode,omitempty" enum:"dynamic,fixed" doc:"dynamic: the remote desktop takes the size of the window. fixed: it keeps width and height."`
	Width       *int    `json:"width,omitempty" minimum:"640" maximum:"7680" doc:"Width of the desktop in pixels, for the fixed mode"`
	Height      *int    `json:"height,omitempty" minimum:"480" maximum:"4320" doc:"Height of the desktop in pixels, for the fixed mode"`
	Scaling     *string `json:"scaling,omitempty" enum:"fit,actual,fit_width,fit_height" doc:"How a desktop that does not match the window is shown"`
	HiDPI       *bool   `json:"hidpi,omitempty" doc:"Use every pixel of a high-density screen, with larger text on the remote machine"`
	PhoneRoom   *string `json:"phone_room,omitempty" enum:"1,1.5,2,3" doc:"How much larger than the screen of a phone a dynamic desktop is; tablets and computers are not affected"`
	MaxPixels   *int    `json:"max_pixels,omitempty" minimum:"307200" maximum:"33177600" doc:"The most pixels a dynamic desktop may have"`

	Quality *string `json:"quality,omitempty" enum:"automatic,low_bandwidth,balanced,high,maximum,mobile,custom" doc:"How much detail is kept when the line is slow"`
	FPS     *int    `json:"fps,omitempty" minimum:"0" maximum:"60" doc:"Frames each second for the custom quality; 0: no limit"`
	Detail  *int    `json:"detail,omitempty" minimum:"10" maximum:"100" doc:"Detail of pictures and video for the custom quality; 100: exact"`

	Wallpaper     *bool `json:"wallpaper,omitempty" doc:"Show the remote desktop's wallpaper"`
	Themes        *bool `json:"themes,omitempty" doc:"Show the remote desktop's themes"`
	Animations    *bool `json:"animations,omitempty" doc:"Show menu and window animations"`
	WindowDrag    *bool `json:"window_drag,omitempty" doc:"Show the contents of a window while it moves"`
	FontSmoothing *bool `json:"font_smoothing,omitempty" doc:"Smooth the edges of text"`
	Composition   *bool `json:"composition,omitempty" doc:"Allow desktop composition"`

	KeyboardLayout *string `json:"keyboard_layout,omitempty" pattern:"^(0x[0-9a-fA-F]{8}|)$" doc:"Windows ID of the keyboard layout, such as 0x00000427 for Lithuanian; empty: the remote machine's"`
	KeyboardMode   *string `json:"keyboard_mode,omitempty" enum:"physical,text" doc:"physical: keys by their position, as shortcuts need. text: the characters the local layout makes."`
	CommandKey     *string `json:"command_key,omitempty" enum:"control,windows" doc:"What the Command key of a Mac is"`

	TouchMode     *string `json:"touch_mode,omitempty" enum:"touchpad,direct" doc:"touchpad: the finger moves the pointer. direct: the finger is the pointer."`
	PointerSpeed  *int    `json:"pointer_speed,omitempty" minimum:"25" maximum:"400" doc:"Speed of the pointer in touchpad mode, in percent"`
	ScrollSpeed   *int    `json:"scroll_speed,omitempty" minimum:"25" maximum:"400" doc:"Speed of scrolling, in percent"`
	NaturalScroll *bool   `json:"natural_scroll,omitempty" doc:"Turn the direction of the wheel around"`
	ViewOnly      *bool   `json:"view_only,omitempty" doc:"Show the desktop without sending keyboard, mouse or touch"`

	Clipboard *string `json:"clipboard,omitempty" enum:"disabled,local_to_remote,remote_to_local,bidirectional" doc:"Directions clipboard text may take"`
	Files     *string `json:"files,omitempty" enum:"disabled,upload_only,download_only,bidirectional" doc:"Directions files may take"`
	Audio     *string `json:"audio,omitempty" enum:"local,remote,off" doc:"local: play sound in the browser. remote: play it on the remote machine."`

	RequireNLA       *bool   `json:"require_nla,omitempty" doc:"Refuse a server without network level authentication"`
	PinnedOnly       *bool   `json:"pinned_only,omitempty" doc:"Accept only certificates trusted for this address, also when an authority signed another"`
	AdminSession     *bool   `json:"admin_session,omitempty" doc:"Ask for the administrative session"`
	AlternateShell   *string `json:"alternate_shell,omitempty" maxLength:"255" doc:"Program to start instead of the desktop, when the server allows it"`
	WorkDir          *string `json:"work_dir,omitempty" maxLength:"255" doc:"Folder that program starts in"`
	LoadBalanceInfo  *string `json:"load_balance_info,omitempty" maxLength:"255" doc:"Routing token for a connection broker"`
	AutoReconnect    *bool   `json:"auto_reconnect,omitempty" doc:"Connect again when the line to the remote machine breaks"`
	ConnectTimeout   *int    `json:"connect_timeout,omitempty" minimum:"5" maximum:"120" doc:"Seconds to wait for the remote machine"`
	ClientName       *string `json:"client_name,omitempty" maxLength:"15" doc:"Name of the client the remote machine sees"`
	ReleaseOnBlur    *bool   `json:"release_on_blur,omitempty" doc:"Release pressed keys when the window loses the focus"`
	ShowStatistics   *bool   `json:"show_statistics,omitempty" doc:"Show the statistics overlay at the start"`
	ToolbarAutoHide  *bool   `json:"toolbar_auto_hide,omitempty" doc:"Hide the toolbar while it is not used"`
	ToolbarPlacement *string `json:"toolbar_placement,omitempty" enum:"top,bottom,left,right" doc:"Edge of the screen the toolbar is at"`
}

func ptr[T any](v T) *T { return &v }

// Defaults are the options of a new installation. Every field is set.
func Defaults() Options {
	return Options{
		DisplayMode: ptr("dynamic"), Width: ptr(1920), Height: ptr(1080), Scaling: ptr("fit"), HiDPI: ptr(true), PhoneRoom: ptr("2"), MaxPixels: ptr(3840 * 2160),
		Quality: ptr("automatic"), FPS: ptr(30), Detail: ptr(80),
		Wallpaper: ptr(true), Themes: ptr(true), Animations: ptr(false), WindowDrag: ptr(true), FontSmoothing: ptr(true), Composition: ptr(true),
		KeyboardLayout: ptr(""), KeyboardMode: ptr("physical"), CommandKey: ptr("control"),
		TouchMode: ptr("touchpad"), PointerSpeed: ptr(100), ScrollSpeed: ptr(100), NaturalScroll: ptr(false), ViewOnly: ptr(false),
		Clipboard: ptr("bidirectional"), Files: ptr("bidirectional"), Audio: ptr("local"),
		RequireNLA: ptr(true), PinnedOnly: ptr(false), AdminSession: ptr(false), AlternateShell: ptr(""), WorkDir: ptr(""), LoadBalanceInfo: ptr(""),
		AutoReconnect: ptr(true), ConnectTimeout: ptr(20), ClientName: ptr("viewport"), ReleaseOnBlur: ptr(true),
		ShowStatistics: ptr(false), ToolbarAutoHide: ptr(true), ToolbarPlacement: ptr("top"),
	}
}

// Personal lists the options a user's own preferences may set. The others
// decide what is reached and how safely, which belongs to the connection.
//
//nolint:gochecknoglobals // read-only table
var Personal = []string{
	"scaling", "hidpi", "phone_room", "quality", "fps", "detail", "keyboard_layout", "keyboard_mode", "command_key", "touch_mode", "pointer_speed", "scroll_speed",
	"natural_scroll", "view_only", "release_on_blur", "show_statistics", "toolbar_auto_hide", "toolbar_placement",
}

// Session lists what may be chosen for one session on top of that.
//
//nolint:gochecknoglobals // read-only table
var Session = append(slices.Clone(Personal), "display_mode", "width", "height", "max_pixels", "clipboard", "files", "audio",
	"wallpaper", "themes", "animations", "window_drag", "font_smoothing", "composition", "auto_reconnect")

// Live lists the options that change in a running session. A change of
// another one takes effect with the next connection.
//
//nolint:gochecknoglobals // read-only table
var Live = append(slices.Clone(Personal), "display_mode", "width", "height", "max_pixels", "auto_reconnect")

// Layer is one place options come from.
type Layer struct {
	// Source is its kind: default, profile, folder, connection, user or session.
	Source  string
	Name    string
	Options Options
}

// Origin says where an effective option came from.
type Origin struct {
	Source string `json:"source" enum:"default,profile,folder,connection,user,session,policy"`
	Name   string `json:"name,omitempty" doc:"Name of the profile or folder"`
	Locked bool   `json:"locked,omitempty" doc:"Turned off for the connection: neither preferences nor a session can turn it on"`
}

// Effective are complete options with the origin of each.
type Effective struct {
	Options Options           `json:"options"`
	Origins map[string]Origin `json:"origins"`
}

// fields calls f with every option: its JSON name and its pointer.
func fields(o *Options, f func(name string, v reflect.Value)) {
	v := reflect.ValueOf(o).Elem()
	for i := range v.NumField() {
		name, _, _ := strings.Cut(v.Type().Field(i).Tag.Get("json"), ",")
		f(name, v.Field(i))
	}
}

// Resolve applies the layers over the defaults, the last one winning.
func Resolve(layers ...Layer) Effective {
	e := Effective{Options: Defaults(), Origins: map[string]Origin{}}
	fields(&e.Options, func(name string, _ reflect.Value) { e.Origins[name] = Origin{Source: "default"} })
	var base *Options // what the connection says, once a person's own layers begin
	for _, l := range layers {
		if l.Source == "user" || l.Source == "session" {
			if base == nil {
				b := e.Options
				base = &b
				e.lock()
			}
			l.Options = l.Options.within(*base)
		}
		out := reflect.ValueOf(&e.Options).Elem()
		in := reflect.ValueOf(&l.Options).Elem()
		for i := range in.NumField() {
			if in.Field(i).IsNil() {
				continue
			}
			name, _, _ := strings.Cut(in.Type().Field(i).Tag.Get("json"), ",")
			out.Field(i).Set(in.Field(i))
			e.Origins[name] = Origin{Source: l.Source, Name: l.Name}
		}
	}
	return e
}

// lock marks what a person cannot change, because the connection, its folder
// or its profile turned it off.
func (e *Effective) lock() {
	o := e.Options
	for name, off := range map[string]bool{"clipboard": *o.Clipboard == "disabled", "files": *o.Files == "disabled", "audio": *o.Audio == "off", "view_only": *o.ViewOnly} {
		if off {
			from := e.Origins[name]
			from.Locked = true
			e.Origins[name] = from
		}
	}
}

// within drops from o what would allow more than b does. Whoever may use a
// connection must not lift the restrictions of those who may change it.
func (o Options) within(b Options) Options {
	mode := func(asked, most *string, only [2]string) *string {
		if asked == nil {
			return nil
		}
		if got := meet(*asked, *most, only); got != *most || got == *asked {
			return &got
		}
		return nil
	}
	o.Clipboard = mode(o.Clipboard, b.Clipboard, [2]string{"local_to_remote", "remote_to_local"})
	o.Files = mode(o.Files, b.Files, [2]string{"upload_only", "download_only"})
	if o.Audio != nil && (*b.Audio == "off" || *b.Audio == "remote" && *o.Audio == "local") {
		o.Audio = nil
	}
	if *b.ViewOnly {
		o.ViewOnly = nil
	}
	return o
}

// Has reports whether o has the value that want sets for an option.
func (o Options) Has(name string, want Options) bool {
	var same bool
	fields(&o, func(n string, v reflect.Value) {
		if n != name || v.IsNil() {
			return
		}
		fields(&want, func(n string, w reflect.Value) {
			same = same || n == name && !w.IsNil() && v.Elem().Interface() == w.Elem().Interface()
		})
	})
	return same
}

// Only returns o with nothing but the named options.
func (o Options) Only(names []string) Options {
	fields(&o, func(name string, v reflect.Value) {
		if !slices.Contains(names, name) {
			v.SetZero()
		}
	})
	return o
}

// Names lists the options that are set.
func (o Options) Names() []string {
	var out []string
	fields(&o, func(name string, v reflect.Value) {
		if !v.IsNil() {
			out = append(out, name)
		}
	})
	return out
}

// Check validates what the schema of the API would, for the callers that do
// not come through it, such as an import.
func (o Options) Check(v *apperr.Validation, prefix string) {
	oneOf := func(p *string, name string, allowed ...string) {
		v.Check(p == nil || slices.Contains(allowed, *p), prefix+name, "must be one of %s", strings.Join(allowed, ", "))
	}
	between := func(p *int, name string, low, high int) {
		v.Check(p == nil || *p >= low && *p <= high, prefix+name, "must be %d to %d", low, high)
	}
	text := func(p *string, name string, most int) {
		v.Check(p == nil || len(*p) <= most && !strings.ContainsAny(*p, "\x00\r\n"), prefix+name, "must be one line of at most %d characters", most)
	}
	oneOf(o.DisplayMode, "display_mode", "dynamic", "fixed")
	between(o.Width, "width", 640, 7680)
	between(o.Height, "height", 480, 4320)
	oneOf(o.Scaling, "scaling", "fit", "actual", "fit_width", "fit_height")
	oneOf(o.PhoneRoom, "phone_room", "1", "1.5", "2", "3")
	between(o.MaxPixels, "max_pixels", 640*480, 7680*4320)
	oneOf(o.Quality, "quality", "automatic", "low_bandwidth", "balanced", "high", "maximum", "mobile", "custom")
	between(o.FPS, "fps", 0, 60)
	between(o.Detail, "detail", 10, 100)
	if o.KeyboardLayout != nil {
		_, ok := LayoutID(*o.KeyboardLayout)
		v.Check(ok, prefix+"keyboard_layout", "must be an ID such as 0x00000427")
	}
	oneOf(o.KeyboardMode, "keyboard_mode", "physical", "text")
	oneOf(o.CommandKey, "command_key", "control", "windows")
	oneOf(o.TouchMode, "touch_mode", "touchpad", "direct")
	between(o.PointerSpeed, "pointer_speed", 25, 400)
	between(o.ScrollSpeed, "scroll_speed", 25, 400)
	oneOf(o.Clipboard, "clipboard", "disabled", "local_to_remote", "remote_to_local", "bidirectional")
	oneOf(o.Files, "files", "disabled", "upload_only", "download_only", "bidirectional")
	oneOf(o.Audio, "audio", "local", "remote", "off")
	text(o.AlternateShell, "alternate_shell", 255)
	text(o.WorkDir, "work_dir", 255)
	text(o.LoadBalanceInfo, "load_balance_info", 255)
	between(o.ConnectTimeout, "connect_timeout", 5, 120)
	text(o.ClientName, "client_name", 15)
	oneOf(o.ToolbarPlacement, "toolbar_placement", "top", "bottom", "left", "right")
}

// LayoutID reads a keyboard layout such as 0x00000427. "" is 0: the server's.
func LayoutID(s string) (uint32, bool) {
	if s == "" {
		return 0, true
	}
	var id uint32
	hex, ok := strings.CutPrefix(strings.ToLower(s), "0x")
	if !ok || len(hex) != 8 {
		return 0, false
	}
	for _, c := range hex {
		d := strings.IndexRune("0123456789abcdef", c)
		if d < 0 {
			return 0, false
		}
		id = id<<4 | uint32(d) //nolint:gosec // 0 to 15
	}
	return id, true
}

// Stored encodes options for the database.
func (o Options) Stored() string {
	b, err := json.Marshal(o)
	if err != nil {
		panic(err) // pointers to plain values only
	}
	return string(b)
}

// Policy is what an administrator allows at most.
type Policy struct {
	Clipboard  string `json:"clipboard" enum:"disabled,local_to_remote,remote_to_local,bidirectional" doc:"Directions clipboard text may take at most"`
	Files      string `json:"files" enum:"disabled,upload_only,download_only,bidirectional" doc:"Directions files may take at most"`
	Audio      bool   `json:"audio" doc:"Allow the sound of the remote machine in the browser"`
	RequireNLA bool   `json:"require_nla" doc:"Refuse every server without network level authentication"`
	PinnedOnly bool   `json:"pinned_only" doc:"Accept only certificates trusted for their address, everywhere"`
	MaxPixels  int    `json:"max_pixels" minimum:"307200" maximum:"33177600" doc:"The most pixels any desktop may have"`
	MaxFPS     int    `json:"max_fps" minimum:"0" maximum:"60" doc:"Frames each second at most; 0: no limit"`
}

// directions maps a mode to whether it lets out and in.
//
//nolint:gochecknoglobals // read-only table
var directions = map[string][2]bool{
	"disabled": {}, "bidirectional": {true, true},
	"local_to_remote": {true, false}, "remote_to_local": {false, true},
	"upload_only": {true, false}, "download_only": {false, true},
}

// Directions says whether a clipboard or file mode allows sending to and
// receiving from the remote machine.
func Directions(mode string) (send, receive bool) {
	d := directions[mode]
	return d[0], d[1]
}

func meet(a, b string, only [2]string) string {
	s1, r1 := Directions(a)
	s2, r2 := Directions(b)
	switch send, receive := s1 && s2, r1 && r2; {
	case send && receive:
		return "bidirectional"
	case send:
		return only[0]
	case receive:
		return only[1]
	}
	return "disabled"
}

// Limit is what the caller may do in a session, from their permissions.
type Limit struct {
	ClipboardSend, ClipboardReceive, Upload, Download, Audio, Control bool
}

// Restrict lowers the options to what the policy and the permissions allow.
func (e *Effective) Restrict(p Policy, l Limit) {
	mode := func(send, receive bool, only [2]string) string {
		switch {
		case send && receive:
			return "bidirectional"
		case send:
			return only[0]
		case receive:
			return only[1]
		}
		return "disabled"
	}
	set := func(name string, changed bool) {
		if changed {
			e.Origins[name] = Origin{Source: "policy"}
		}
	}
	o := &e.Options
	clip, files := [2]string{"local_to_remote", "remote_to_local"}, [2]string{"upload_only", "download_only"}
	c := meet(meet(*o.Clipboard, p.Clipboard, clip), mode(l.ClipboardSend, l.ClipboardReceive, clip), clip)
	set("clipboard", c != *o.Clipboard)
	f := meet(meet(*o.Files, p.Files, files), mode(l.Upload, l.Download, files), files)
	set("files", f != *o.Files)
	o.Clipboard, o.Files = &c, &f
	if *o.Audio == "local" && (!p.Audio || !l.Audio) {
		o.Audio = ptr("off")
		set("audio", true)
	}
	if p.RequireNLA && !*o.RequireNLA {
		o.RequireNLA = ptr(true)
		set("require_nla", true)
	}
	if p.PinnedOnly && !*o.PinnedOnly {
		o.PinnedOnly = ptr(true)
		set("pinned_only", true)
	}
	if *o.MaxPixels > p.MaxPixels {
		o.MaxPixels = ptr(p.MaxPixels)
		set("max_pixels", true)
	}
	if p.MaxFPS > 0 && (*o.FPS == 0 || *o.FPS > p.MaxFPS) {
		o.FPS = ptr(p.MaxFPS)
		set("fps", true)
	}
	if !l.Control && !*o.ViewOnly {
		o.ViewOnly = ptr(true)
		set("view_only", true)
	}
}

// Encoding is how the desktop is sent for a quality.
type Encoding struct {
	JPEG       int  `json:"jpeg"`
	FullChroma bool `json:"full_chroma"`
	Refine     bool `json:"refine"`
	FPS        int  `json:"fps"`
	Adaptive   bool `json:"adaptive"`
	// Video lets H.264 of the machine through as it is. The machine decides how
	// many pictures that are, so it needs a preset that does not lower them.
	Video bool `json:"video"`
}

// EncodingOf translates a quality preset, below the limit of the policy.
func EncodingOf(o Options, maxFPS int) Encoding {
	var e Encoding
	switch *o.Quality {
	case "low_bandwidth":
		e = Encoding{JPEG: 45, FPS: 15, Adaptive: true}
	case "mobile":
		e = Encoding{JPEG: 60, Refine: true, FPS: 20, Adaptive: true}
	case "balanced":
		e = Encoding{JPEG: 75, Refine: true, FPS: 30, Adaptive: true}
	case "high":
		e = Encoding{JPEG: 90, FullChroma: true, Refine: true, FPS: 60}
	case "maximum":
		e = Encoding{JPEG: 100, FullChroma: true, FPS: 60}
	case "custom":
		e = Encoding{JPEG: *o.Detail, FullChroma: *o.Detail >= 90, Refine: true, FPS: *o.FPS}
	default:
		e = Encoding{JPEG: 85, Refine: true, FPS: 60, Adaptive: true}
	}
	if maxFPS > 0 && (e.FPS == 0 || e.FPS > maxFPS) {
		e.FPS = maxFPS
	}
	e.Video = e.FPS == 0 || e.FPS >= 60
	return e
}

// Merge returns o with everything that is set in top.
func (o Options) Merge(top Options) Options {
	to, from := reflect.ValueOf(&o).Elem(), reflect.ValueOf(&top).Elem()
	for i := range from.NumField() {
		if !from.Field(i).IsNil() {
			to.Field(i).Set(from.Field(i))
		}
	}
	return o
}
