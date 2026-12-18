"""Probe WebDAV no-overwrite MOVE and conditional DELETE using disposable files."""
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from getpass import getpass
from http.client import HTTPSConnection
from secrets import token_hex
from threading import Barrier
from urllib.parse import urlsplit
import re
import sys


def probe(folder, user, token, connect=HTTPSConnection):
    url = urlsplit(folder)
    if (url.scheme != 'https' or not url.hostname or url.username is not None
            or url.query or url.fragment or not url.path.strip('/') or not token
            or not user or ':' in user):
        raise SystemExit('Expected HTTPS folder URL, username and app token.')
    base = url.path.rstrip('/') + '/'
    auth = 'Basic ' + b64encode(f'{user}:{token}'.encode()).decode()
    prefix = 'ttu-probe-' + token_hex(16)
    print('Disposable file prefix:', prefix)
    contents = {key: token_hex(24).encode() for key in ('a', 'b')}
    names = {key: base + prefix + '-' + key + '.bin' for key in ('a', 'b', 'target')}

    def request(method, key, body=None, **headers):
        c = connect(url.hostname, url.port, timeout=30)
        try:
            c.request(method, names[key], body, {'Authorization': auth, **headers})
            response = c.getresponse()
            return response.status, response.read(4096), response.getheader('ETag')
        finally:
            c.close()

    def move(key):
        return request('MOVE', key, Destination='https://' + url.netloc + names['target'],
                       Overwrite='F')[0]

    def require(ok, message):
        if not ok:
            raise RuntimeError(message)

    def read(key):
        status, data, tag = request('GET', key)
        if status == 404:
            return None, None
        require(status == 200 and data in contents.values()
                and re.fullmatch(r'"[^"\r\n]+"', tag or ''), f'Unexpected {key} GET {status} or ETag')
        return data, tag

    for key in names:
        status = request('GET', key)[0]
        require(status == 404, f'Preflight {key} GET {status}, expected 404')
    try:
        for key, body in contents.items():
            status = request('PUT', key, body, **{'If-None-Match': '*'})[0]
            require(status == 201 and read(key)[0] == body, f'Setup {key} PUT {status}')
        gate = Barrier(2, timeout=10)

        def race(key):
            gate.wait()
            return move(key)

        with ThreadPoolExecutor(max_workers=2) as pool:
            codes = list(pool.map(race, contents))
        print('Concurrent MOVE:', *codes)
        require(sorted(codes) in ([201, 412], [201, 423]), 'Expected one creation and one rejection')
        winner, loser = ('a', 'b') if codes[0] == 201 else ('b', 'a')
        target = read('target')
        require(target[0] == contents[winner] and read(winner)[0] is None
                and read(loser)[0] == contents[loser], 'Unexpected files after race')
        status = move(loser)
        print('Duplicate MOVE:', status)
        require(status == 412 and read('target') == target and read(loser)[0] == contents[loser],
                'Duplicate MOVE protection failed')
        status = request('DELETE', 'target', **{'If-Match': '"wrong-version"'})[0]
        print('Stale DELETE:', status)
        require(status == 412 and read('target') == target, 'Conditional DELETE failed')
    finally:
        remaining = []
        for key in names:
            try:
                data, tag = read(key)
                if data is not None:
                    request('DELETE', key, **{'If-Match': tag})
                if read(key)[0] is not None:
                    remaining.append(key)
            except Exception:
                remaining.append(key)
        print('Cleanup:', 'check manually ' + str(remaining) if remaining else 'OK')
        require(not remaining, 'Incomplete cleanup')
    print('PASS: no-overwrite MOVE and conditional DELETE')


if __name__ == '__main__':
    folder = sys.argv[1] if len(sys.argv) > 1 else input('HTTPS folder URL: ').strip()
    user = sys.argv[2] if len(sys.argv) > 2 else input('Username: ').strip()
    try:
        probe(folder, user, getpass('App token (hidden): '))
    except (RuntimeError, OSError) as exc:
        raise SystemExit(str(exc))
