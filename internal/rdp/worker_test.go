package rdp

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// launcher finds the real worker, which "make worker" builds.
func launcher(t *testing.T) Launcher {
	t.Helper()
	path := os.Getenv("VIEWPORT_RDP_WORKER")
	if path == "" {
		path, _ = filepath.Abs("../../bin/viewport-worker")
	}
	if check(path) != nil {
		t.Skip("bin/viewport-worker is not built; run make worker")
	}
	return Launcher{Path: path, Log: slog.New(slog.DiscardHandler)}
}

func script(t *testing.T, body string) Launcher {
	t.Helper()
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("no shell")
	}
	path := filepath.Join(t.TempDir(), "worker")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+body), 0o700); err != nil { //nolint:gosec // must run
		t.Fatal(err)
	}
	return Launcher{Path: path, Log: slog.New(slog.DiscardHandler)}
}

func wait(t *testing.T, w *Worker) {
	t.Helper()
	select {
	case <-w.Done():
	case <-time.After(15 * time.Second):
		t.Fatal("the worker did not end")
	}
}

func TestMessagesSurviveThePipe(t *testing.T) {
	var b bytes.Buffer
	if err := writeMessage(&b, Input, []byte{1, 2}, []byte{3}); err != nil {
		t.Fatal(err)
	}
	if got, err := readMessage(&b); err != nil || !bytes.Equal(got, []byte{Input, 1, 2, 3}) {
		t.Errorf("got %v, %v", got, err)
	}
	for _, bad := range [][]byte{{0, 0, 0, 0}, {0xff, 0xff, 0xff, 0xff, 1}, {5, 0, 0, 0, 1}} {
		if _, err := readMessage(bytes.NewReader(bad)); err == nil {
			t.Errorf("%v was accepted", bad)
		}
	}
}

func TestStartNeverPrintsThePassword(t *testing.T) {
	if s := (Start{Host: "pc", Port: 3389, Password: "hunter2"}); strings.Contains(s.String(), "hunter2") {
		t.Error(s.String())
	}
}

func TestARefusedConnectionSaysWhy(t *testing.T) {
	var got []Failure
	w, err := launcher(t).Launch(Start{Host: "127.0.0.1", Address: "127.0.0.1", Port: 1, Username: "u", Password: "p", Width: 800, Height: 600, TimeoutSeconds: 5}, func(m []byte) {
		if m[0] == Error {
			var f Failure
			if err := json.Unmarshal(m[1:], &f); err != nil {
				t.Error(err)
			}
			got = append(got, f)
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	wait(t, w)
	if len(got) != 1 || got[0].Class != "refused" {
		t.Errorf("got %+v", got)
	}
	if _, err := os.Stat(w.dir); !os.IsNotExist(err) {
		t.Error("the worker's directory is left")
	}
}

func TestAnotherProtocolIsRefused(t *testing.T) {
	// 0x01 {"protocol":9}
	l := script(t, `printf '\017\000\000\000\001{"protocol":9}'; cat >/dev/null`)
	var got []byte
	w, err := l.Launch(Start{}, func(m []byte) { got = m })
	if err != nil {
		t.Fatal(err)
	}
	wait(t, w)
	if len(got) == 0 || got[0] != Error || !strings.Contains(string(got), "another version") {
		t.Errorf("got %q", got)
	}
}

func TestAWorkerThatHangsIsKilled(t *testing.T) {
	w, err := script(t, "exec sleep 60").Launch(Start{}, func([]byte) {})
	if err != nil {
		t.Fatal(err)
	}
	w.Stop()
	wait(t, w)
	if w.Send(Input, nil) {
		t.Error("a message to a dead worker was taken")
	}
}

func TestAWorkerThatDoesNotReadCannotFillTheMemory(t *testing.T) {
	w, err := script(t, "exec sleep 60").Launch(Start{}, func([]byte) {})
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for n < 1000 && w.Send(FileGive, make([]byte, 1<<20)) {
		n++
	}
	if n > 60 {
		t.Errorf("%d MiB were queued", n)
	}
	w.Stop()
	wait(t, w)
}

func TestTheEnvironmentStaysHere(t *testing.T) {
	t.Setenv("VIEWPORT_SECRETS_MASTER_KEY", "secret")
	out := filepath.Join(t.TempDir(), "env")
	w, err := script(t, "env > "+out).Launch(Start{}, func([]byte) {})
	if err != nil {
		t.Fatal(err)
	}
	wait(t, w)
	b, err := os.ReadFile(out) //nolint:gosec // written above
	if err != nil || strings.Contains(string(b), "secret") {
		t.Errorf("%v: %s", err, b)
	}
}

func TestWhatTheWorkerSaysKeepsItsLevel(t *testing.T) {
	var log strings.Builder
	l := Launcher{Log: slog.New(slog.NewTextHandler(&log, nil))}
	l.follow(strings.NewReader(`{"level":"INFO","fields":{"message":"sound"}}` + "\n" + `{"level":"WARN"}` + "\nplain\n"))
	lines := strings.Split(strings.TrimSpace(log.String()), "\n")
	for i, level := range []string{"INFO", "WARN", "WARN"} {
		if !strings.Contains(lines[i], "level="+level) {
			t.Errorf("line %d has another level than %s: %s", i, level, lines[i])
		}
	}
}
