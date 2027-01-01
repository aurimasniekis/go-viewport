package sessions

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/auth/webapi"

	"github.com/aurimasniekis/go-viewport/internal/drain"
	"github.com/aurimasniekis/go-viewport/internal/options"
	"github.com/aurimasniekis/go-viewport/internal/rdp"
)

// Messages between the server and the browser only. The others are the
// worker's, see package rdp.
const (
	msgSession   byte = 0x50 // JSON: a View
	msgTransfers byte = 0x51 // JSON: a list of Transfer
	msgNotice    byte = 0x52 // JSON: the session ends soon
	msgEcho      byte = 0x5e // what msgPing carried
	msgPing      byte = 0x9e // anything up to 16 bytes
)

// Subprotocol names the version of the messages. The ticket is a second
// subprotocol: a header is not written to access logs, a URL is.
const (
	Subprotocol  = "viewport.v1"
	ticketPrefix = "ticket."
)

// Codes the WebSocket closes with, for the browser to tell them apart.
const (
	closeEnded    websocket.StatusCode = 4000 // the session is over
	closeReplaced websocket.StatusCode = 4001 // another browser took it
	closeSignOut  websocket.StatusCode = 4002 // the sign-in ended
	closeSlow     websocket.StatusCode = 4003 // the browser does not read
)

type lane int

// Lanes, the most urgent first.
const (
	laneControl lane = iota
	laneGraphics
	laneAudio
	lanes
)

const (
	maxControl  = 4096
	maxAudio    = 50
	maxOutgoing = 64 << 20
)

// attachment is the browser of a session.
type attachment struct {
	// decodes says that the browser takes H.264 as the machine sends it. Guarded
	// by the mutex of the session.
	decodes bool
	conn    *websocket.Conn
	line    net.Conn // below conn, for its deadline
	cancel  context.CancelFunc

	mu     sync.Mutex
	wake   chan struct{}
	queues [lanes][][]byte
	size   int
	last   bool // close when everything is sent, see endLocked
	code   websocket.StatusCode
	text   string
}

// push queues a message. It never blocks: a browser that does not read is cut off.
func (a *attachment) push(l lane, msg []byte) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.last {
		return
	}
	q := &a.queues[l]
	if l == laneAudio && len(*q) >= maxAudio {
		a.size -= len((*q)[0])
		*q = (*q)[1:] // late sound is worse than a gap
	}
	if l == laneControl && len(*q) >= maxControl || a.size+len(msg) > maxOutgoing {
		a.endLocked(closeSlow, "the browser does not keep up")
		a.queues, a.size = [lanes][][]byte{}, 0
	} else {
		*q = append(*q, msg)
		a.size += len(msg)
	}
	a.kick()
}

func (a *attachment) kick() {
	select {
	case a.wake <- struct{}{}:
	default:
	}
}

// endLocked makes the writer close once everything is sent. The deadline is on
// the line because the close handshake does not end with a context. The caller
// holds mu.
func (a *attachment) endLocked(code websocket.StatusCode, text string) {
	a.last, a.code, a.text = true, code, text
	_ = a.line.SetDeadline(time.Now().Add(closeTimeout))
}

func (a *attachment) ending() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.last
}

// close sends what waits on the control lane and then closes.
func (a *attachment) close(code websocket.StatusCode, text string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.last {
		a.endLocked(code, text)
		a.queues[laneGraphics], a.queues[laneAudio] = nil, nil
	}
	a.kick()
}

func (a *attachment) finish() { a.close(closeEnded, "the session ended") }

func (a *attachment) next() (msg []byte, done bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for i := range a.queues {
		if q := a.queues[i]; len(q) > 0 {
			msg, q[0] = q[0], nil
			a.queues[i] = q[1:]
			a.size -= len(msg)
			return msg, false
		}
	}
	return nil, a.last
}

func (a *attachment) write(ctx context.Context, sent func(int)) {
	defer a.cancel()
	for {
		msg, done := a.next()
		if done {
			_ = a.conn.Close(a.code, a.text)
			return
		}
		if msg == nil {
			select {
			case <-a.wake:
				continue
			case <-ctx.Done():
				return
			}
		}
		wctx, cancel := context.WithTimeout(ctx, writeTimeout)
		err := a.conn.Write(wctx, websocket.MessageBinary, msg)
		cancel()
		if err != nil {
			return
		}
		sent(len(msg))
	}
}

// hijacked keeps the connection that a WebSocket takes over.
type hijacked struct {
	http.ResponseWriter
	line net.Conn
}

func (h *hijacked) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	line, rw, err := http.NewResponseController(h.ResponseWriter).Hijack()
	h.line = line
	return line, rw, err
}

// ServeWS connects a browser to a session.
func (m *Manager) ServeWS(w http.ResponseWriter, r *http.Request) {
	p, ok := webapi.PrincipalFrom(r.Context())
	refuse := func(err error) { _ = apperr.WriteProblem(w, r, err) }
	switch {
	case !ok || p.FromToken():
		refuse(apperr.New(apperr.CodeForbidden, "only a signed-in browser can show a session"))
		return
	case !m.ours(r.Header.Get("Origin")):
		refuse(apperr.New(apperr.CodeForbidden, "the page is not from %s; check http.external_url", m.Origin))
		return
	}
	id, t := r.PathValue("id"), ""
	for _, v := range r.Header.Values("Sec-WebSocket-Protocol") {
		for proto := range strings.SplitSeq(v, ",") {
			if s, ok := strings.CutPrefix(strings.TrimSpace(proto), ticketPrefix); ok {
				t = s
			}
		}
	}
	if !m.redeem(t, id, p.UserID, p.SessionID) {
		refuse(apperr.New(apperr.CodeForbidden, "the ticket is used, too old or for something else"))
		return
	}
	s, err := m.Get(p.UserID, id)
	if err != nil {
		refuse(err)
		return
	}
	ctx, cancel := drain.Context(r.Context())
	defer cancel()
	hw := &hijacked{ResponseWriter: w}
	conn, err := websocket.Accept(hw, r, &websocket.AcceptOptions{Subprotocols: []string{Subprotocol}, InsecureSkipVerify: true /* checked above */, CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	defer func() { _ = conn.CloseNow() }()
	if conn.Subprotocol() != Subprotocol {
		_ = conn.Close(websocket.StatusPolicyViolation, "another version of the interface; reload the page")
		return
	}
	a := &attachment{conn: conn, line: hw.line, cancel: cancel, wake: make(chan struct{}, 1)}
	if !s.attach(a) {
		_ = conn.Close(closeEnded, "the session ended")
		return
	}
	defer s.detach(a)
	m.meters.attached.Inc()
	defer m.meters.attached.Dec()
	guard := m.Watch(r)
	var wg sync.WaitGroup
	wg.Go(func() {
		a.write(ctx, func(n int) { s.bytes.Add(int64(n)); m.meters.sent.Add(float64(n)) })
	})
	wg.Go(func() { s.heartbeat(ctx, a, guard.Signal, guard.Check) })
	s.read(ctx, a)
	if !a.ending() { // else the writer cancels, once the browser knows why
		cancel()
	}
	wg.Wait()
}

// heartbeat finds connections that are gone and sign-ins that ended.
func (s *Session) heartbeat(ctx context.Context, a *attachment, signal <-chan struct{}, check func(context.Context) error) {
	ping, sign := time.NewTicker(pingEvery), time.NewTicker(time.Minute)
	defer ping.Stop()
	defer sign.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ping.C:
			pctx, cancel := context.WithTimeout(ctx, pingTimeout)
			err := a.conn.Ping(pctx)
			cancel()
			if err != nil {
				a.cancel()
				return
			}
			continue
		case <-signal:
		case <-sign.C:
		}
		if check != nil {
			if err := check(ctx); err != nil && ctx.Err() == nil {
				a.close(closeSignOut, "you were signed out")
			}
		}
	}
}

// attach makes a the browser of the session, in place of any other one.
func (s *Session) attach(a *attachment) bool {
	s.mu.Lock()
	if !s.ended.IsZero() {
		s.mu.Unlock()
		return false
	}
	old := s.att
	again := old == nil && !s.connected.IsZero()
	s.att, s.detached = a, time.Time{}
	s.version++
	a.conn.SetReadLimit(int64(max(s.limits.ClipboardKiB<<10, 1<<20)) + 64)
	s.tell()
	for _, msg := range [][]byte{s.cursor, s.locks, s.offerMsg} {
		if msg != nil {
			a.push(laneControl, msg)
		}
	}
	s.tellTransfers()
	if s.worker != nil {
		s.worker.Send(rdp.View, []byte{1}) // the whole desktop once
	}
	s.mu.Unlock()
	if old != nil {
		old.close(closeReplaced, "the session is open in another window")
	}
	action := ""
	if again {
		action = "resumed"
	}
	s.save(s.background(), action)
	return true
}

func (s *Session) detach(a *attachment) {
	s.mu.Lock()
	if s.att != a {
		s.mu.Unlock()
		return
	}
	s.att, s.detached = nil, time.Now()
	s.version++
	if s.worker != nil {
		// Keys held down when the line broke must not stay down.
		s.worker.Send(rdp.Input, []byte{inputRelease})
		s.worker.Send(rdp.View, []byte{0})
	}
	was := !s.connected.IsZero()
	s.mu.Unlock()
	action := ""
	if was {
		action = "detached"
	}
	s.save(s.background(), action)
}

const (
	inputRelease = 7
	maxInput     = 8 << 10
)

// read takes the browser's messages until the connection ends.
func (s *Session) read(ctx context.Context, a *attachment) {
	for {
		kind, msg, err := a.conn.Read(ctx)
		if err != nil {
			return
		}
		if kind != websocket.MessageBinary || len(msg) == 0 || !s.fromBrowser(a, msg[0], msg[1:]) {
			a.close(websocket.StatusPolicyViolation, "a message was not understood")
			return
		}
	}
}

// fromBrowser passes on what the browser may send. It reports false for what
// no correct interface sends; what is not allowed at the moment is dropped.
func (s *Session) fromBrowser(a *attachment, kind byte, body []byte) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.att != a {
		return true // replaced a moment ago
	}
	o := s.eff.Options
	send := func(kind byte, body []byte) {
		if s.worker != nil && !s.since.IsZero() {
			s.worker.Send(kind, body)
		}
	}
	switch kind {
	case msgPing:
		if len(body) > 16 {
			return false
		}
		a.push(laneControl, append([]byte{msgEcho}, body...))
	case rdp.Input:
		if len(body) == 0 || len(body) > maxInput {
			return false
		}
		if *o.ViewOnly {
			return true
		}
		if body[0] != inputRelease {
			s.lastInput = time.Now()
		}
		send(kind, body)
	case rdp.Ack:
		if len(body) != 4 {
			return false
		}
		send(kind, body)
	case rdp.View:
		if len(body) != 1 {
			return false
		}
		send(kind, body)
	case rdp.Decodes:
		if len(body) != 1 {
			return false
		}
		a.decodes = body[0] != 0
		// The first picture may be the only one that stands alone, so the worker
		// has to know before it connects.
		if s.worker != nil {
			s.worker.Send(kind, body)
		}
	case rdp.Resize:
		if len(body) != 8 {
			return false
		}
		s.windowW, s.windowH = int(binary.LittleEndian.Uint16(body)), int(binary.LittleEndian.Uint16(body[2:]))
		s.scale = int(min(binary.LittleEndian.Uint32(body[4:]), 500))
		s.resizeLocked()
	case rdp.SendText:
		if allowed, _ := options.Directions(*o.Clipboard); !allowed || len(body) > s.limits.ClipboardKiB<<10 {
			return true
		}
		s.lastInput = time.Now()
		send(kind, body)
	default:
		return false
	}
	return true
}

// resizeLocked asks the remote desktop for the size it should have now.
func (s *Session) resizeLocked() {
	w, h, scale := s.target()
	// Text scale alone may change: a phone has the same pixels with more room.
	if w == s.width && h == s.height && scale == s.sentScale || !s.resizable || s.worker == nil || s.since.IsZero() {
		return
	}
	s.width, s.height, s.sentScale = w, h, scale
	b := binary.LittleEndian.AppendUint16(nil, uint16(w))  //nolint:gosec // at most 8192
	b = binary.LittleEndian.AppendUint16(b, uint16(h))     //nolint:gosec // at most 8192
	b = binary.LittleEndian.AppendUint32(b, uint32(scale)) //nolint:gosec // at most 500
	s.worker.Send(rdp.Resize, b)
}

// receive passes on what the worker says.
func (s *Session) receive(run int, msg []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.run != run || !s.ended.IsZero() {
		return
	}
	_, clip := options.Directions(*s.eff.Options.Clipboard)
	_, files := options.Directions(*s.eff.Options.Files)
	to := laneControl
	switch msg[0] {
	case rdp.Frame, rdp.Video:
		to = laneGraphics
	case rdp.Audio:
		to = laneAudio
		if *s.eff.Options.Audio != "local" {
			return
		}
	case rdp.Cursor:
		if len(msg) > 1 && msg[1] != 3 {
			s.cursor = msg
		}
	case rdp.Locks:
		s.locks = msg
	case rdp.Stats:
	case rdp.ClipText:
		if !clip || len(msg) > s.limits.ClipboardKiB<<10 {
			return
		}
	case rdp.ClipFiles:
		if !files {
			return
		}
		msg = s.offered(msg)
	case rdp.FileData:
		s.fileData(msg[1:])
		return
	case rdp.FileWant:
		s.fileWant(msg[1:])
		return
	default:
		return
	}
	if s.att != nil && msg != nil {
		s.att.push(to, msg)
	}
}

var errGone = errors.New("the session ended")
