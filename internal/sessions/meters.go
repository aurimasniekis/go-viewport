package sessions

import (
	"context"

	"github.com/prometheus/client_golang/prometheus"
)

type meters struct {
	started, connected, reconnected, sent prometheus.Counter
	attached                              prometheus.Gauge
	failures, transfers, fileBytes        *prometheus.CounterVec
	duration                              prometheus.Histogram
}

func newMeters() *meters {
	counter := func(name, help string) prometheus.Counter {
		return prometheus.NewCounter(prometheus.CounterOpts{Namespace: "viewport", Name: name, Help: help})
	}
	return &meters{
		started:     counter("sessions_started_total", "Sessions somebody asked for."),
		connected:   counter("sessions_connected_total", "Sessions that reached the remote desktop."),
		reconnected: counter("sessions_reconnected_total", "Connections made again within a session."),
		sent:        counter("websocket_sent_bytes_total", "Bytes sent to browsers over WebSockets."),
		attached:    prometheus.NewGauge(prometheus.GaugeOpts{Namespace: "viewport", Name: "websockets", Help: "Browsers attached to a session."}),
		failures: prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: "viewport", Name: "rdp_failures_total",
			Help: "Connections that failed or broke, by the kind of problem."}, []string{"class"}),
		transfers: prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: "viewport", Name: "transfers_total", Help: "Finished file transfers."}, []string{"direction", "state"}),
		fileBytes: prometheus.NewCounterVec(prometheus.CounterOpts{Namespace: "viewport", Name: "transfer_bytes_total", Help: "Bytes of completed file transfers."}, []string{"direction"}),
		duration: prometheus.NewHistogram(prometheus.HistogramOpts{Namespace: "viewport", Name: "session_duration_seconds", Help: "How long sessions lasted.",
			Buckets: []float64{10, 60, 300, 900, 3600, 4 * 3600, 12 * 3600}}),
	}
}

// Collectors are the metrics of the sessions.
func (m *Manager) Collectors(ctx context.Context) []prometheus.Collector {
	states := prometheus.NewGaugeFunc(prometheus.GaugeOpts{Namespace: "viewport", Name: "sessions", Help: "Sessions that are open now."}, func() float64 {
		m.mu.Lock()
		defer m.mu.Unlock()
		return float64(len(m.sessions))
	})
	version := "missing"
	if m.Missing == nil {
		if v, err := m.Launcher.Version(ctx); err == nil {
			version = v
		}
	}
	info := prometheus.NewGauge(prometheus.GaugeOpts{Namespace: "viewport", Name: "worker_info", Help: "Version of the RDP worker and its IronRDP.",
		ConstLabels: prometheus.Labels{"version": version}})
	info.Set(1)
	x := m.meters
	return []prometheus.Collector{states, info, x.started, x.connected, x.reconnected, x.sent, x.attached, x.failures, x.transfers, x.fileBytes, x.duration}
}
