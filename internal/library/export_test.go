package library

import (
	"time"

	"github.com/aurimasniekis/go-viewport/internal/appicon"
)

// ReplaceIconClock sets the time the icon limit goes by. Call it before the
// first request.
func (s *Service) ReplaceIconClock(now func() time.Time) { s.iconClock = now }

// ReplaceIconDrawing sets what draws an icon. Call it before the first request.
func (s *Service) ReplaceIconDrawing(draw func(colour, initials string, size appicon.Size) ([]byte, error)) {
	s.drawIcon = draw
}
