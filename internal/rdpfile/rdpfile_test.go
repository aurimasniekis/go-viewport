package rdpfile

import (
	"encoding/binary"
	"slices"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/aurimasniekis/go-viewport/internal/options"
)

const sample = "full address:s:pc.example.com:3390\r\nusername:s:ACME\\ona\r\npassword 51:b:01020304\r\naudiomode:i:2\r\n" +
	"dynamic resolution:i:0\r\ndesktopwidth:i:1600\r\ndesktopheight:i:5\r\nenablecredsspsupport:i:0\r\nredirectprinters:i:1\r\nredirectsmartcards:i:0\r\n" +
	"server port:i:3389\r\nwinposstr:s:0,1\r\naudiomode:i:1\r\nalternate shell:s:cmd.exe\r\nsomething new:i:1\r\ndisable wallpaper:i:1\r\nnonsense\r\n"

func kinds(f File, key string) string {
	var out []string
	for _, n := range f.Notes {
		if n.Key == key {
			out = append(out, n.Kind)
		}
	}
	return strings.Join(out, ",")
}

func TestParse(t *testing.T) {
	u := []byte{0xff, 0xfe}
	for _, c := range utf16.Encode([]rune(sample)) {
		u = binary.LittleEndian.AppendUint16(u, c)
	}
	for name, raw := range map[string][]byte{"utf-8": []byte(sample), "utf-16": u, "utf-16 without a mark": u[2:]} {
		f, err := Parse(raw)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		o := f.Options
		if f.Host != "pc.example.com" || f.Port != 3390 || f.Username != "ona" || f.Domain != "ACME" || *o.Audio != "remote" || *o.DisplayMode != "fixed" ||
			*o.Width != 1600 || o.Height != nil || *o.RequireNLA || *o.AlternateShell != "cmd.exe" || *o.Wallpaper {
			t.Errorf("%s: got %+v %s", name, f, o.Stored())
		}
		for key, want := range map[string]string{"password 51": "security", "desktopheight": "invalid", "enablecredsspsupport": "security", "redirectprinters": "unsupported",
			"redirectsmartcards": "", "server port": "conflict", "winposstr": "ignored", "audiomode": "conflict,applied", "alternate shell": "security", "something new": "ignored"} {
			if got := kinds(f, key); got != want {
				t.Errorf("%s: %s is %q, want %q", name, key, got, want)
			}
		}
	}
}

func TestParseRefuses(t *testing.T) {
	for name, raw := range map[string]string{"nothing": "", "no address": "username:s:x", "binary": "\x00\x01\x02", "too large": strings.Repeat("a", MaxSize+1)} {
		if _, err := Parse([]byte(raw)); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestWhatIsWrittenCanBeRead(t *testing.T) {
	o := options.Defaults()
	b := Write("fd00::5", 3390, "ona", "ACME", o)
	f, err := Parse(b)
	if err != nil || f.Host != "fd00::5" || f.Port != 3390 || f.Username != "ona" || f.Domain != "ACME" || *f.Options.Audio != "local" || !*f.Options.Wallpaper {
		t.Errorf("%v %+v", err, f)
	}
	if strings.Contains(strings.ToLower(string(b)), "password") || slices.ContainsFunc(f.Notes, func(n Note) bool { return n.Kind == "invalid" || n.Kind == "conflict" }) {
		t.Errorf("%s %+v", b, f.Notes)
	}
	if s := string(Write("a", 1, "x\r\nfull address:s:evil", "", o)); strings.Contains(s, "\nfull address:s:evil") {
		t.Error("a line break got into the file")
	}
}
