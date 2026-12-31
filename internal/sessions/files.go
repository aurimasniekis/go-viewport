package sessions

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/aurimasniekis/go-x/apperr"
	"github.com/aurimasniekis/go-x/auth/webapi"
	"github.com/aurimasniekis/go-x/sqlitedb"
	"github.com/aurimasniekis/go-x/ulid"

	"github.com/aurimasniekis/go-viewport/internal/options"
	"github.com/aurimasniekis/go-viewport/internal/rdp"
	"github.com/aurimasniekis/go-viewport/internal/store"
)

// ChunkSize is the largest piece of an upload. It stays below the body limit
// of the server and of proxies in front of it.
const ChunkSize = 2 << 20

const (
	maxFiles    = 200
	readPiece   = 1 << 20
	readTimeout = 60 * time.Second
	keepOld     = time.Minute // of files the remote clipboard no longer names
)

// Transfer is one file on its way.
type Transfer struct {
	ID        string    `json:"id"`
	SessionID string    `json:"session_id"`
	Direction string    `json:"direction" enum:"upload,download"`
	Upload    uint32    `json:"upload,omitempty" doc:"The upload the file belongs to"`
	Index     int       `json:"index"`
	Name      string    `json:"name"`
	Size      int64     `json:"size"`
	Done      int64     `json:"done"`
	State     string    `json:"state" enum:"running,ready,completed,failed,canceled" doc:"ready: it is on the clipboard of the remote machine and can be pasted there"`
	CreatedAt time.Time `json:"created_at"`

	path     string
	read     int64 // how much of it the remote machine has fetched
	lastRead time.Time
	stop     context.CancelFunc
	announce time.Time
}

// files are the transfers of a session. The session's mu guards them.
type files struct {
	transfers  []*Transfer
	lastUpload uint32
	current    uint32 // the upload on the remote clipboard
	lastStream uint32
	reads      map[uint32]chan []byte
}

func ended(state string) bool {
	return state == "completed" || state == "failed" || state == "canceled"
}

// tellTransfers sends the list to the browser. The caller holds mu.
func (s *Session) tellTransfers() {
	if s.att == nil {
		return
	}
	list := s.transfers
	if len(list) > maxFiles {
		list = list[len(list)-maxFiles:]
	}
	s.att.push(laneControl, append([]byte{msgTransfers}, rdp.JSON(list)...))
}

// progress tells the browser now and then. The caller holds mu.
func (s *Session) progress(t *Transfer) {
	if now := time.Now(); now.Sub(t.announce) > 200*time.Millisecond || ended(t.State) {
		t.announce = now
		s.tellTransfers()
	}
}

func (s *Session) begin(ctx context.Context, t *Transfer) error {
	return s.m.Store.Tx(ctx, "transfer.start", func(tx *sqlitedb.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO transfers (id, session_id, user_id, direction, name, size, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?)`,
			t.ID, s.id, s.userID, t.Direction, t.Name, max(t.Size, 0), tx.NowMillis()); err != nil {
			return err
		}
		return s.recordTransfer(ctx, tx, t, "started")
	})
}

func (s *Session) recordTransfer(ctx context.Context, tx *sqlitedb.Tx, t *Transfer, action string) error {
	return s.m.Store.Record(ctx, tx, store.Change{Kind: "transfer", Action: action, ID: t.ID, Name: t.Name,
		Details: map[string]any{"session_id": s.id, "direction": t.Direction, "size": t.Size},
		Event:   map[string]any{"id": t.ID, "session_id": s.id, "user_id": s.userID, "direction": t.Direction, "size": t.Size}})
}

// settle writes the outcome of a transfer. t is a copy.
func (s *Session) settle(ctx context.Context, t Transfer) {
	action := "failed"
	if t.State == "completed" {
		action = "completed"
	}
	err := s.m.Store.Tx(ctx, "transfer.end", func(tx *sqlitedb.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE transfers SET state = ?, done = ?, size = ?, ended_at = ? WHERE id = ?`, t.State, t.Done, max(t.Size, 0), tx.NowMillis(), t.ID); err != nil {
			return err
		}
		return s.recordTransfer(ctx, tx, &t, action)
	})
	if err != nil {
		s.m.Log.Error("a transfer could not be saved", "transfer", t.ID, "error", err)
	}
	s.m.meters.transfers.WithLabelValues(t.Direction, t.State).Inc()
	if t.State == "completed" {
		s.m.meters.fileBytes.WithLabelValues(t.Direction).Add(float64(t.Size))
	}
}

// reserved are names Windows gives to devices.
//
//nolint:gochecknoglobals // read-only table
var reserved = []string{"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
	"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"}

// SafeName turns a file name into one that Windows and browsers accept, or
// returns "" when nothing is left of it.
func SafeName(name string) string {
	if i := strings.LastIndexAny(name, `/\`); i >= 0 {
		name = name[i+1:]
	}
	name = strings.Map(func(r rune) rune {
		switch {
		case r == unicode.ReplacementChar, unicode.IsControl(r), unicode.Is(unicode.Bidi_Control, r):
			return -1 // also what makes a name look like another one
		case strings.ContainsRune(`<>:"|?*`, r):
			return '_'
		}
		return r
	}, name)
	name = strings.TrimRight(strings.TrimSpace(name), ". ")
	stem, _, _ := strings.Cut(name, ".")
	if slices.Contains(reserved, strings.ToUpper(strings.TrimSpace(stem))) {
		name = "_" + name
	}
	for len([]rune(name)) > 200 || len(name) > 250 { // keeps the extension
		ext := filepath.Ext(name)
		if len(ext) > 20 {
			ext = ""
		}
		r := []rune(strings.TrimSuffix(name, ext))
		if len(r) < 2 {
			return ""
		}
		name = string(r[:len(r)-1]) + ext
	}
	return name
}

// NewFile announces a file of an upload.
type NewFile struct {
	Name string `json:"name" minLength:"1" maxLength:"1000"`
	Size int64  `json:"size" minimum:"0"`
}

// UploadView tells the browser how to send the files.
type UploadView struct {
	Upload    uint32     `json:"upload"`
	ChunkSize int        `json:"chunk_size" doc:"Send every file in pieces of at most this many bytes, in order"`
	Files     []Transfer `json:"files"`
}

// StartUpload prepares files the browser sends next.
func (s *Session) StartUpload(ctx context.Context, in []NewFile) (UploadView, error) {
	var out UploadView
	var v apperr.Validation
	v.Check(len(in) > 0 && len(in) <= maxFiles, "files", "must be 1 to %d", maxFiles)
	list := []*Transfer{}
	s.mu.Lock()
	allowed, _ := options.Directions(*s.eff.Options.Files)
	connected, limits, used := !s.since.IsZero(), s.limits, int64(0)
	for _, t := range s.transfers {
		if t.path != "" {
			used += t.Size
		}
	}
	s.mu.Unlock()
	names := map[string]bool{}
	for i, f := range in {
		name := SafeName(f.Name)
		v.Check(name != "", "files", "%q is not a name a file can have", f.Name)
		v.Check(f.Size >= 0 && f.Size <= int64(limits.FileMiB)<<20, "files", "%s is larger than %d MiB", name, limits.FileMiB)
		for n, base := 2, name; names[strings.ToLower(name)]; n++ {
			ext := filepath.Ext(base)
			name = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(base, ext), n, ext)
		}
		names[strings.ToLower(name)] = true
		used += max(f.Size, 0)
		id, err := ulid.NewPrefixed("trf")
		if err != nil {
			return out, err
		}
		list = append(list, &Transfer{ID: id, SessionID: s.id, Direction: "upload", Index: i, Name: name, Size: f.Size, State: "running", CreatedAt: time.Now().UTC(),
			path: filepath.Join(s.dir, id)})
	}
	v.Check(used <= int64(limits.SessionFilesMiB)<<20, "files", "a session may hold %d MiB; paste or cancel earlier files first", limits.SessionFilesMiB)
	switch {
	case !allowed:
		return out, apperr.New(apperr.CodeForbidden, "you may not send files to this machine")
	case !connected:
		return out, apperr.New(apperr.CodeConflict, "the session is not connected")
	}
	if err := v.Err(); err != nil {
		return out, err
	}
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return out, err
	}
	for _, t := range list {
		f, err := os.OpenFile(t.path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			return out, err
		}
		if err := f.Close(); err != nil {
			return out, err
		}
		if err := s.begin(ctx, t); err != nil {
			return out, err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.ended.IsZero() {
		return out, apperr.New(apperr.CodeNotFound, "this session has ended")
	}
	s.lastUpload++
	out.Upload, out.ChunkSize = s.lastUpload, ChunkSize
	for _, t := range list {
		t.Upload = s.lastUpload
		out.Files = append(out.Files, *t)
	}
	s.transfers = append(s.transfers, list...)
	s.lastInput = time.Now()
	s.tellTransfers()
	if empty := !slices.ContainsFunc(list, func(t *Transfer) bool { return t.Size > 0 }); empty {
		s.ready(out.Upload)
	}
	return out, nil
}

func (s *Session) find(upload uint32, index int) *Transfer {
	for _, t := range s.transfers {
		if t.Direction == "upload" && t.Upload == upload && t.Index == index {
			return t
		}
	}
	return nil
}

// Chunk writes the next piece of a file. A piece that came already, as after a
// lost answer, is taken as done.
func (s *Session) Chunk(upload uint32, index int, offset int64, data []byte) (Transfer, error) {
	s.mu.Lock()
	t := s.find(upload, index)
	if t == nil || t.State != "running" {
		s.mu.Unlock()
		return Transfer{}, apperr.New(apperr.CodeNotFound, "there is no such upload any more")
	}
	if offset+int64(len(data)) <= t.Done {
		defer s.mu.Unlock()
		return *t, nil
	}
	if offset != t.Done || offset+int64(len(data)) > t.Size || len(data) == 0 {
		done := t.Done
		s.mu.Unlock()
		return Transfer{}, apperr.New(apperr.CodeConflict, "the next piece starts at %d", done)
	}
	path := t.path
	s.mu.Unlock()

	f, err := os.OpenFile(path, os.O_WRONLY, 0) //nolint:gosec // the server's own name
	if err != nil {
		return Transfer{}, err
	}
	_, err = f.WriteAt(data, offset)
	if err = errors.Join(err, f.Close()); err != nil {
		return Transfer{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if t.State != "running" || t.Done != offset {
		return *t, nil
	}
	t.Done += int64(len(data))
	s.lastInput = time.Now()
	all := true
	for _, o := range s.transfers {
		if o.Upload == upload && o.Direction == "upload" && o.State == "running" && o.Done < o.Size {
			all = false
		}
	}
	if all {
		s.ready(upload)
	}
	s.progress(t)
	return *t, nil
}

// ServeChunk takes the next piece of a file. It is a plain handler and not an
// operation, because the MCP server refuses an API document with a body that
// is not JSON.
func (m *Manager) ServeChunk(w http.ResponseWriter, r *http.Request) {
	refuse := func(err error) { _ = apperr.WriteProblem(w, r, err) }
	p, ok := webapi.PrincipalFrom(r.Context())
	if !ok || p.FromToken() {
		refuse(apperr.New(apperr.CodeForbidden, "only a signed-in browser can send files"))
		return
	}
	s, err := m.Get(p.UserID, r.PathValue("id"))
	if err != nil {
		refuse(err)
		return
	}
	upload, err1 := strconv.ParseUint(r.PathValue("upload"), 10, 32)
	index, err2 := strconv.ParseUint(r.PathValue("index"), 10, 16)
	offset, err3 := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if errors.Join(err1, err2, err3) != nil || offset < 0 {
		refuse(apperr.New(apperr.CodeInvalid, "upload, index and offset must be numbers"))
		return
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, ChunkSize+1))
	switch {
	case err != nil:
		refuse(apperr.New(apperr.CodeInvalid, "the piece did not arrive completely"))
		return
	case len(data) > ChunkSize:
		refuse(apperr.New(apperr.CodeTooLarge, "a piece may have %d bytes", ChunkSize))
		return
	}
	t, err := s.Chunk(uint32(upload), int(index), offset, data) //nolint:gosec // parsed with that size
	if err != nil {
		refuse(err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(t)
}

// ready puts an upload on the remote clipboard. The caller holds mu.
func (s *Session) ready(upload uint32) {
	for _, t := range s.transfers {
		if t.Direction == "upload" && t.Upload == upload && t.State == "running" {
			t.State, t.lastRead = "ready", time.Now()
		}
	}
	s.current = upload
	s.offerAgain()
	s.tellTransfers()
}

// offerAgain names the current upload on the remote clipboard, also after a
// reconnect. The caller holds mu.
func (s *Session) offerAgain() {
	if s.current == 0 || s.worker == nil {
		return
	}
	list := rdp.FileList{ID: s.current, Files: []rdp.File{}}
	for _, t := range s.transfers {
		if t.Direction == "upload" && t.Upload == s.current && t.path != "" {
			size := uint64(t.Size)                                                                       //nolint:gosec // not negative
			list.Files = append(list.Files, rdp.File{Index: uint32(t.Index), Name: t.Name, Size: &size}) //nolint:gosec // at most maxFiles
		}
	}
	if len(list.Files) > 0 {
		s.worker.Send(rdp.SendFiles, rdp.JSON(list))
	}
}

// fileWant answers the remote machine, which pastes. The caller holds mu.
func (s *Session) fileWant(body []byte) {
	want, ok := rdp.ParseWant(body)
	if !ok {
		return
	}
	w := s.worker
	allowed, _ := options.Directions(*s.eff.Options.Files)
	var t *Transfer
	if want.Index < maxFiles {
		t = s.find(want.Offer, int(want.Index))
	}
	if t == nil || t.path == "" || !allowed || t.State == "running" || want.Size > 8<<20 || want.Offset > uint64(max(t.Size, 0)) {
		w.Send(rdp.FileGive, rdp.GiveFile(want.Request, nil))
		return
	}
	path, off := t.path, int64(want.Offset) //nolint:gosec // at most Size
	t.lastRead = time.Now()
	s.lastInput = t.lastRead
	s.m.wg.Go(func() {
		buf, err := readAt(path, off, int(min(int64(want.Size), t.Size-off)))
		if err != nil {
			buf = nil
		}
		if !w.Send(rdp.FileGive, rdp.GiveFile(want.Request, buf)) || buf == nil {
			return
		}
		s.mu.Lock()
		t.read = max(t.read, off+int64(len(buf)))
		settled := t.State == "ready" && t.read >= t.Size
		if settled {
			t.State = "completed"
		}
		copied := *t
		if settled {
			s.tellTransfers()
		}
		s.mu.Unlock()
		if settled {
			s.settle(s.background(), copied)
		}
	})
}

func readAt(path string, off int64, n int) ([]byte, error) {
	f, err := os.Open(path) //nolint:gosec // the server's own name
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	buf := make([]byte, max(n, 0))
	k, err := f.ReadAt(buf, off)
	if errors.Is(err, io.EOF) {
		err = nil
	}
	return buf[:k], err
}

// CancelUpload forgets the files of an upload.
func (s *Session) CancelUpload(ctx context.Context, upload uint32) error {
	s.mu.Lock()
	var gone []Transfer
	found := false
	for _, t := range s.transfers {
		if t.Direction != "upload" || t.Upload != upload {
			continue
		}
		found = true
		if t.path != "" {
			_ = os.Remove(t.path)
			t.path = ""
		}
		if !ended(t.State) {
			t.State = "canceled"
			gone = append(gone, *t)
		}
	}
	if s.current == upload {
		s.current = 0
	}
	s.tellTransfers()
	s.mu.Unlock()
	for _, t := range gone {
		s.settle(ctx, t)
	}
	if !found {
		return apperr.New(apperr.CodeNotFound, "there is no such upload")
	}
	return nil
}

// sweep removes files that nobody can paste any more.
func (s *Session) sweep(ctx context.Context, now time.Time) {
	s.mu.Lock()
	var old []uint32
	for _, t := range s.transfers {
		if t.path != "" && t.State != "running" && t.Upload != s.current && now.Sub(t.lastRead) > keepOld && !slices.Contains(old, t.Upload) {
			old = append(old, t.Upload)
		}
	}
	s.mu.Unlock()
	for _, u := range old {
		_ = s.CancelUpload(ctx, u)
	}
}

// offered keeps the list of files somebody copied on the remote machine, with
// names that are safe here, and returns the message for the browser.
func (s *Session) offered(msg []byte) []byte {
	var l rdp.FileList
	if json.Unmarshal(msg[1:], &l) != nil {
		return nil
	}
	for i := range l.Files {
		f := &l.Files[i]
		if f.Name = SafeName(f.Name); f.Name == "" {
			f.Name = "file-" + strconv.Itoa(i+1)
		}
	}
	if l.Files == nil {
		l.Files = []rdp.File{}
	}
	s.offer = l
	s.offerMsg = append([]byte{rdp.ClipFiles}, rdp.JSON(l)...)
	return s.offerMsg
}

// fileData hands a piece of a file to the download that waits for it.
func (s *Session) fileData(body []byte) {
	if len(body) < 5 {
		return
	}
	stream := binary.LittleEndian.Uint32(body)
	c := s.reads[stream]
	delete(s.reads, stream)
	if c == nil {
		return
	}
	if body[4] != 0 {
		close(c)
		return
	}
	c <- body[5:] // has room for one
}

func (s *Session) abortReads() {
	for k, c := range s.reads {
		close(c)
		delete(s.reads, k)
	}
}

// piece fetches a part of an offered file from the remote machine.
func (s *Session) piece(ctx context.Context, list, index uint32, off uint64) ([]byte, error) {
	c := make(chan []byte, 1)
	s.mu.Lock()
	if s.worker == nil || !s.ended.IsZero() {
		s.mu.Unlock()
		return nil, errGone
	}
	s.lastStream++
	stream := s.lastStream
	s.reads[stream] = c
	s.worker.Send(rdp.FileRead, rdp.ReadFile(stream, list, index, off, readPiece))
	s.lastInput = time.Now()
	s.mu.Unlock()
	timeout := time.NewTimer(readTimeout)
	defer timeout.Stop()
	select {
	case b, ok := <-c:
		if !ok {
			return nil, errors.New("the remote machine did not give the file")
		}
		return b, nil
	case <-ctx.Done():
	case <-timeout.C:
	}
	s.mu.Lock()
	delete(s.reads, stream)
	s.mu.Unlock()
	return nil, errors.New("the remote machine did not answer")
}

// ServeDownload streams a file somebody copied on the remote machine. Nothing
// of it is kept on the server.
func (m *Manager) ServeDownload(w http.ResponseWriter, r *http.Request) {
	refuse := func(err error) { _ = apperr.WriteProblem(w, r, err) }
	p, ok := webapi.PrincipalFrom(r.Context())
	if !ok || p.FromToken() {
		refuse(apperr.New(apperr.CodeForbidden, "only a signed-in browser can fetch files"))
		return
	}
	s, err := m.Get(p.UserID, r.PathValue("id"))
	if err != nil {
		refuse(err)
		return
	}
	list, err1 := strconv.ParseUint(r.PathValue("list"), 10, 32)
	index, err2 := strconv.ParseUint(r.PathValue("index"), 10, 32)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	id, err3 := ulid.NewPrefixed("trf")
	if err := errors.Join(err1, err2, err3); err != nil {
		refuse(apperr.New(apperr.CodeNotFound, "there is no such file"))
		return
	}
	t, err := s.startDownload(id, uint32(list), uint32(index), cancel)
	if err != nil {
		refuse(err)
		return
	}
	bg := context.WithoutCancel(ctx)
	if err := s.begin(bg, t); err != nil {
		s.endDownload(bg, t, "failed")
		refuse(err)
		return
	}
	limit := s.View().MaxFile
	// The first piece before the header: then a refusal can still be told.
	data, err := s.piece(ctx, uint32(list), uint32(index), 0)
	if err != nil {
		s.endDownload(bg, t, "failed")
		refuse(apperr.New(apperr.CodeUnavailable, "%s; copy it there again", err.Error()))
		return
	}
	h := w.Header()
	h.Set("Content-Type", "application/octet-stream")
	h.Set("Content-Disposition", "attachment; filename*=UTF-8''"+strings.ReplaceAll(url.QueryEscape(t.Name), "+", "%20"))
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Cache-Control", "no-store")
	if t.Size >= 0 {
		h.Set("Content-Length", strconv.FormatInt(t.Size, 10))
	}
	off := int64(0)
	for {
		if t.Size >= 0 {
			data = data[:min(int64(len(data)), t.Size-off)]
		}
		if len(data) == 0 {
			break
		}
		if _, err = w.Write(data); err != nil {
			break
		}
		off += int64(len(data))
		s.mu.Lock()
		t.Done = off
		s.progress(t)
		s.mu.Unlock()
		if t.Size >= 0 && off >= t.Size {
			break
		}
		if off > limit {
			err = errors.New("the file is larger than allowed")
			break
		}
		if data, err = s.piece(ctx, uint32(list), uint32(index), uint64(off)); err != nil {
			break
		}
	}
	if err != nil || t.Size >= 0 && off != t.Size {
		state := "failed"
		if r.Context().Err() != nil {
			state = "canceled"
		}
		s.endDownload(bg, t, state)
		panic(http.ErrAbortHandler) // the browser must not take the part for the whole
	}
	s.endDownload(bg, t, "completed")
}

func (s *Session) startDownload(id string, list, index uint32, stop context.CancelFunc) (*Transfer, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, allowed := options.Directions(*s.eff.Options.Files); !allowed {
		return nil, apperr.New(apperr.CodeForbidden, "you may not fetch files from this machine")
	}
	i := slices.IndexFunc(s.offer.Files, func(f rdp.File) bool { return f.Index == index && !f.Folder })
	if i < 0 || s.offer.ID != list {
		return nil, apperr.New(apperr.CodeNotFound, "the file is no longer on the clipboard of the remote machine; copy it there again")
	}
	running := 0
	for _, t := range s.transfers {
		if t.Direction == "download" && t.State == "running" {
			running++
		}
	}
	if running >= s.limits.Transfers {
		return nil, apperr.New(apperr.CodeRateLimited, "%d downloads are running, which is the most", running)
	}
	f := s.offer.Files[i]
	t := &Transfer{ID: id, SessionID: s.id, Direction: "download", Index: int(index), Name: f.Name, Size: -1, State: "running", CreatedAt: time.Now().UTC(), stop: stop}
	if f.Size != nil {
		if *f.Size > uint64(s.limits.FileMiB)<<20 { //nolint:gosec // positive
			return nil, apperr.New(apperr.CodeTooLarge, "%s is larger than %d MiB", f.Name, s.limits.FileMiB)
		}
		t.Size = int64(*f.Size) //nolint:gosec // checked above
	}
	s.transfers = append(s.transfers, t)
	s.tellTransfers()
	return t, nil
}

func (s *Session) endDownload(ctx context.Context, t *Transfer, state string) {
	s.mu.Lock()
	if ended(t.State) {
		s.mu.Unlock()
		return
	}
	t.State = state
	if t.Size < 0 {
		t.Size = t.Done
	}
	copied := *t
	s.tellTransfers()
	s.mu.Unlock()
	s.settle(ctx, copied)
}

// CancelDownload stops a download by its transfer ID.
func (s *Session) CancelDownload(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, t := range s.transfers {
		if t.ID == id && t.stop != nil {
			t.stop()
			return nil
		}
	}
	return apperr.New(apperr.CodeNotFound, "there is no such download")
}

// closeTransfers settles what was still open when the session ended.
func (s *Session) closeTransfers(ctx context.Context) {
	s.mu.Lock()
	var open []Transfer
	for _, t := range s.transfers {
		if t.Direction == "upload" && !ended(t.State) {
			t.State = "canceled"
			open = append(open, *t)
		}
		if t.stop != nil {
			t.stop()
		}
		t.path = ""
	}
	s.mu.Unlock()
	for _, t := range open {
		s.settle(ctx, t)
	}
}
