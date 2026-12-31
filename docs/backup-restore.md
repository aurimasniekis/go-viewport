# Backup and restore

Two things have to be kept, best in different places:

1. **The database**: `viewport backup` writes a consistent copy to
   `<data directory>/backups`, also while the server runs, and removes old copies.
   Copying the file of the database by hand can give a broken copy.
2. **The master key**: `master.key` in the data directory, unless you configured
   one. Without it saved passwords cannot be read.

```sh
docker compose exec viewport viewport backup
```

## Restoring

1. Stop the server.
2. Put the copy in the data directory as `viewport.db`, and remove
   `viewport.db-wal` and `viewport.db-shm`.
3. Put the master key back.
4. Start the server. It brings an older database up to date.

Files on their way between browser and machine are not in the backup, and open
sessions end with the server.
