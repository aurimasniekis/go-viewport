package library

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

func TestNeverTwoIconsAreDrawnAtOnce(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		turn := make(oneAtATime, 1)
		// Without a lock: the race detector sees two drawings that overlap.
		drawing, drawn := 0, 0
		for range 5 {
			go func() {
				_, err := turn.draw(t.Context(), func() ([]byte, error) {
					drawing++
					if drawing > 1 {
						t.Error("two drawings at once")
					}
					time.Sleep(time.Second) // the clock of the test, not a real one
					drawing--
					drawn++
					return nil, nil
				})
				if err != nil {
					t.Error(err)
				}
			}()
		}
		time.Sleep(time.Minute)
		synctest.Wait()
		if drawn != 5 {
			t.Errorf("drawn: %d", drawn)
		}
	})
}

func TestAGivenUpRequestDoesNotDrawOrBlockTheNext(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		turn := make(oneAtATime, 1)
		finish := make(chan struct{})
		go func() {
			_, _ = turn.draw(t.Context(), func() ([]byte, error) { <-finish; return nil, nil })
		}()
		synctest.Wait()

		never := func() ([]byte, error) {
			t.Error("drawn for a request that was given up")
			return nil, nil
		}
		ctx, giveUp := context.WithCancel(t.Context())
		waiting := make(chan error)
		go func() {
			_, err := turn.draw(ctx, never)
			waiting <- err
		}()
		synctest.Wait()
		giveUp()
		if err := <-waiting; !errors.Is(err, context.Canceled) {
			t.Errorf("while waiting: %v", err)
		}

		close(finish)
		synctest.Wait()
		// Given up with the place free. Often, as select picks at random.
		for range 100 {
			if _, err := turn.draw(ctx, never); !errors.Is(err, context.Canceled) {
				t.Fatalf("with the place free: %v", err)
			}
		}
		body, err := turn.draw(t.Context(), func() ([]byte, error) { return []byte("icon"), nil })
		if err != nil || string(body) != "icon" {
			t.Errorf("the next one: %q, %v", body, err)
		}
	})
}
