package sessions_test

import (
	"bytes"
	"encoding/binary"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-viewport/internal/apptest"
	"github.com/aurimasniekis/go-viewport/internal/config"
)

// TestLive opens real sessions with the real worker: VIEWPORT_TEST_RDP lists
// the servers of test/, such as 127.0.0.1:13389,127.0.0.1:13390 ("make test-rdp").
func TestLive(t *testing.T) {
	list := os.Getenv("VIEWPORT_TEST_RDP")
	if list == "" {
		t.Skip("VIEWPORT_TEST_RDP is not set; run make test-rdp")
	}
	worker, err := filepath.Abs("../../bin/viewport-worker")
	if err != nil {
		t.Fatal(err)
	}
	for addr := range strings.SplitSeq(list, ",") {
		t.Run(addr, func(t *testing.T) {
			t.Parallel()
			ap := netip.MustParseAddrPort(addr)
			nla := ap.Port() != 13389 // xrdp has none
			s := apptest.New(t, func(c *config.Config) { c.RDP.Worker = worker })
			s.Work()
			c := s.Admin()
			c.Put(200, "/api/v1/settings/destinations", object{"allowed_hosts": []string{}, "denied_hosts": []string{}, "allowed_networks": []string{}, "denied_networks": []string{},
				"allowed_ports": []int{int(ap.Port())}, "allow_loopback": true, "quick_connect": true}, nil)
			conn := connection(c, object{"host": ap.Addr().String(), "port": ap.Port(), "options": object{"require_nla": nla,
				// A shadow server has a size of its own; see docs/ironrdp.md.
				"display_mode": "fixed", "width": 1280, "height": 800}})
			id := start(c, conn, "tester", "Test-1234")
			b := attach(t, s, c, id)
			v := b.state("failed")
			if v.Problem.Class != "certificate" {
				t.Fatalf("an unknown certificate gave %+v", v.Problem)
			}
			c.Want(200, "POST", "/api/v1/certificates/"+v.Problem.Certificate.ID+"/trust", object{}, nil)
			c.Want(200, "POST", "/api/v1/sessions/"+id+"/retry", object{}, nil)
			begin := time.Now()
			b.state("connected")
			t.Logf("connected in %v", time.Since(begin))
			covered := 0
			b.until("the desktop", 0x10, func(m []byte) bool {
				w, h := int(binary.LittleEndian.Uint16(m[4:])), int(binary.LittleEndian.Uint16(m[6:]))
				covered += pixels(t, m)
				b.send(append([]byte{0x84}, m[:4]...)...)
				return covered >= w*h*9/10
			})
			t.Logf("a full desktop after %v", time.Since(begin))
			c.Want(204, "DELETE", "/api/v1/sessions/"+id, nil, nil)
			b.state("disconnected")

			// Nothing listens on 127.0.0.2. The certificate that is trusted for the
			// one address counts for the connection, wherever it is in the list.
			for _, hosts := range [][]string{{"127.0.0.2", "127.0.0.1"}, {"127.0.0.1", "127.0.0.2"}} {
				id = start(c, connection(c, object{"host": hosts[0], "fallback_hosts": hosts[1:], "port": ap.Port(), "options": object{"require_nla": nla}}), "tester", "Test-1234")
				if v := attach(t, s, c, id).state("connected"); v.Host != "127.0.0.1" {
					t.Errorf("connected to %s of %v", v.Host, hosts)
				}
				c.Want(204, "DELETE", "/api/v1/sessions/"+id, nil, nil)
			}

			if !nla {
				return // the machine asks for the password itself
			}
			id = start(c, conn, "tester", "wrong")
			b = attach(t, s, c, id)
			if v := b.state("failed"); v.Problem.Class != "authentication" {
				t.Errorf("a wrong password gave %+v", v.Problem)
			}
		})
	}
}

// pixels decodes every rectangle of a frame and returns how many pixels they have.
func pixels(t *testing.T, m []byte) (n int) {
	t.Helper()
	u := binary.LittleEndian
	count, b := int(u.Uint16(m[10:])), m[12:]
	for range count {
		w, h, codec, size := int(u.Uint16(b[4:])), int(u.Uint16(b[6:])), b[8], int(u.Uint32(b[9:]))
		data := b[13 : 13+size]
		b = b[13+size:]
		if codec != 0 {
			img, _, err := image.DecodeConfig(bytes.NewReader(data))
			if err != nil || img.Width != w || img.Height != h {
				t.Fatalf("a rectangle of %dx%d holds %+v, %v", w, h, img, err)
			}
		}
		n += w * h
	}
	return n
}
