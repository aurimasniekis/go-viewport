# Integrations

| | What for | On by default |
| - | -------- | ------------- |
| [MCP](mcp.md) | assistants find connections and see what is open | no |
| [Pulse](pulse.md) | events for other services | no |
| Webhooks | the same events by HTTP, signed | no |
| [Terraform](terralink.md) | the library as code | yes |
| Metrics | Prometheus, at `/metrics` | yes |

What is off does not exist: its addresses answer 404 and its permissions cannot be
given. Turn one on with `VIEWPORT_FEATURES_<NAME>=true`.

None of them can see or control a desktop, and none gets a password, clipboard
text, a key press, or the contents of a file.

## Metrics

| Metric | |
| ------ | - |
| `viewport_sessions`, `viewport_websockets` | open sessions, attached browsers |
| `viewport_sessions_started_total`, `…_connected_total`, `…_reconnected_total` | |
| `viewport_rdp_failures_total{class}` | failures by kind |
| `viewport_session_duration_seconds` | histogram |
| `viewport_websocket_sent_bytes_total` | |
| `viewport_transfers_total{direction,state}`, `viewport_transfer_bytes_total{direction}` | |
| `viewport_worker_info{version}` | version of the worker and IronRDP |

No metric has the name of a person or a machine.
