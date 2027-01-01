// Package appicon draws the icons of installable apps: white initials, or the
// mark of ViewPort, on a colour. An icon is made from its colour, initials and
// size only, so that its address can be public: it says nothing about which
// connections exist.
package appicon

import (
	"bytes"
	"errors"
	"fmt"
	"hash/fnv"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"math"
	"slices"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"

	"golang.org/x/image/font"
	"golang.org/x/image/font/gofont/gobold"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/font/sfnt"
	"golang.org/x/image/math/fixed"
	"golang.org/x/image/vector"
)

// Colour is a background with enough contrast for white.
type Colour struct {
	Name    string
	R, G, B uint8
}

// Hex is the colour as CSS writes it.
func (c Colour) Hex() string { return fmt.Sprintf("#%02x%02x%02x", c.R, c.G, c.B) }

// A connection's colour is its place in this list: adding or reordering changes
// the icons of connections that exist. None is the colour of the library's app.
//
//nolint:gochecknoglobals // read-only
var colours = []Colour{
	{"red", 0xb9, 0x1c, 0x1c},
	{"orange", 0xc2, 0x41, 0x0c},
	{"amber", 0xb4, 0x53, 0x09},
	{"lime", 0x4d, 0x7c, 0x0f},
	{"green", 0x15, 0x80, 0x3d},
	{"teal", 0x0f, 0x76, 0x6e},
	{"cyan", 0x0e, 0x74, 0x90},
	{"blue", 0x1d, 0x4e, 0xd8},
	{"violet", 0x6d, 0x28, 0xd9},
	{"fuchsia", 0xa2, 0x1c, 0xaf},
	{"pink", 0xbe, 0x18, 0x5d},
	{"slate", 0x33, 0x41, 0x55},
}

// Colours are all there are.
func Colours() []Colour { return slices.Clone(colours) }

// ColourOf is the colour of what has this ID. It stays when the name changes.
func ColourOf(id string) Colour {
	h := fnv.New32a()
	_, _ = h.Write([]byte(id))
	return colours[h.Sum32()%uint32(len(colours))]
}

// Size names one of the icons an app needs.
type Size string

// The sizes: Apple's touch icon, the two of a manifest, and one whose content
// stays inside the part that every mask keeps.
const (
	Touch    Size = "180"
	Small    Size = "192"
	Large    Size = "512"
	Maskable Size = "maskable"
)

// Pixels is the width and height, and 0 for an unknown size.
func (s Size) Pixels() int {
	switch s {
	case Touch:
		return 180
	case Small:
		return 192
	case Large, Maskable:
		return 512
	}
	return 0
}

//nolint:gochecknoglobals // the font is parsed once
var bold = sync.OnceValue(func() *sfnt.Font {
	f, err := opentype.Parse(gobold.TTF)
	if err != nil {
		panic(err) // the font is part of the program
	}
	return f
})

// Initials are the first letters of the first two words of a name. A number at
// the end counts instead of the second word, so that "Web 1" and "Web 2"
// differ. They are empty when the font cannot draw them.
func Initials(name string) string {
	// A mark, such as an accent, is part of its word.
	words := strings.FieldsFunc(name, func(r rune) bool { return !unicode.IsLetter(r) && !digit(r) && !unicode.IsMark(r) })
	words = slices.DeleteFunc(words, func(w string) bool { return strings.IndexFunc(w, unicode.IsMark) == 0 })
	if len(words) == 0 {
		return ""
	}
	head, _ := utf8.DecodeRuneInString(words[0])
	last := words[len(words)-1]
	before := strings.TrimRightFunc(last, digit)
	number := last[len(before):]
	number = number[max(0, len(number)-2):]
	out := string(head)
	switch {
	case number != "" && len(words) == 1 && before == "":
		out = number
	case number != "":
		out += number
	case len(words) > 1:
		second, _ := utf8.DecodeRuneInString(words[1])
		out += string(second)
	}
	out = strings.Map(unicode.ToUpper, out)
	if !valid(out) {
		return ""
	}
	return out
}

func digit(r rune) bool { return r >= '0' && r <= '9' }

// valid says whether the text has the form Initials gives, which keeps the
// number of different icons small, and whether the font has all its letters.
func valid(initials string) bool {
	runes := []rune(initials)
	if !utf8.ValidString(initials) || len(runes) > 3 || len(runes) == 3 && (!digit(runes[1]) || !digit(runes[2])) {
		return false
	}
	var buf sfnt.Buffer
	for _, r := range runes {
		if !digit(r) && (!unicode.IsLetter(r) || unicode.ToUpper(r) != r) {
			return false
		}
		if g, err := bold().GlyphIndex(&buf, r); err != nil || g == 0 {
			return false
		}
	}
	return true
}

// Check says why Draw would refuse, without drawing.
func Check(colour, initials string, size Size) error {
	switch {
	case !slices.ContainsFunc(colours, func(c Colour) bool { return c.Name == colour }):
		return errors.New("appicon: unknown colour")
	case size.Pixels() == 0:
		return errors.New("appicon: unknown size")
	case !valid(initials):
		return errors.New("appicon: these are no initials")
	}
	return nil
}

// Draw returns the icon as an opaque square PNG: a system that shows icons with
// round corners cuts them itself. Without initials it has the mark.
func Draw(colour, initials string, size Size) ([]byte, error) {
	if err := Check(colour, initials, size); err != nil {
		return nil, err
	}
	i := slices.IndexFunc(colours, func(c Colour) bool { return c.Name == colour })
	px := size.Pixels()
	img := image.NewRGBA(image.Rect(0, 0, px, px))
	c := colours[i]
	draw.Draw(img, img.Bounds(), image.NewUniform(color.RGBA{c.R, c.G, c.B, 0xff}), image.Point{}, draw.Src)
	if initials == "" {
		mark(img)
	} else if err := write(img, initials, size); err != nil {
		return nil, err
	}
	var out bytes.Buffer
	// An opaque image is written without an alpha channel.
	err := png.Encode(&out, img)
	return out.Bytes(), err
}

// write puts the text in the middle, as large as fits.
func write(img *image.RGBA, text string, size Size) error {
	px := float64(img.Bounds().Dx())
	face := func(points float64) (font.Face, error) {
		return opentype.NewFace(bold(), &opentype.FaceOptions{Size: points, DPI: 72, Hinting: font.HintingNone})
	}
	probe, err := face(px)
	if err != nil {
		return err
	}
	b, _ := font.BoundString(probe, text)
	w, h := float64(b.Max.X-b.Min.X)/64, float64(b.Max.Y-b.Min.Y)/64
	// The diagonal of the text stays inside a circle of this part of the
	// width. A mask keeps at least the circle of 0.8.
	circle := 0.76
	if size == Maskable {
		circle = 0.7
	}
	f, err := face(px * min(circle*px/math.Hypot(w, h), 0.36*px/h))
	if err != nil {
		return err
	}
	b, _ = font.BoundString(f, text)
	middle := fixed.I(img.Bounds().Dx()) / 2
	d := font.Drawer{Dst: img, Src: image.White, Face: f, Dot: fixed.Point26_6{
		X: middle - (b.Min.X+b.Max.X)/2,
		Y: middle - (b.Min.Y+b.Max.Y)/2,
	}}
	d.DrawString(text)
	return nil
}

// mark draws the hexagon of web/public/favicon.svg, as large as it is there.
func mark(img *image.RGBA) {
	px := img.Bounds().Dx()
	r := vector.NewRasterizer(px, px)
	// A hexagon of radius 7 in a box of 24, with a line of 2. Turning the
	// other way round makes the inner one a hole.
	hexagon := func(radius, turn float64) {
		for i := range 6 {
			a := turn * float64(i) * math.Pi / 3
			x, y := float32((12+radius*math.Sin(a))*float64(px)/24), float32((12-radius*math.Cos(a))*float64(px)/24)
			if i == 0 {
				r.MoveTo(x, y)
			} else {
				r.LineTo(x, y)
			}
		}
		r.ClosePath()
	}
	half := 1 / math.Cos(math.Pi/6)
	hexagon(7+half, 1)
	hexagon(7-half, -1)
	r.Draw(img, img.Bounds(), image.White, image.Point{})
}
