package sessions

import (
	"io"
	"net"
	"net/netip"
	"testing"
	"time"
)

// What only sees whether a machine answers must not say anything to it.
func TestLookingWhetherAMachineAnswersSendsNothing(t *testing.T) {
	t.Parallel()
	l, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	got := make(chan []byte, 1)
	go func() {
		conn, err := l.Accept()
		if err != nil {
			close(got)
			return
		}
		b, _ := io.ReadAll(conn)
		_ = conn.Close()
		got <- b
	}()
	to := netip.MustParseAddrPort(l.Addr().String())
	if err := answers(t.Context(), nil, to); err != nil {
		t.Fatal(err)
	}
	select {
	case b, ok := <-got:
		if !ok || len(b) != 0 {
			t.Errorf("the machine got %q, %v", b, ok)
		}
	case <-time.After(5 * time.Second):
		t.Error("the connection was left open")
	}
	_ = l.Close()
	if err := answers(t.Context(), nil, to); err == nil || unreachedClass(err) != "refused" {
		t.Errorf("a closed port gave %v", err)
	}
}
