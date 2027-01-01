package appicon

import (
	"bytes"
	"image"
	"image/png"
	"math"
	"testing"
)

func TestInitials(t *testing.T) {
	for name, want := range map[string]string{
		"Web Server":       "WS",
		"web":              "W",
		"Web 1":            "W1",
		"Web 2":            "W2",
		"web-12":           "W12",
		"db01":             "D01",
		"Web 101":          "W01",
		"Build server (3)": "B3",
		"7":                "7",
		"2026":             "26",
		"1 Mail":           "1M",
		"192.168.1.5":      "15",
		`"Anna's" PC`:      "AS",
		"🚀 Rocket":         "R",
		"Éclair":           "É",
		// An accent typed as a mark of its own is left out.
		"E\xcc\x81clair":   "E",
		"Сервер Два":       "СД",
		"🚀":                "",
		"服务器":              "", // not in the font
		"  -- ":            "",
		"\xcc\x81":         "",
		"\xff\xfe broken":  "B",
		"Ünïcode Ñame too": "ÜÑ",
	} {
		got := Initials(name)
		if got != want {
			t.Errorf("Initials(%q) = %q, want %q", name, got, want)
		}
	}
}

// Whatever a name is, its initials can be drawn.
func FuzzInitials(f *testing.F) {
	for _, name := range []string{"straße ß", "ǅ ǈ", "ſ ﬁ", "İ ı", "a1 b2"} {
		f.Add(name)
	}
	f.Fuzz(func(t *testing.T, name string) {
		if got := Initials(name); !valid(got) {
			t.Errorf("Initials(%q) = %q, which cannot be drawn", name, got)
		}
	})
}

func decode(t *testing.T, b []byte) image.Image {
	t.Helper()
	// Byte 25 is the colour type: 2 is RGB without alpha.
	if len(b) < 26 || b[25] != 2 {
		t.Fatalf("not an opaque PNG")
	}
	img, err := png.Decode(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	return img
}

// Every size is a square of the right width, whose content stays inside what a
// mask keeps.
func TestDraw(t *testing.T) {
	for size, px := range map[Size]int{Touch: 180, Small: 192, Large: 512, Maskable: 512} {
		for _, text := range []string{"", "I", "WW", "W88", "ÅQ"} {
			b, err := Draw("blue", text, size)
			if err != nil {
				t.Fatal(err)
			}
			img := decode(t, b)
			if img.Bounds().Dx() != px || img.Bounds().Dy() != px {
				t.Fatalf("%s %q: %v", size, text, img.Bounds())
			}
			back := img.At(0, 0)
			drawn, far := 0, 0.0
			for y := range px {
				for x := range px {
					if img.At(x, y) != back {
						drawn++
						far = max(far, math.Hypot(float64(x)+0.5-float64(px)/2, float64(y)+0.5-float64(px)/2))
					}
				}
			}
			if drawn == 0 {
				t.Errorf("%s %q: nothing is drawn", size, text)
			}
			if far > 0.4*float64(px) {
				t.Errorf("%s %q: content reaches %.2f of the width from the middle", size, text, far/float64(px))
			}
		}
	}
}

func TestDrawRefuses(t *testing.T) {
	for _, c := range []struct {
		colour, initials string
		size             Size
	}{
		{"black", "W", Small}, {"", "W", Small}, {"red", "W", "1024"}, {"red", "W", ""},
		{"red", "ABC", Small}, {"red", "W123", Small}, {"red", "w", Small}, {"red", "W ", Small}, {"red", "<", Small}, {"red", "服", Small}, {"red", "\xff", Small},
	} {
		if _, err := Draw(c.colour, c.initials, c.size); err == nil {
			t.Errorf("Draw(%q, %q, %q) was not refused", c.colour, c.initials, c.size)
		}
	}
}

// White has to be readable on every colour.
func TestContrast(t *testing.T) {
	light := func(v uint8) float64 {
		s := float64(v) / 255
		if s <= 0.04045 {
			return s / 12.92
		}
		return math.Pow((s+0.055)/1.055, 2.4)
	}
	for _, c := range Colours() {
		if r := 1.05 / (0.2126*light(c.R) + 0.7152*light(c.G) + 0.0722*light(c.B) + 0.05); r < 4.5 {
			t.Errorf("%s: contrast %.2f", c.Name, r)
		}
	}
}
