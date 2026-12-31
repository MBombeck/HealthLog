# Document folders: Google Drive and a folder on the server

HealthLog can read a folder on a schedule and import what lands in it. There
are two kinds:

- a **Google Drive folder**, shared with a Google service account. The
  account sees that one folder and nothing else in the Drive; there is no
  consent screen and no token that expires after a week;
- a **folder on this server**, for anything that already syncs files onto
  the server (rclone, Syncthing, a Nextcloud client).

Both are read only. HealthLog never writes to, renames or deletes anything in
the folder. Both are set up under **Settings > Integrations > Document
archives**, and both need Documents switched on.

## What is read, and when

- Every six hours, and at once after a new folder or key is saved or
  **Read now** is pressed.
- Only the files directly in the folder. Subfolders are not walked.
- PDFs and images (`.pdf`, `.jpg`, `.jpeg`, `.png`, `.webp`, `.heic`,
  `.heif`, `.tif`, `.tiff`). The name only decides whether a file is
  downloaded; the vault checks the bytes, as it does for an upload, and holds
  each file to the per-file cap and the storage quota.
- A Health Connect export, the ZIP that Health Connect's scheduled export
  writes, goes to the Health Connect import instead, up to 1 GB. Its name does
  not matter (`Health Connect (1).zip`, a date in it, another language):
  HealthLog looks into every ZIP in the folder and takes the one that holds
  `health_connect_export.db`. On the server the name has to end in `.zip`. Any
  other ZIP is left alone and not opened again until it changes; at most 25
  unknown ones are looked into per read. A ZIP that Drive will not hand out,
  or an export that cannot be read or is over 1 GB, is reported once and then
  left alone too. If downloads were switched off for it and are allowed again,
  upload the file to Drive again: as a new file it is read.
- Of several exports in the folder only the one changed last is imported,
  because each holds everything the phone's Health Connect has. An export
  older than the last one imported is never read. "Changed" is the date the
  folder shows: a copy of an old export made today counts as today's, and its
  older values stand until the next real export. Two phones that export into
  the same folder are therefore not both read; give each its own way in.
- The card counts a found export as one new file. Its import then runs in the
  background, and its result is shown under **Settings > Export & import**.
  While another import is running the card says that more will follow, and the
  export is tried again an hour later.
- At most 25 new documents a read, and 100 an hour per account across both
  folders. A folder with more is read again an hour later until it is done.
- Imported documents are not read by AI on arrival. Their text is indexed
  locally for search; reading one with AI, or reading its lab values, is a
  choice made on the document.

## Duplicates and deletions

- A document is keyed by where it sits and what it holds: the Drive file id
  and Drive's checksum, or the file's path and its SHA-256 on the server. A
  file already imported is not downloaded again.
- A file with the same content as a document already in the vault (a copy,
  a renamed file) is not stored a second time.
- A file whose content changes is imported again as a new document; the
  earlier one stays.
- Deleting an imported document in HealthLog sticks: the next read skips the
  file, also after the document has left Recently deleted.
- Deleting or moving a file in the folder changes nothing in HealthLog.

## Google Drive

You need a Google Cloud project with the **Google Drive API** enabled, a
service account in it, and a JSON key for that account.

1. In the Google Cloud console, open (or create) a project and enable the
   **Google Drive API** under **APIs & Services > Library**.
2. Under **IAM & Admin > Service Accounts**, create a service account. It
   needs no role.
3. On the service account, open **Keys > Add key > Create new key > JSON**.
   The browser downloads the key file.
4. In Google Drive, share the folder with the service account's address
   (`name@project.iam.gserviceaccount.com`) as **Viewer**.
5. In HealthLog, paste the folder's link (or its id), choose the key file,
   and save. HealthLog checks the folder with the key before it stores
   anything and names the problem if there is one: the key was refused, the
   Drive API is off in the key's project, or the folder is not shared.

The key is stored encrypted and never shown again; the card shows only the
service account's address. Only the account's address, the key id and the
private key are kept. The token endpoint is fixed
(`https://oauth2.googleapis.com/token`) whatever the key file says, and the
access token asks for read-only Drive access. Removing the folder in Settings
deletes the key; delete it in the Google Cloud console as well if you no
longer need it.

Requests go to `oauth2.googleapis.com` and `www.googleapis.com` only, through
the same outbound path as every other integration: no redirects, a timeout on
every call, a size cap on every answer. When Google answers 429 or 5xx the
request is retried with a growing wait (honouring `Retry-After`), and a folder
that keeps failing backs off from thirty minutes up to a day.

A backup carries the folder and the service account's address, not the key.
Restored onto the same server for the same folder, the stored key stays;
restored elsewhere, the card asks for the key again.

## A folder on this server

The operator names one directory inside the container, and an administrator
picks a folder at or below it for their own account.

```env
DOCUMENT_FOLDER_ROOT=/srv/healthlog-inbox
```

Mount the host folder there, read-only, in `docker-compose.yml`:

```yaml
volumes:
  - /srv/healthlog-inbox:/srv/healthlog-inbox:ro
```

The container runs as user 1001, so the folder and its files must be readable
for that user (`chmod o+rx` on the folder, `o+r` on the files). A folder it may
not open is refused when you choose it.

The variable is on the compose whitelist, so setting it in `.env` is enough;
restart the app container afterwards. Unset, or not an absolute path, the
server folder card stays hidden and the routes answer 404.

Paths are resolved on real paths. The chosen folder must be the root or lie
inside it, and every file is resolved again before it is read: a symlink that
leads out of the root is skipped, never followed. Only an administrator can
set a server folder, because the folder is part of the server's own file
system.

## Rclone and WebDAV

Before 1.51 the way to bring a Drive folder in was an rclone container serving
it over WebDAV ([guide](google-drive-webdav.md)). That still works for the
Health Connect export, but the Drive folder source above needs no extra
container.
