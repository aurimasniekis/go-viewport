package sessions_test

import (
	"bufio"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// TestMain makes this program a worker when it is started under that name, so
// the rules around sessions are tested without a remote machine. What really
// speaks RDP is tested in live_test.go.
func TestMain(m *testing.M) {
	if filepath.Base(os.Args[0]) == "viewport-worker" {
		fakeWorker()
		return
	}
	os.Exit(m.Run())
}

func fakePath(t *testing.T) string {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "viewport-worker")
	if err := os.Symlink(self, p); err != nil {
		t.Fatal(err)
	}
	return p
}

// launch is what a worker was told to do.
type launch struct {
	Host, Address, Username, Password string
	Port                              int
	Pins                              []string
	PinsOnly                          bool `json:"pins_only"`
	TimeoutSeconds                    int  `json:"timeout_seconds"`
	Width, Height, Scale              int
}

// held says that a test keeps workers that start from connecting, see hold.
func held(dir string) bool {
	_, err := os.Stat(filepath.Join(dir, "hold"))
	return err == nil
}

// hold keeps workers that start from now on from connecting, until release.
func hold(t *testing.T, worker string) (release func()) {
	t.Helper()
	p := filepath.Join(filepath.Dir(worker), "hold")
	if err := os.WriteFile(p, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	return func() {
		if err := os.Remove(p); err != nil {
			t.Fatal(err)
		}
	}
}

// note keeps the start message next to the program, for launches.
func note(raw []byte) {
	f, err := os.OpenFile(filepath.Join(filepath.Dir(os.Args[0]), "launches"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err == nil {
		_, _ = f.Write(append(raw, '\n'))
		_ = f.Close()
	}
}

func launches(t *testing.T, worker string) (out []launch) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(filepath.Dir(worker), "launches"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	for line := range strings.Lines(string(b)) {
		var l launch
		if err := json.Unmarshal([]byte(line), &l); err != nil {
			t.Fatal(err)
		}
		out = append(out, l)
	}
	return out
}

func fakeWorker() {
	if len(os.Args) > 1 && os.Args[1] == "--version" {
		fmt.Println("viewport-worker fake")
		return
	}
	out := bufio.NewWriter(os.Stdout)
	send := func(kind byte, body []byte) {
		_ = binary.Write(out, binary.LittleEndian, uint32(len(body)+1)) //nolint:gosec // small
		_ = out.WriteByte(kind)
		_, _ = out.Write(body)
		_ = out.Flush()
	}
	say := func(kind byte, v any) { b, _ := json.Marshal(v); send(kind, b) }
	in := bufio.NewReader(os.Stdin)
	read := func() (byte, []byte) {
		var n uint32
		if binary.Read(in, binary.LittleEndian, &n) != nil {
			os.Exit(0)
		}
		b := make([]byte, n)
		if _, err := io.ReadFull(in, b); err != nil {
			os.Exit(0)
		}
		return b[0], b[1:]
	}
	say(0x01, map[string]any{"protocol": 1, "version": "fake", "ironrdp": "none"})
	_, raw := read()
	var start launch
	_ = json.Unmarshal(raw, &start)
	note(raw)
	fail := func(class string) {
		say(0x03, map[string]any{"class": class, "message": class})
		os.Exit(1)
	}
	say(0x02, map[string]any{"state": "connecting"})
	switch {
	case start.Username == "hidden" && len(start.Pins) == 0, start.Username == "renewed":
		der := []byte("certificate of " + start.Username)
		say(0x03, map[string]any{"class": "certificate", "message": "not trusted", "certificate": map[string]any{"sha256": "", "der": hex.EncodeToString(der), "problem": "unknown authority"}})
		os.Exit(1)
	case strings.HasPrefix(start.Username, "shows"):
		der := []byte("certificate")
		if start.Username == "shows its own" {
			der = append(der, start.Host...)
		}
		sum := sha256.Sum256(der)
		if !slices.Contains(start.Pins, hex.EncodeToString(sum[:])) {
			say(0x03, map[string]any{"class": "certificate", "message": "not trusted", "certificate": map[string]any{"sha256": "", "der": hex.EncodeToString(der), "problem": "unknown authority"}})
			os.Exit(1)
		}
	case slices.Contains([]string{"protocol", "timeout", "account", "negotiation"}, start.Username):
		fail(start.Username)
	case start.Password != "right":
		fail("authentication")
	}
	for held(filepath.Dir(os.Args[0])) {
		time.Sleep(10 * time.Millisecond)
	}
	say(0x02, map[string]any{"state": "connected"})
	send(0x20, fmt.Appendf(nil, "size %dx%d", start.Width, start.Height))
	send(0x11, []byte{0})
	if start.Username == "flaky" {
		time.Sleep(500 * time.Millisecond) // until the browser looks, also on a busy computer
		fail("transport")
	}
	file := []byte(strings.Repeat("remote file ", 200_000))
	for {
		kind, b := read()
		switch kind {
		case 0x8f:
			say(0x02, map[string]any{"state": "closed", "reason": "user"})
			os.Exit(0)
		case 0x82, 0x83, 0x86, 0x85: // told back as text, to see what arrives
			send(0x20, fmt.Appendf(nil, "%x %x", kind, b))
		case 0x87:
			send(0x20, fmt.Appendf(nil, "%x %x", kind, b))
			send(0x12, []byte("picture"))
		case 0x90:
			switch string(b) {
			case "copy":
				say(0x21, map[string]any{"id": 7, "files": []map[string]any{{"index": 0, "name": `..\..\con.txt`, "size": len(file)}, {"index": 1, "name": "short.txt", "size": len(file) + 5}}})
			case "big picture": // more than the buffers of a connection hold
				send(0x12, make([]byte, 8<<20))
			case "no resize":
				say(0x02, map[string]any{"state": "resize_unsupported"})
			case "crash":
				os.Exit(3)
			case "sign out":
				say(0x02, map[string]any{"state": "closed", "reason": "signed_out"})
				os.Exit(0)
			default:
				send(0x20, append([]byte("text "), b...))
			}
		case 0x91:
			var l struct {
				ID    uint32
				Files []struct{ Size uint32 }
			}
			_ = json.Unmarshal(b, &l)
			for i, f := range l.Files {
				want := binary.LittleEndian.AppendUint32(nil, uint32(i)) //nolint:gosec // small
				want = binary.LittleEndian.AppendUint32(want, l.ID)
				want = binary.LittleEndian.AppendUint32(want, uint32(i)) //nolint:gosec // small
				want = binary.LittleEndian.AppendUint64(want, 0)
				send(0x23, binary.LittleEndian.AppendUint32(want, f.Size))
			}
		case 0x93:
			send(0x20, fmt.Appendf(nil, "pasted %d %d %d", binary.LittleEndian.Uint32(b), b[4], len(b)-5))
		case 0x92:
			off, n := binary.LittleEndian.Uint64(b[12:]), uint64(binary.LittleEndian.Uint32(b[20:]))
			end := min(off+n, uint64(len(file)))
			send(0x22, append(append(b[:4:4], 0), file[min(off, end):end]...))
		}
	}
}
