"""Run against a local preview with a clean Chromium profile and an in-memory DAV fixture."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
import threading, hashlib, os
from playwright.sync_api import sync_playwright
errors = []
files = {}

def tag(data):
    return '"' + hashlib.sha256(data).hexdigest() + '"'

class DAV(BaseHTTPRequestHandler):

    def reply(self, status, data=b''):
        self.send_response(status)
        self.send_header('Access-Control-Allow-Origin', 'http://127.0.0.1:4188')
        self.send_header('Access-Control-Allow-Headers', 'Authorization, Depth, Content-Type, If-Match, If-None-Match, Destination, Overwrite, Cache-Control, Pragma')
        self.send_header('Access-Control-Allow-Methods', 'PUT,GET,DELETE,PROPFIND,MOVE')
        self.send_header('Access-Control-Expose-Headers', 'ETag')
        self.send_header('ETag', tag(data))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.reply(204)

    def handle_dav(self):
        assert self.headers['Authorization'] == 'Basic dGVzdDpkdW1teQ=='
        data = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        if self.command == 'PROPFIND':
            return self.reply(207, ('<d:multistatus xmlns:d="DAV:">' + ''.join(('<d:response><d:href>' + k + '</d:href></d:response>' for k in files)) + '</d:multistatus>').encode())
        prev = files.get(self.path)
        if self.command == 'GET':
            return self.reply(200, prev) if prev else self.reply(404)
        if self.command == 'MOVE':
            target = urlsplit(self.headers['Destination']).path
            assert self.headers['Overwrite'] == 'F'
            assert target == self.path.rsplit('.', 2)[0]
            if target in files:
                return self.reply(412)
            files[target] = files.pop(self.path)
            return self.reply(201)
        if self.command == 'PUT' and prev is not None and self.headers.get('If-Match') and self.headers.get('If-Match') != tag(prev):
            return self.reply(412)
        if self.command == 'PUT':
            files[self.path] = data
            return self.reply(201, data)
        del files[self.path]
        self.reply(204)
    do_MOVE = do_GET = do_PUT = do_DELETE = do_PROPFIND = handle_dav

    def log_message(self, *args):
        pass
server = ThreadingHTTPServer(('127.0.0.1', 4190), DAV)
threading.Thread(target=server.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.getenv('CHROMIUM_PATH') or None)
    page = b.new_page()
    page.set_default_timeout(10000)
    page.on('pageerror', lambda error: errors.append(error))

    def go(url):
        page.goto('http://127.0.0.1:4188/' + url, wait_until='networkidle')

    def click(s):
        page.get_by_text(s, exact=True).last.click()

    def title(s):
        page.locator('[title="' + s + '"]').first.click()

    def fill(s, v):
        page.get_by_placeholder(s, exact=True).fill(v)

    def setup():
        go('settings')
        click('Data')
        click('Add')
        fill('Name', 'DAV fixture')
        page.locator('select:has(option:text("WebDAV"))').select_option(label='WebDAV')
        fill('WebDAV folder URL', 'http://127.0.0.1:4188/reader-dav/' if os.getenv('TEST_PROXY') else 'http://127.0.0.1:4190/space/')
        fill('WebDAV username', 'test')
        fill('App token', 'dummy')
        click('Test connection')
        page.get_by_text('Connected.', exact=False).wait_for()
        page.locator('#cbx-manager').check()
        fill('Password', 'local-only')
        fill('Confirm Password', 'local-only')
        click('Save')
        page.get_by_text('DAV fixture', exact=True).first.wait_for()
        go('manage')
    try:
        setup()
        page.locator('input[accept*=".txt"]').first.set_input_files(dict(name='試験.txt', mimeType='text/plain', buffer=('日本語の読書テスト。\n' * 300).encode()))
        page.get_by_text('試験', exact=True).first.wait_for()
        click('試験')
        page.wait_for_timeout(900)
        page.keyboard.press('ArrowDown')
        page.wait_for_timeout(400)
        page.get_by_label('Show reader controls').click()
        title('Create Bookmark')
        page.wait_for_timeout(400)
        go('manage')
        title('Enable Book Selection')
        click('試験')
        title('Open Export Menu')
        click('WebDAV')
        page.locator('#bookdata').check()
        page.locator('#bookprogress').check()
        page.locator('#bookstatistic').check()
        click('Start')
        fill('Password', 'local-only')
        click('Confirm')
        page.wait_for_timeout(1600)
        import json
        manifest = json.loads(next((v for k, v in files.items() if k.endswith('.json'))))
        print('EXPORTED', [f['name'] for f in manifest['files']])
        for prefix in ['bookdata_', 'progress_', 'statistics_']:
            assert any((f['name'].startswith(prefix) for f in manifest['files']))
        progress = next((f for f in manifest['files'] if f['name'].startswith('progress_')))
        saved = json.loads(files['/space/' + progress['id']])
        assert saved['exploredCharCount'] > 0
        page = b.new_page(viewport={'width': 1280, 'height': 720})
        page.set_default_timeout(10000)
        page.on('pageerror', lambda error: errors.append(error))
        setup()
        title('Select Storage Source')
        click('WebDAV')
        fill('Password', 'local-only')
        click('Confirm')
        page.get_by_text('試験', exact=True).first.wait_for()
        title('Enable Book Selection')
        click('試験')
        title('Open Export Menu')
        click('Browser DB')
        page.locator('#bookdata').check()
        page.locator('#bookprogress').check()
        page.locator('#bookstatistic').check()
        click('Start')
        page.wait_for_timeout(1600)
        go('manage')
        if page.get_by_placeholder('Password', exact=True).count():
            fill('Password', 'local-only')
            click('Confirm')
        title('Select Storage Source')
        click('Browser')
        click('試験')
        page.wait_for_timeout(1200)
        assert '日本語の読書テスト' in page.locator('body').inner_text()
        page.get_by_label('Show reader controls').click()
        bookmarks = page.evaluate("async()=>{const out=[];for(const info of await indexedDB.databases()){const db=await new Promise(r=>{const q=indexedDB.open(info.name);q.onsuccess=()=>r(q.result)});if(db.objectStoreNames.contains('bookmark')){out.push(await new Promise(r=>{const q=db.transaction('bookmark').objectStore('bookmark').getAll();q.onsuccess=()=>r(q.result)}))}}return out}")
        assert bookmarks[0][0]['exploredCharCount'] == saved['exploredCharCount']
        page.locator('[title="Return to Bookmark"]').wait_for()
        print('ROUND TRIP OK')
        page.evaluate('async()=>{await navigator.serviceWorker.ready}')
        page.context.set_offline(True)
        page.reload(wait_until='networkidle')
        assert '日本語の読書テスト' in page.locator('body').inner_text()
        assert str(saved['exploredCharCount']) + ' / 2700' in page.locator('body').inner_text()
        assert not errors, errors
        print('OFFLINE OK')
    finally:
        b.close()
        server.shutdown()
