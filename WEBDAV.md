# TTU Reader with WebDAV

Use a new, empty folder for the first test. The reader stores its own copy of each imported book, metadata and progress. It does not browse a directory of raw EPUBs. Keep your original files and a separate backup. Your old reader and this deployment have separate browser storage. Export from the old reader before switching origins.

## Run on a server

From a fresh checkout of the fork:

```bash
git clone --single-branch --branch feature/webdav https://github.com/wulfiss/ebook-reader-webdav.git
cd ebook-reader-webdav
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:9010/manage >/dev/null
```

The service binds only to loopback. Set READER_PORT to change the port. Use an authenticated HTTPS reverse proxy or Tailscale Serve for remote devices. Keep the reader at the root of a dedicated hostname and use the same URL every time. HTTPS or localhost is required for Web Crypto and offline use. For a containerized reverse proxy, use a shared Docker network and the internal service address instead of the host loopback address.

## Connect OpenCloud

1. In OpenCloud, create a dedicated folder. Copy its WebDAV URL from the folder information panel. Create a separate app token for each device. Use an account with limited permissions where possible.
2. Optionally run `python3 scripts/check-webdav.py` on the server to test the direct HTTPS endpoint. The token is entered locally. A redirect to interactive login usually means an access gateway or an incorrect URL. Do not disable authentication.
3. Open **Settings → Data → Storage Sources → Add**. Select WebDAV and enter a name, folder URL, username and app token. Select **Is Source Default**. Test the connection, choose a separate local encryption password, confirm it and save.
4. Import a disposable book in Browser storage. Open it, turn a page and create a bookmark. In the manager, select the book and choose **Export → WebDAV**. Include Book Data, Bookmark and Statistics. Unlock the source when prompted.
5. On a second device, add the same folder. Select WebDAV in the storage menu, select the book, export to Browser DB, then open the local copy. Check the bookmark and try an offline reload. Only after this succeeds, set **Is Sync Target** and select **All** under automatic import/export if desired. Concurrent edits can conflict. Refresh and review before retrying HTTP 412.

The local password encrypts credentials in IndexedDB. The unlocked connection can be reused in the current tab. Close the tab to end that session. Remote books and metadata are readable by anyone with folder access. The connection test checks listing only. The server must support GET, PROPFIND, PUT, MOVE with Overwrite F, strong ETags and If-Match on PUT. DELETE is used for best-effort cleanup of unique temporary files and retired immutable payloads. Test in a disposable folder with `python3 scripts/check-webdav-move.py`. A stale DELETE returning 204 means the server ignores that precondition. The reader never deletes a shared index. Check that concurrent MOVE produces one 201 and one 412 (or 423), and duplicate MOVE returns 412. For direct cross-origin requests, allow the exact reader origin, the required methods, Authorization, Depth, Destination, Overwrite, Content-Type, If-Match and If-None-Match, and expose ETag. OPTIONS must work without an interactive login.

## Optional same-origin proxy

If browser CORS blocks direct access, copy `webdav.inc.example` to `webdav.inc` in the repository root. Replace both occurrences of the example HTTPS destination with the fixed, URL-encoded folder URL ending in a slash. Use a trusted certificate and a hostname reachable from Nginx. Encode a literal dollar sign in a Space ID as `%24`. Never put a token in the file. Upgrade the proxy and all clients together. Older clients cannot safely publish or remove shared indexes on servers that ignore conditional creation or deletion. Use a dedicated hostname for the reader and protect it before enabling this option.

```bash
docker compose -f docker-compose.yml -f compose.webdav.yml config --quiet
docker compose -f docker-compose.yml -f compose.webdav.yml up -d --build
docker compose -f docker-compose.yml -f compose.webdav.yml exec ebook-reader nginx -t
```

Enter `https://YOUR-READER-HOST/reader-dav/` in the reader. The proxy forwards the reader's Basic authorization to the fixed destination. It drops cookies and other incoming headers. It cannot complete an interactive Cloudflare Access or OIDC login on the upstream connection. Use a private HTTPS route to OpenCloud that accepts its app token. The proxy caps requests at 512 MiB. The upstream, tunnel or browser may impose lower limits.

## Storage and recovery

Each book has a title-derived index named ttu-v1-<sha256>.json. Identical titles share one index. Reading goals use ttu-goals-v1.json. Indexes refer to separate versioned binary objects. A write uploads its payload first. To create an index the reader uploads a temporary file and moves it into place with Overwrite F. Further updates require the current ETag. The proxy derives Destination from the configured folder and the validated temporary filename. It ignores the incoming Destination. A stale update should fail on servers enforcing the conditional headers. Failures, missing response ETags and interrupted cleanup may leave unreferenced files. Back up and restore the entire folder together. Avoid manual cleanup while any device is writing. Removing a remote book conditionally replaces its index with an empty file list and attempts to delete only the retired payloads. The small index still contains the title and a revision ID. It is hidden from the library and reused if you add the book again. This is not secure erasure. This is not a two-way deletion mirror.

Stop the service with `docker compose down`. When using the proxy, include both Compose files as above. Stopping the service leaves the OpenCloud folder and browser storage intact.

## Development

Use Node 24 and pnpm 11.25.0 from the repository root.

```bash
pnpm install --frozen-lockfile --ignore-scripts
node --test tests/*.test.mjs
cd apps/web
pnpm exec svelte-kit sync
pnpm check
pnpm build
pnpm preview --host 127.0.0.1 --port 4188
```

For the browser regression test, leave the preview running. From the repository root run `python3 tests/webdav-browser.py` with Python Playwright and its Chromium browser installed. The script starts an in-memory WebDAV fixture on loopback port 4190. It transfers a Japanese book between independent browser profiles and verifies a nonzero bookmark after an offline reload. To exercise the Nginx template instead, run a local test server at 127.0.0.1:4188 with the proxy pointing at http://127.0.0.1:4190/space/ and set TEST_PROXY=1. Never point the browser fixture at a live account.
