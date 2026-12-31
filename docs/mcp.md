# MCP

`POST /mcp` offers the API as tools, for assistants such as Claude. It takes API
tokens only, never the cookie of a browser. A token sees the tools that its
permissions allow, and Settings → MCP can turn off single tools or all that
change something.

| To | Tool |
| -- | ---- |
| list, filter and search connections | `list_connections` with `q`, `tag`, `folder_id`, `favorites` |
| read one | `get_connection` |
| folders, favorites, profiles | `list_folders`, `list_favorites`, `list_connection_profiles` |
| see whether you have a session there | `get_connection_status` |
| your open sessions | `list_my_sessions`, `get_session_status` |
| earlier sessions | `get_connection_history` |
| a link that a person opens | `get_connection_url` |

There is no separate tool for searching; `list_connections` with `q` does it.

An assistant cannot start a session, attach to one, see the picture, type, read
the clipboard or fetch a file. It can end one, with a token that may.
