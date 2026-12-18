import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createWebDavClient } from '../apps/web/src/lib/data/storage/webdav-client.ts';

test('refuses unsafe endpoint and credentials', () => {
  for (const url of [
    'http://cloud.example/',
    'https://a:b@cloud.example/',
    'https://cloud.example/?token=x'
  ]) {
    assert.throws(() => createWebDavClient(url, 'test', 'secret'));
  }
  assert.throws(() => createWebDavClient('https://cloud.example/', 'a:b', 'secret'));
});

test('WebDAV folder requests, conditional writes and redirects', async (t) => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    calls.push({ url: req.url, method: req.method, headers: req.headers, data });
    if (req.url.endsWith('/redirect')) return res.writeHead(302, { Location: '/leaked' }).end();
    if (req.method === 'PROPFIND') return res.writeHead(207).end('<multistatus xmlns="DAV:"/>');
    if (req.method === 'GET') return res.writeHead(200, { ETag: '"1"' }).end('日本語');
    if (req.headers['if-match'] === '"0"') return res.writeHead(412).end();
    res.writeHead(201).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const root = '/dav/spaces/a!b/Reader%20Files/';
  const client = createWebDavClient(
    'http://127.0.0.1:' + server.address().port + root,
    'test',
    'dummy'
  );
  assert.equal((await client.list()).status, 207);
  assert.equal(calls[0].url, root);
  assert.equal(calls[0].headers.depth, '1');
  assert.equal(
    calls[0].headers.authorization,
    'Basic ' + Buffer.from('test:dummy').toString('base64')
  );
  assert.match(calls[0].data, /getetag/);
  const file = ['本 #1.epub'];
  const body = new Blob(['日本語']);
  await client.write(file, body);
  assert.equal(calls[1].url, root + encodeURIComponent(file[0]));
  assert.equal(calls[1].headers['if-none-match'], '*');
  assert.equal(calls[1].data, '日本語');
  const response = await client.read(file);
  assert.equal(await response.text(), '日本語');
  await client.write(file, body, response.headers.get('etag'));
  assert.equal(calls[3].headers['if-match'], '"1"');
  await assert.rejects(client.write(file, body, '"0"'), /412/);
  await assert.rejects(client.read(['redirect']));
  for (const name of ['..', 'x/y', 'x\\y', '']) await assert.rejects(client.read([name]));
  await assert.rejects(client.write([], body));
  await assert.rejects(client.write(file, body, '*'));
  assert.equal(calls.length, 6);
});
