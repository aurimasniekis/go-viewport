// Package rdp runs the worker that speaks RDP, one process for each session,
// and exchanges messages with it over its standard input and output.
//
// A message on the pipe is a length, a type and a payload. The same types and
// payloads go over the WebSocket to the browser, without the length. See
// docs/transport.md.
package rdp

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/aurimasniekis/go-viewport/internal/options"
)

// Protocol is the version of the messages. The worker has to speak the same.
const Protocol = 1

const maxMessage = 32 << 20

// Messages from the worker.
const (
	Hello     byte = 0x01
	State     byte = 0x02
	Error     byte = 0x03
	Frame     byte = 0x10
	Cursor    byte = 0x11
	Video     byte = 0x12
	ClipText  byte = 0x20
	ClipFiles byte = 0x21
	FileData  byte = 0x22
	FileWant  byte = 0x23
	Audio     byte = 0x30
	Stats     byte = 0x40
	Locks     byte = 0x41
)

// Messages to the worker.
const (
	start     byte = 0x81
	Input     byte = 0x82
	Resize    byte = 0x83
	Ack       byte = 0x84
	Quality   byte = 0x85
	View      byte = 0x86
	Decodes   byte = 0x87
	Close     byte = 0x8f
	SendText  byte = 0x90
	SendFiles byte = 0x91
	FileRead  byte = 0x92
	FileGive  byte = 0x93
)

// Start says what to connect to. It carries the password, so it is written to
// the pipe only and never logged.
type Start struct {
	Host            string           `json:"host"`
	Port            int              `json:"port"`
	Address         string           `json:"address"`
	Username        string           `json:"username"`
	Domain          string           `json:"domain"`
	Password        string           `json:"password"`
	Width           int              `json:"width"`
	Height          int              `json:"height"`
	Scale           int              `json:"scale"`
	RequireNLA      bool             `json:"require_nla"`
	Pins            []string         `json:"pins"`
	PinsOnly        bool             `json:"pins_only"`
	KeyboardLayout  uint32           `json:"keyboard_layout"`
	ClientName      string           `json:"client_name"`
	AdminSession    bool             `json:"admin_session"`
	AlternateShell  string           `json:"alternate_shell"`
	WorkDir         string           `json:"work_dir"`
	LoadBalanceInfo string           `json:"load_balance_info"`
	Audio           string           `json:"audio"`
	LowBandwidth    bool             `json:"low_bandwidth"`
	Experience      Experience       `json:"experience"`
	Clipboard       ClipboardRules   `json:"clipboard"`
	Quality         options.Encoding `json:"quality"`
	TimeoutSeconds  int              `json:"timeout_seconds"`
}

// String hides the password from logs and errors.
func (s Start) String() string { return fmt.Sprintf("rdp to %s:%d", s.Host, s.Port) }

// Experience turns decorations of the desktop on.
type Experience struct {
	Wallpaper     bool `json:"wallpaper"`
	Themes        bool `json:"themes"`
	Animations    bool `json:"animations"`
	WindowDrag    bool `json:"window_drag"`
	FontSmoothing bool `json:"font_smoothing"`
	Composition   bool `json:"composition"`
}

// ClipboardRules are the directions the worker offers to the remote machine.
type ClipboardRules struct {
	SendText     bool `json:"send_text"`
	ReceiveText  bool `json:"receive_text"`
	SendFiles    bool `json:"send_files"`
	ReceiveFiles bool `json:"receive_files"`
	MaxText      int  `json:"max_text"`
}

// Greeting is the first message of a worker.
type Greeting struct {
	Protocol int    `json:"protocol"`
	Version  string `json:"version"`
	IronRDP  string `json:"ironrdp"`
}

// StateChange is the payload of State.
type StateChange struct {
	State  string `json:"state"`
	Reason string `json:"reason"`
}

// Failure is the payload of Error: why the connection ended or never began.
type Failure struct {
	Class   string `json:"class"`
	Message string `json:"message"`
	// Brief replaces Message where others than the person see it, such as in the
	// history. The server sets it, never the worker.
	Brief       string `json:"-"`
	Certificate *struct {
		SHA256  string `json:"sha256"`
		DER     string `json:"der"`
		Problem string `json:"problem"`
	} `json:"certificate,omitempty"`
}

// File is one file of a clipboard list.
type File struct {
	Index  uint32  `json:"index"`
	Name   string  `json:"name"`
	Path   string  `json:"path"`
	Size   *uint64 `json:"size"`
	Folder bool    `json:"folder"`
}

// FileList is the payload of ClipFiles and SendFiles.
type FileList struct {
	ID    uint32 `json:"id"`
	Files []File `json:"files"`
}

func writeMessage(w io.Writer, kind byte, parts ...[]byte) error {
	size := 1
	for _, p := range parts {
		size += len(p)
	}
	if size > maxMessage {
		return fmt.Errorf("a message of %d bytes is too large", size)
	}
	head := make([]byte, 5, 5+size)
	binary.LittleEndian.PutUint32(head, uint32(size)) //nolint:gosec // checked above
	head[4] = kind
	for _, p := range parts {
		head = append(head, p...)
	}
	_, err := w.Write(head)
	clear(head) // the first one holds the password
	return err
}

// readMessage returns the type and the payload in one slice, as they go to
// the browser.
func readMessage(r io.Reader) ([]byte, error) {
	var head [4]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return nil, err
	}
	size := binary.LittleEndian.Uint32(head[:])
	if size == 0 || size > maxMessage {
		return nil, errors.New("the worker sent a message of an impossible size")
	}
	msg := make([]byte, size)
	_, err := io.ReadFull(r, msg)
	return msg, err
}

// JSON encodes v, which must be a plain struct.
func JSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

// ReadFile asks for a piece of a file the remote machine offered.
func ReadFile(stream, list, index uint32, offset uint64, size uint32) []byte {
	b := binary.LittleEndian.AppendUint32(nil, stream)
	b = binary.LittleEndian.AppendUint32(b, list)
	b = binary.LittleEndian.AppendUint32(b, index)
	b = binary.LittleEndian.AppendUint64(b, offset)
	return binary.LittleEndian.AppendUint32(b, size)
}

// Want is a piece of an offered file the remote machine asks for.
type Want struct {
	Request, Offer, Index uint32
	Offset                uint64
	Size                  uint32
}

// ParseWant reads the payload of FileWant.
func ParseWant(b []byte) (w Want, ok bool) {
	if len(b) != 24 {
		return w, false
	}
	u := binary.LittleEndian
	return Want{u.Uint32(b), u.Uint32(b[4:]), u.Uint32(b[8:]), u.Uint64(b[12:]), u.Uint32(b[20:])}, true
}

// GiveFile answers a Want. Nil data says that it cannot be read.
func GiveFile(request uint32, data []byte) []byte {
	b := binary.LittleEndian.AppendUint32(make([]byte, 0, 5+len(data)), request)
	if data == nil {
		return append(b, 1)
	}
	return append(append(b, 0), data...)
}
