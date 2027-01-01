package sessions_test

import (
	"encoding/binary"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-viewport/internal/sessions"
)

// resize is what a browser sends when its window or the text scale changes.
func (b *browser) resize(w, h uint16, scale uint32) {
	b.t.Helper()
	m := binary.LittleEndian.AppendUint16([]byte{0x83}, w)
	m = binary.LittleEndian.AppendUint16(m, h)
	b.send(binary.LittleEndian.AppendUint32(m, scale)...)
}

// nothingResized sends a message after what was sent before, and fails when the
// machine is told a size ahead of it.
func (b *browser) nothingResized() {
	b.t.Helper()
	b.send(0x82, 4, 1, 0, 30)
	b.until("no resize before the next message", 0x20, func(m []byte) bool {
		if strings.HasPrefix(string(m), "83 ") {
			b.t.Errorf("the worker was told %s", m)
		}
		return string(m) == "82 0401001e"
	})
}

// A phone has the same pixels with more room, so only the text scale changes.
func TestAChangeOfTheTextScaleAloneReachesTheMachine(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	var v sessions.View
	c.Want(201, "POST", "/api/v1/sessions", object{"connection_id": connection(c, nil), "username": "ona", "password": "right",
		"width": 1170, "height": 2532, "scale": 150}, &v)
	b := attach(t, s, c, v.ID)
	b.state("connected")
	// The size it started with is not news.
	b.resize(1170, 2532, 150)
	b.nothingResized()
	b.resize(1170, 2532, 100)
	b.text("83 9204e40964000000")
	// The same again is not passed on: the next answer is that of what follows.
	b.resize(1170, 2532, 100)
	b.nothingResized()
}

func TestADesktopAboveTheLimitHasSmallerText(t *testing.T) {
	t.Parallel()
	worker := fakePath(t)
	s := serverWith(t, worker)
	c := s.Admin()
	conn := connection(c, object{"options": object{"max_pixels": 1280 * 720}})
	var v sessions.View
	c.Want(201, "POST", "/api/v1/sessions", object{"connection_id": conn, "username": "ona", "password": "right",
		"width": 1170, "height": 2532, "scale": 150}, &v)
	b := attach(t, s, c, v.ID)
	b.state("connected")
	l := launches(t, worker)
	if len(l) != 1 || l[0].Width != 640 || l[0].Height != 1399 || l[0].Scale != 100 {
		t.Fatalf("started with %+v", l)
	}
	// Without the limit, the text the browser asked for at the start is back.
	c.Want(200, "PATCH", "/api/v1/sessions/"+v.ID+"/options", object{"max_pixels": 3840 * 2160}, nil)
	b.text("83 9204e40996000000")
	c.Want(200, "PATCH", "/api/v1/sessions/"+v.ID+"/options", object{"max_pixels": 1280 * 720}, nil)
	b.text("83 8002770564000000")
	// 2560 x 1440 becomes 1274 x 713, and 300 % becomes 149 %.
	b.resize(2560, 1440, 300)
	b.text("83 fa04c90295000000")
}

// The panel cannot tell that a desktop of a fixed size has another text scale.
func TestRoomOnAMachineThatCannotResizeComesWithTheNextConnection(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	id := start(c, connection(c, nil), "ona", "right")
	b := attach(t, s, c, id)
	b.state("connected")
	var out struct{ Changes []sessions.Change }
	patch := func(room, want string) {
		t.Helper()
		c.Want(200, "PATCH", "/api/v1/sessions/"+id+"/options", object{"phone_room": room}, &out)
		if len(out.Changes) != 1 || out.Changes[0].Result != want {
			t.Errorf("room %s: got %+v, want %s", room, out.Changes, want)
		}
	}
	patch("3", "applied")
	b.say(0x90, "no resize")
	b.until("the session that cannot resize", 0x50, func(m []byte) bool { return strings.Contains(string(m), `"resizable":false`) })
	patch("1", "reconnect")
}

// The browser sends its size for the new density itself. One from the server as
// well would have the old size, and the desktop would change twice.
func TestTurningHighDensityOffResizesOnce(t *testing.T) {
	t.Parallel()
	s := server(t)
	c := s.Admin()
	var v sessions.View
	c.Want(201, "POST", "/api/v1/sessions", object{"connection_id": connection(c, nil), "username": "ona", "password": "right",
		"width": 2880, "height": 1800, "scale": 200}, &v)
	b := attach(t, s, c, v.ID)
	b.state("connected")
	c.Want(200, "PATCH", "/api/v1/sessions/"+v.ID+"/options", object{"hidpi": false}, nil)
	b.nothingResized()
	b.resize(1440, 900, 100)
	b.text("83 a005840364000000")
}
