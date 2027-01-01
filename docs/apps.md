# Apps

ViewPort and each connection can be installed as an app. It gets an icon of its
own on the Home Screen of a phone, in the Dock of a Mac, or among the apps of
Chrome and Edge. An app opens without the address bar of the browser.

## Install

- A connection: **Install as an app** in its menu.
- ViewPort: **Settings → Remote desktop → Install ViewPort**.

Where the browser lets the page install the app, the page has an **Install**
button. Otherwise it says what to do in your browser.

### iPhone and iPad

Use Safari, and open the page first.

1. Tap **Share**. On an iPhone it is at the bottom of the screen. If you do not
   see it, tap the Page Menu button first.
2. If you see **View More**, tap it. On an iPad you need this.
3. Scroll down and tap **Add to Home Screen**. If it is not there, tap **Edit
   Actions** at the end of the list and add it.
4. If **Open as Web App** is shown, turn it on. Then tap **Add**.

In Chrome on an iPhone or iPad, tap Share at the right of the address bar. If
you see View More, tap it. Then tap Add to Home Screen. If it is not there, open
the page in Safari.

An app on an iPhone or iPad signs in on its own, apart from Safari: signing in
in Safari does not sign in the app. Files from the machine go through the share
sheet, at most 100 MiB. See [Files](file-transfer.md).

### Android

In Chrome: tap **More** at the right of the address bar, then **Install and
create shortcut**, then **Install**.

Chrome sends the name of the app to Google to make it. The install page says so.

If you want both ViewPort and connections on Android, install the connections
first. If Chrome offers to open ViewPort instead of a connection, remove the
ViewPort app, install that connection, then install ViewPort again.

In Firefox: open the menu, tap **More**, then **Add app to Home screen**.
Firefox makes the app on the phone itself.

### Computers

In Chrome, Edge and other Chromium browsers, the browser menu can install this
page as an app. In Safari on a Mac with macOS 14 or later, choose **File → Add to
Dock**.

## What an app does

An app of a connection:

- goes straight back to its one open session and takes it over. If several are
  open, it lists them, each with the time it was opened, the user on the machine
  and its state. Choose one to go back to it, or tap **Open another one** to
  start a new one. If none is open, it connects as the page of the connection
  does: at once with a saved password, otherwise it asks for the password.
- stays with its connection. Closing a session leads back to the connection, not
  to the library.
- opens the library outside the app, in a window of the browser.

The app of the library opens a connection inside the app. If that connection has
a session open, the page asks what to do. It does not take the session over.

## Names and icons

An iPhone or iPad keeps the name and the icon from the day you installed the
app, also when the connection is renamed later. Chrome may offer you the new
name or icon, and you can accept it.

The icon shows the initials of the name, in white on a colour that comes from the
connection. Two connections can have the same initials: Web 11 and Web 111 both
show W11. The name tells them apart. If the font does not have the letters of a
name, the icon shows the ViewPort mark instead.

## Who may install, and HTTPS

Whoever may connect to a connection may install its app. An app gives no rights.
It signs in as you do, and the server checks every request as it does in any
browser.

Installing needs HTTPS: Chrome offers no install from an address without it,
except on localhost. See [Reverse proxy](reverse-proxy.md).
