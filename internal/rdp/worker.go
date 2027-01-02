package rdp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	// closeGrace is how long a worker has to leave the remote machine properly.
	closeGrace = 3 * time.Second
	// maxQueue bounds what waits for a worker that does not read.
	maxQueue = 512
	maxBytes = 48 << 20
)

// Launcher starts workers.
type Launcher struct {
	// Path is the worker's binary.
	Path string
	// CAFile replaces the system's certificate authorities; "" keeps them.
	CAFile string
	Log    *slog.Logger
}

// Find returns the worker's binary: the configured one, the one next to this
// program or the one in PATH.
func Find(configured string) (string, error) {
	const name = "viewport-worker"
	if configured != "" {
		return configured, check(configured)
	}
	var tried []string
	if self, err := os.Executable(); err == nil {
		p := filepath.Join(filepath.Dir(self), name)
		if check(p) == nil {
			return p, nil
		}
		tried = append(tried, p)
	}
	if p, err := exec.LookPath(name); err == nil {
		return p, nil
	}
	return "", fmt.Errorf("the RDP worker is neither at %s nor in PATH; run make worker or set rdp.worker", strings.Join(tried, ", "))
}

func check(path string) error {
	st, err := os.Stat(path) //nolint:gosec // the path is the operator's
	if err == nil && (st.IsDir() || st.Mode()&0o111 == 0) {
		err = fmt.Errorf("%s is not a program", path)
	}
	return err
}

// Version runs the worker once and returns what it says about itself.
func (l Launcher) Version(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, l.Path, "--version") //nolint:gosec // the path is the operator's
	cmd.Env = []string{}
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), err
}

type message struct {
	kind byte
	body []byte
}

// Worker is one running process.
type Worker struct {
	cmd   *exec.Cmd
	stdin io.WriteCloser
	dir   string

	mu     sync.Mutex
	wake   chan struct{}
	queue  []message
	size   int
	closed bool

	done chan struct{}
}

// Launch starts a worker with s. handle gets every message, type first, from
// one goroutine; while it does not return, the worker waits. Done is closed
// after the last call.
func (l Launcher) Launch(s Start, handle func([]byte)) (*Worker, error) {
	if s.Pins == nil {
		s.Pins = []string{}
	}
	dir, err := os.MkdirTemp("", "viewport-session-")
	if err != nil {
		return nil, err
	}
	w := &Worker{dir: dir, wake: make(chan struct{}, 1), done: make(chan struct{})}
	// Not tied to a context: it ends with its standard input, and Stop kills it.
	w.cmd = exec.Command(l.Path) //nolint:gosec,noctx // the path is the operator's
	// Nothing of this process's environment, which may hold the master key.
	w.cmd.Env = []string{"TMPDIR=" + dir}
	if v := os.Getenv("VIEWPORT_WORKER_LOG"); v != "" {
		w.cmd.Env = append(w.cmd.Env, "VIEWPORT_WORKER_LOG="+v)
	}
	if l.CAFile != "" {
		w.cmd.Env = append(w.cmd.Env, "SSL_CERT_FILE="+l.CAFile)
	}
	w.cmd.Dir = dir
	ownGroup(w.cmd)
	fail := func(err error) (*Worker, error) {
		_ = os.RemoveAll(dir)
		return nil, fmt.Errorf("start the RDP worker: %w", err)
	}
	if w.stdin, err = w.cmd.StdinPipe(); err != nil {
		return fail(err)
	}
	stdout, err := w.cmd.StdoutPipe()
	if err != nil {
		return fail(err)
	}
	stderr, err := w.cmd.StderrPipe()
	if err != nil {
		return fail(err)
	}
	if err := w.cmd.Start(); err != nil {
		return fail(err)
	}
	w.Send(start, JSON(s))
	var logs sync.WaitGroup
	logs.Go(func() { l.follow(stderr) })
	go w.write()
	go func() {
		defer close(w.done)
		r := bufio.NewReaderSize(stdout, 256<<10)
		greeted := false
		for {
			msg, err := readMessage(r)
			if err != nil {
				break
			}
			if !greeted {
				var g Greeting
				if msg[0] != Hello || json.Unmarshal(msg[1:], &g) != nil || g.Protocol != Protocol {
					handle(append([]byte{Error}, JSON(Failure{Class: "worker", Message: "The RDP worker is of another version than the server."})...))
					break
				}
				greeted = true
			}
			handle(msg)
		}
		_ = w.stdin.Close()
		kill := time.AfterFunc(closeGrace, func() { _ = w.cmd.Process.Kill() })
		logs.Wait()
		err := w.cmd.Wait()
		kill.Stop()
		var exit *exec.ExitError
		if err != nil && (!errors.As(err, &exit) || exit.ExitCode() != 1) { // 1: it said why itself
			l.Log.Warn("an RDP worker ended unexpectedly", "error", err)
		}
		w.shut()
		_ = os.RemoveAll(dir)
	}()
	return w, nil
}

// follow writes the worker's log lines to the server's.
func (l Launcher) follow(r io.Reader) {
	s := bufio.NewScanner(r)
	for s.Scan() {
		line := s.Text()
		if len(line) > 1000 {
			line = line[:1000]
		}
		// What the worker only tells, about sound or the size, is no warning.
		level := slog.LevelWarn
		if strings.Contains(line, `"level":"INFO"`) {
			level = slog.LevelInfo
		}
		l.Log.Log(context.Background(), level, "rdp worker", "line", line)
	}
	_, _ = io.Copy(io.Discard, r)
}

// Send queues a message. It reports false when the worker is gone or does not
// read; then the session is as good as over.
func (w *Worker) Send(kind byte, body []byte) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed || len(w.queue) >= maxQueue || w.size+len(body) > maxBytes {
		return false
	}
	w.queue = append(w.queue, message{kind, body})
	w.size += len(body)
	select {
	case w.wake <- struct{}{}:
	default:
	}
	return true
}

func (w *Worker) write() {
	for range w.wake {
		for {
			w.mu.Lock()
			if len(w.queue) == 0 {
				closed := w.closed
				w.mu.Unlock()
				if closed {
					return
				}
				break
			}
			m := w.queue[0]
			w.queue[0] = message{}
			w.queue = w.queue[1:]
			w.size -= len(m.body)
			w.mu.Unlock()
			err := writeMessage(w.stdin, m.kind, m.body)
			if m.kind == start {
				clear(m.body)
			}
			if err != nil {
				w.shut()
			}
		}
	}
}

func (w *Worker) shut() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.closed {
		w.closed, w.queue = true, nil
		select {
		case w.wake <- struct{}{}:
		default:
		}
	}
}

// Done is closed when the process is gone.
func (w *Worker) Done() <-chan struct{} { return w.done }

// PID is the process ID.
func (w *Worker) PID() int { return w.cmd.Process.Pid }

// Stop leaves the remote machine and kills the worker if that takes too long.
// It does not wait.
func (w *Worker) Stop() {
	w.Send(Close, nil)
	time.AfterFunc(closeGrace, func() {
		select {
		case <-w.done:
		default:
			_ = w.cmd.Process.Kill()
		}
	})
}
