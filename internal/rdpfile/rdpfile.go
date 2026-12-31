// Package rdpfile reads and writes the .rdp files of Microsoft's client.
//
// It never takes over a password: those in .rdp files are encrypted for one
// Windows account, and a plain one does not belong into a file.
package rdpfile

import (
	"bytes"
	"cmp"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/aurimasniekis/go-viewport/internal/options"
)

// MaxSize is the largest file that is read.
const MaxSize = 256 << 10

// Note says what became of one line.
type Note struct {
	Key     string `json:"key"`
	Kind    string `json:"kind" enum:"applied,unsupported,ignored,security,conflict,invalid" doc:"applied: taken over. unsupported: ViewPort cannot do this. ignored: it does not matter here. security: it concerns safety, look at it. conflict: another line says something else. invalid: the value makes no sense."`
	Message string `json:"message"`
}

// File is what a .rdp file says, as far as ViewPort knows it.
type File struct {
	Host, Username, Domain string
	Port                   int
	Options                options.Options
	Notes                  []Note
}

type entry struct{ kind, value string }

func ptr[T any](v T) *T { return &v }

func decode(b []byte) (string, error) {
	var order binary.ByteOrder
	switch {
	case bytes.HasPrefix(b, []byte{0xff, 0xfe}):
		order, b = binary.LittleEndian, b[2:]
	case bytes.HasPrefix(b, []byte{0xfe, 0xff}):
		order, b = binary.BigEndian, b[2:]
	case len(b) > 3 && b[1] == 0 && b[3] == 0:
		order = binary.LittleEndian // written without a mark
	default:
		b = bytes.TrimPrefix(b, []byte{0xef, 0xbb, 0xbf})
		if !utf8.Valid(b) || bytes.IndexByte(b, 0) >= 0 {
			return "", errors.New("this is not a text file")
		}
		return string(b), nil
	}
	if len(b)%2 != 0 {
		return "", errors.New("the text of the file is cut off")
	}
	u := make([]uint16, len(b)/2)
	for i := range u {
		u[i] = order.Uint16(b[2*i:])
	}
	return string(utf16.Decode(u)), nil
}

// ignored are settings of the Windows client's own window and helpers.
//
//nolint:gochecknoglobals // read-only table
var ignored = []string{
	"winposstr", "displayconnectionbar", "pinconnectionbar", "bitmapcachepersistenable", "bitmapcachesize", "compression", "disable full window drag placeholder",
	"screen mode id", "networkautodetect", "bandwidthautodetect", "enableworkspacereconnect", "videoplaybackmode", "autoreconnect max retries", "session bpp",
	"workspace id", "remoteapplicationmode", "allow desktop composition placeholder", "connection type",
}

// unsupported are abilities ViewPort does not have, and why it matters.
//
//nolint:gochecknoglobals // read-only table
var unsupported = map[string]string{
	"redirectprinters": "Printers are not passed on.", "redirectsmartcards": "Smart cards are not passed on.", "redirectcomports": "Serial ports are not passed on.",
	"redirectposdevices": "Point-of-service devices are not passed on.", "drivestoredirect": "Drives are not passed on. Files go over the clipboard.",
	"devicestoredirect": "Devices are not passed on.", "usbdevicestoredirect": "USB devices are not passed on.", "camerastoredirect": "Cameras are not passed on.",
	"redirectwebauthn": "Security keys are not passed on.", "redirectlocation": "The location is not passed on.", "use multimon": "One screen is shown.",
	"selectedmonitors": "One screen is shown.", "span monitors": "One screen is shown.", "singlemoninwindowedmode": "One screen is shown.",
	"audiocapturemode": "The microphone is not passed on.", "gatewayhostname": "Remote desktop gateways are not supported. The ViewPort server connects by itself.",
	"remoteapplicationprogram": "Single applications are not supported.", "remoteapplicationname": "Single applications are not supported.",
	"kdcproxyname": "KDC proxies are not supported.", "pcb": "Preconnection data is not supported.", "enablerdsaadauth": "Signing in with Entra ID is not supported.",
	"targetisaadjoined": "Signing in with Entra ID is not supported.",
}

// Parse reads a .rdp file.
func Parse(raw []byte) (File, error) {
	f := File{Port: 3389, Notes: []Note{}}
	if len(raw) > MaxSize {
		return f, errors.New("the file is too large for a .rdp file")
	}
	text, err := decode(raw)
	if err != nil {
		return f, err
	}
	values, order := map[string]entry{}, []string{}
	note := func(key, kind, format string, args ...any) {
		f.Notes = append(f.Notes, Note{Key: key, Kind: kind, Message: fmt.Sprintf(format, args...)})
	}
	for line := range strings.Lines(text) {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, ":", 3)
		if len(parts) != 3 || len(parts[1]) != 1 {
			continue
		}
		key := strings.ToLower(strings.TrimSpace(parts[0]))
		e := entry{strings.ToLower(parts[1]), strings.TrimSpace(parts[2])}
		if old, twice := values[key]; twice {
			if old != e {
				note(key, "conflict", "The file has it twice; the last one counts.")
			}
		} else {
			order = append(order, key)
		}
		values[key] = e
	}
	address := cmp.Or(values["full address"].value, values["alternate full address"].value)
	if address == "" {
		return f, errors.New("the file names no machine (full address)")
	}
	number := func(key string) (int, bool) {
		n, err := strconv.Atoi(values[key].value)
		if err != nil {
			note(key, "invalid", "%q is not a number.", clip(values[key].value))
		}
		return n, err == nil
	}
	flag := func(key string, to **bool, inverse bool) {
		if n, ok := number(key); ok {
			*to = ptr((n != 0) != inverse)
			note(key, "applied", "")
		}
	}
	o := &f.Options
	for _, key := range order {
		v := values[key].value
		switch key {
		case "full address":
			f.Host = address
			if h, p, err := net.SplitHostPort(address); err == nil {
				if n, err := strconv.Atoi(p); err == nil && n > 0 && n < 65536 {
					f.Host, f.Port = h, n
					if other, ok := values["server port"]; ok && other.value != p {
						note("server port", "conflict", "The address says port %d, which counts.", n)
					}
				}
			} else if n, err := strconv.Atoi(values["server port"].value); err == nil && n > 0 && n < 65536 {
				f.Port = n
			}
			note(key, "applied", "")
		case "alternate full address":
			if other := values["full address"].value; other != "" && other != v {
				note(key, "conflict", "It names another machine (%s), which is not used.", clip(v))
			} else if f.Host == "" {
				f.Host = v
				note(key, "applied", "")
			}
		case "server port": // read with the address
		case "username":
			if d, u, ok := strings.Cut(v, `\`); ok {
				f.Username, f.Domain = u, d
			} else {
				f.Username = v
			}
			note(key, "applied", "")
		case "domain":
			f.Domain = cmp.Or(f.Domain, v)
			note(key, "applied", "")
		case "password 51", "password":
			note(key, "security", "Passwords are not taken over. Save a credential for this connection instead.")
		case "authentication level":
			note(key, "security", "ViewPort always checks the certificate, whatever the file says.")
		case "enablecredsspsupport":
			if n, ok := number(key); ok {
				o.RequireNLA = ptr(n != 0)
				if n == 0 {
					note(key, "security", "The file turns network level authentication off. The password then goes to the machine before it is checked.")
				} else {
					note(key, "applied", "")
				}
			}
		case "prompt for credentials", "promptcredentialonce", "prompt for credentials on client", "disablecredentialsdelegation", "negotiate security layer", "signature", "signscope":
			note(key, "ignored", "ViewPort decides this by itself.")
		case "desktopwidth", "desktopheight":
			if n, ok := number(key); ok {
				low, high, to := 640, 7680, &o.Width
				if key == "desktopheight" {
					low, high, to = 480, 4320, &o.Height
				}
				if n < low || n > high {
					note(key, "invalid", "%d is outside %d to %d.", n, low, high)
				} else {
					*to = ptr(n)
					note(key, "applied", "")
				}
			}
		case "dynamic resolution":
			if n, ok := number(key); ok {
				o.DisplayMode = ptr("fixed")
				if n != 0 {
					o.DisplayMode = ptr("dynamic")
				}
				note(key, "applied", "")
			}
		case "smart sizing":
			if n, ok := number(key); ok {
				o.Scaling = ptr("actual")
				if n != 0 {
					o.Scaling = ptr("fit")
				}
				note(key, "applied", "")
			}
		case "audiomode":
			if n, ok := number(key); ok && n >= 0 && n <= 2 {
				o.Audio = ptr([]string{"local", "remote", "off"}[n])
				note(key, "applied", "")
			} else if ok {
				note(key, "invalid", "%d is not a sound mode.", n)
			}
		case "redirectclipboard":
			if n, ok := number(key); ok {
				o.Clipboard = ptr("disabled")
				if n != 0 {
					o.Clipboard = ptr("bidirectional")
				}
				note(key, "applied", "")
			}
		case "administrative session", "connect to console":
			flag(key, &o.AdminSession, false)
		case "alternate shell", "shell working directory", "loadbalanceinfo":
			to := map[string]**string{"alternate shell": &o.AlternateShell, "shell working directory": &o.WorkDir, "loadbalanceinfo": &o.LoadBalanceInfo}[key]
			switch {
			case v == "":
			case len(v) > 255:
				note(key, "invalid", "It is longer than 255 characters.")
			case key == "alternate shell":
				*to = ptr(v)
				note(key, "security", "A program starts on the machine in place of the desktop: %s", clip(v))
			default:
				*to = ptr(v)
				note(key, "applied", "")
			}
		case "disable wallpaper":
			flag(key, &o.Wallpaper, true)
		case "disable themes":
			flag(key, &o.Themes, true)
		case "disable menu anims":
			flag(key, &o.Animations, true)
		case "disable full window drag":
			flag(key, &o.WindowDrag, true)
		case "allow font smoothing":
			flag(key, &o.FontSmoothing, false)
		case "allow desktop composition":
			flag(key, &o.Composition, false)
		case "autoreconnection enabled":
			flag(key, &o.AutoReconnect, false)
		case "keyboardhook":
			note(key, "ignored", "The browser decides which shortcuts a page receives. In full screen it can be more.")
		case "gatewayusagemethod", "gatewaycredentialssource", "gatewayprofileusagemethod", "gatewaybrokeringtype":
			note(key, "ignored", "Remote desktop gateways are not used.")
		default:
			if why, ok := unsupported[key]; ok {
				if v != "" && v != "0" {
					note(key, "unsupported", "%s", why)
				}
			} else if slices.Contains(ignored, key) {
				note(key, "ignored", "It is about the window of the Windows client.")
			} else {
				note(key, "ignored", "ViewPort does not know this setting.")
			}
		}
	}
	f.Host = strings.Trim(f.Host, "[]")
	return f, nil
}

func clip(s string) string {
	if r := []rune(s); len(r) > 100 {
		return string(r[:100]) + "…"
	}
	return s
}

// Write makes a .rdp file. It holds no password.
func Write(host string, port int, username, domain string, o options.Options) []byte {
	var b strings.Builder
	line := func(key, kind, value string) {
		value = strings.NewReplacer("\r", "", "\n", "").Replace(value)
		b.WriteString(key + ":" + kind + ":" + value + "\r\n")
	}
	num := func(key string, on bool) {
		line(key, "i", map[bool]string{true: "1", false: "0"}[on])
	}
	line("full address", "s", net.JoinHostPort(host, strconv.Itoa(port)))
	if username != "" {
		if domain != "" {
			username = domain + `\` + username
		}
		line("username", "s", username)
	}
	line("prompt for credentials", "i", "1")
	line("authentication level", "i", "2")
	num("enablecredsspsupport", true)
	num("dynamic resolution", *o.DisplayMode == "dynamic")
	line("desktopwidth", "i", strconv.Itoa(*o.Width))
	line("desktopheight", "i", strconv.Itoa(*o.Height))
	num("smart sizing", *o.Scaling != "actual")
	line("audiomode", "i", strconv.Itoa(slices.Index([]string{"local", "remote", "off"}, *o.Audio)))
	num("redirectclipboard", *o.Clipboard != "disabled")
	num("administrative session", *o.AdminSession)
	for key, v := range map[string]string{"alternate shell": *o.AlternateShell, "shell working directory": *o.WorkDir, "loadbalanceinfo": *o.LoadBalanceInfo} {
		if v != "" {
			line(key, "s", v)
		}
	}
	num("disable wallpaper", !*o.Wallpaper)
	num("disable themes", !*o.Themes)
	num("disable menu anims", !*o.Animations)
	num("disable full window drag", !*o.WindowDrag)
	num("allow font smoothing", *o.FontSmoothing)
	num("allow desktop composition", *o.Composition)
	num("autoreconnection enabled", *o.AutoReconnect)
	return []byte(b.String())
}
