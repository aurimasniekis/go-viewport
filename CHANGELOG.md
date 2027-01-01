# Changelog

This project follows [Semantic Versioning](https://semver.org).

## Unreleased

- The page of a connection no longer drops what you typed when the connection is
  changed meanwhile. It asks whether to keep your changes on top of the new
  version or to use the new version, and names what both changed. Saving again
  right after a save is no longer refused when the page is slow to load the
  connection again
- On a phone, Cancel and Save of a connection are no longer hidden behind the tab
  bar, and a field that you reach with Tab no longer stays behind them
- The page of a connection lists all your open sessions on it when there are
  several, each with its time, user and state, and you choose the one to go back to.
  Before, it offered only one of them
- **Apps**: ViewPort and each connection can be installed as an app, with an icon of
  its own. On an iPhone or iPad, tap Share, then Add to Home Screen. An app of a
  connection goes back to its open session and takes it over, and stays with its
  connection. The library opens outside of it. In an app on an iPhone or iPad,
  files that you save go through the share sheet, at most 100 MiB
- Changing the order of favorites twice in a row keeps both changes, and a change
  that fails says so
- API: `position` of a favorite is its place among the favorites you see, from 1,
  so it no longer tells that there is one you may not see
- In the library, a tap right after typing in the search is no longer lost when the
  next page is slow to load, and going back during that time no longer leaves the
  list unfiltered
- A session or a new connection that is ready only after you left its page no longer
  pulls you back. Such a session is ended, and you are told, unless you went to it
  meanwhile or another window shows it. One that the server cannot be asked about
  is not ended, and you are told that too
- Favorites added or removed at nearly the same time no longer undo each other, and
  one that is archived or that you may not see for a while is kept in its place,
  also when you change the order
- API: `PUT /favorites` only puts favorites in order and adds to them. It no longer
  takes out those it does not name; use `DELETE /connections/{id}/favorite`
- API: `GET /api/v1/export` is sent as an attachment, so a browser that opens it saves
  a file
- Sound also uses the channels that Windows asks for, and the older codecs of a
  machine that offers no PCM. A tap starts it on a phone, and an iPhone plays it with its
  switch on silent. The statistics have a line for sound that says what is in the way

## 0.1.1 - 2027-01-01

Saving works behind a proxy that compresses answers, such as Nginx with gzip, Caddy with `encode` or Cloudflare. Such a proxy rewrites the entity tag, and every save was refused as if somebody else had changed the thing. This holds for everything that is edited, also through the API.

## 0.1.0 - 2027-01-01

The first release: remote desktops over RDP in the browser, from your own server.

- **Library** of connections with folders, tags, favorites, profiles, Quick connect
  and import of `.rdp` files
- **Several addresses** for one machine, such as cable and Wi-Fi: when the first cannot
  be reached, the next one is tried, also when a broken line is mended
- **Desktop** that follows the size of the window and comes back after a reload or a
  broken line, several in one window
- **Picture** that adapts to the line; H.264 of the machine goes to the browser as it
  is when the browser can decode it
- **Clipboard, files and sound**, each of which can be turned off
- **Phones and tablets** with a touchpad mode, pinch to zoom and a bar of extra keys
- **Credentials** that are shared without being shown, or remembered for yourself
- **Rules** for machines, certificates and what a session may do; two-factor sign-in,
  OpenID Connect, roles and an audit log
- **For other systems**: API, MCP, webhooks, Pulse, Prometheus and Terraform through
  TerraLink
