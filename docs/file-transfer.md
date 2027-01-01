# Files

Files travel through the clipboard of the remote desktop, so nothing has to be
installed there.

- **To the machine**: drop files on the desktop, paste them or choose them in the
  Files panel. When they are "Ready to paste", paste them in a folder there.
  Until then they are on the ViewPort server only.
- **From the machine**: copy files there. They appear in the panel with a button
  for each to save.

| Limit | Default |
| ----- | ------- |
| One file | 1 GiB |
| Uploaded files a session may hold | 5 GiB |
| Downloads of a session at once | 2 |
| Files at once | 200 |

- Files go through in pieces, so their size does not matter for memory.
- Uploads are kept in a directory of the session until the machine has fetched
  them and copied something else, or the session ends. Downloads are passed on
  and never stored.
- Folders are not supported. Pack them first.
- Names lose what is not allowed in Windows, and invisible characters that make a
  name look like another.
- Downloads are always saved, never opened in the page.
- In an app on the Home Screen of an iPhone or iPad, a normal download can leave
  the app on a screen with no way back. There, a file from the machine is loaded
  in the app first. Then "Share" hands it to the share sheet. The app holds the
  file in memory, so it saves at most 100 MiB. For a larger one, open ViewPort in
  Safari.
- The same holds there for **Save as an .rdp file** and **Export as JSON** or
  **YAML** in the library. A web app in the Dock of a Mac downloads as a browser
  does.
- The history keeps name, size and result for 30 days, never the contents.
- ViewPort does not look for viruses.

xrdp needs FUSE for files, see [Troubleshooting](troubleshooting.md).
