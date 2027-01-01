package sessions_test

import (
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/aurimasniekis/go-viewport/internal/sessions"
)

// quiet attaches a browser that reads nothing after the session is connected.
// It takes little ahead, so that a picture fills the line. raw is what is
// below the WebSocket.
func quiet(t *testing.T) (view func() sessions.View, conn *websocket.Conn, raw net.Conn) {
	t.Helper()
	s := server(t)
	c := s.Admin()
	id := start(c, connection(c, nil), "ona", "right")
	client := *c.HTTP()
	client.Transport = &http.Transport{DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		nc, err := (&net.Dialer{}).DialContext(ctx, network, addr)
		if err != nil {
			return nil, err
		}
		raw = nc
		return nc, nc.(*net.TCPConn).SetReadBuffer(256 << 10)
	}}
	conn, _, err := websocket.Dial(t.Context(), strings.Replace(s.URL, "http", "ws", 1)+"/api/v1/sessions/"+id+"/ws", &websocket.DialOptions{
		HTTPClient: &client, Subprotocols: []string{sessions.Subprotocol, "ticket." + ticketFor(c, id)}, HTTPHeader: http.Header{"Origin": {s.URL}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	conn.SetReadLimit(-1)
	for {
		_, m, err := conn.Read(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if m[0] == 0x50 && strings.Contains(string(m), `"state":"connected"`) {
			break
		}
	}
	return func() (v sessions.View) {
		c.Want(200, "GET", "/api/v1/sessions/"+id, nil, &v)
		return v
	}, conn, raw
}

// picture asks for a picture that does not fit on the line and returns once it
// began to arrive: the server is then in the middle of it.
func picture(t *testing.T, conn *websocket.Conn) (rest io.Reader) {
	t.Helper()
	write(t, conn, "\x90big picture")
	for {
		_, r, err := conn.Reader(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		var kind [1]byte
		if _, err := io.ReadFull(r, kind[:]); err != nil {
			t.Fatal(err)
		}
		if kind[0] == 0x12 {
			return r
		}
		if _, err := io.Copy(io.Discard, r); err != nil {
			t.Fatal(err)
		}
	}
}

func write(t *testing.T, conn *websocket.Conn, msg string) {
	t.Helper()
	if err := conn.Write(t.Context(), websocket.MessageBinary, []byte(msg)); err != nil {
		t.Fatal(err)
	}
}

const notUnderstood = "\x81\x01"

// The browser learns why the connection ends, also when the server is in the
// middle of a picture at that moment.
func TestTheCloseCodeArrivesAfterAPictureOnItsWay(t *testing.T) {
	t.Parallel()
	_, conn, _ := quiet(t)
	r := picture(t, conn)
	write(t, conn, notUnderstood)
	time.Sleep(500 * time.Millisecond) // the server must not give up meanwhile
	_, err := io.Copy(io.Discard, r)
	for err == nil {
		_, _, err = conn.Read(t.Context())
	}
	if got := websocket.CloseStatus(err); got != websocket.StatusPolicyViolation {
		t.Errorf("closed with %d (%v), want 1008", got, err)
	}
}

// A browser that does not do its part of the end is let go.
func TestABrowserCannotHoldAConnectionThatEnds(t *testing.T) {
	t.Parallel()
	for name, end := range map[string]func(*testing.T, *websocket.Conn, net.Conn){
		"does not answer": func(t *testing.T, conn *websocket.Conn, _ net.Conn) {
			t.Helper()
			write(t, conn, notUnderstood)
		},
		"does not read a picture": func(t *testing.T, conn *websocket.Conn, _ net.Conn) {
			t.Helper()
			picture(t, conn)
			write(t, conn, notUnderstood)
		},
		"stops in the middle of a message": func(t *testing.T, _ *websocket.Conn, raw net.Conn) {
			t.Helper()
			// One frame that is not understood, then 1 byte of a frame of 100.
			if _, err := raw.Write([]byte("\x82\x82\x00\x00\x00\x00" + notUnderstood + "\x82\xe4\x00\x00\x00\x00\x90")); err != nil {
				t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			view, conn, raw := quiet(t)
			end(t, conn, raw)
			// The session has no browser once everything that served it returned.
			for begin := time.Now(); view().Attached; time.Sleep(50 * time.Millisecond) {
				if time.Since(begin) > 13*time.Second { // the limit is 10 s
					t.Fatal("the browser still holds the session")
				}
			}
		})
	}
}
