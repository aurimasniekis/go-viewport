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
- The history keeps name, size and result for 30 days, never the contents.
- ViewPort does not look for viruses.

xrdp needs FUSE for files, see [Troubleshooting](troubleshooting.md).
