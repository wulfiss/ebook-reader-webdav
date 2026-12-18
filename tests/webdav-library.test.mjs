import assert from 'node:assert/strict';
import test from 'node:test';
import {
  indexId,
  loadIndex,
  publish,
  retireBook
} from '../apps/web/src/lib/data/storage/webdav-library.ts';

function fixture() {
  let serial = 0;
  const files = new Map();
  return {
    files,
    async optional([id]) {
      const file = files.get(id);
      return file && new Response(file.body, { headers: { ETag: file.tag } });
    },
    async write([id], body, etag) {
      if (files.get(id)?.tag !== etag) throw new Error('HTTP 412');
      const tag = '"' + ++serial + '"';
      files.set(id, { tag, body });
      return this.optional([id]);
    },
    async remove([id], etag) {
      assert.equal(files.get(id)?.tag, etag);
      files.delete(id);
    }
  };
}
test('TTU payloads retain independent logical filenames and Japanese content', async () => {
  const client = fixture();
  const title = '日本語 / #1';
  const id = await indexId(title);
  let index = { title, id, files: [] };
  for (const name of [
    'bookdata_1.zip',
    'progress_1.json',
    'statistics_1.json',
    'cover_1.jpeg',
    'audioBook_1.json',
    'subtitles_1.json'
  ]) {
    const file = await publish(client, index, name, new Blob([title]));
    assert.equal(await (await client.optional([file.id])).text(), title);
    index = await loadIndex(client, id);
  }
  const original = index.files[0].id;
  await publish(client, index, 'bookdata_2.zip', undefined);
  assert.equal(
    (await loadIndex(client, id)).files.find((f) => f.name === 'bookdata_2.zip').id,
    original
  );
  assert.equal(client.files.size, 7);
  const goals = await indexId('');
  await publish(client, { id: goals, title: '', files: [] }, 'ttu-user-goals_1.json', '[]');
  assert.equal((await loadIndex(client, goals)).files.length, 1);
});
test('a stale writer cannot replace a newer bookmark or delete its payload', async () => {
  const client = fixture(),
    title = 'Book',
    id = await indexId(title);
  await publish(client, { id, title, files: [] }, 'progress_1.json', '1');
  const original = await loadIndex(client, id);
  await publish(client, original, 'progress_2.json', '2');
  await assert.rejects(publish(client, original, 'progress_3.json', '3'), /412/);
  const updated = await loadIndex(client, id);
  assert.equal(await (await client.optional([updated.files[0].id])).text(), '2');
  assert.equal(client.files.size, 2);
});
test('index cannot refer to unrelated WebDAV objects', async () => {
  const client = fixture(),
    title = 'Book',
    id = await indexId(title);
  await client.write(
    [id],
    JSON.stringify({ version: 1, title, files: [{ name: 'bookdata_1.zip', id: 'private.txt' }] })
  );
  await assert.rejects(loadIndex(client, id), /Invalid TTU entry/);
});

test('stale removal fails, current removal keeps a reusable marker and only retires payloads', async () => {
  const client = fixture(),
    title = '試験',
    id = await indexId(title);
  await publish(client, { id, title, files: [] }, 'bookdata_1.zip', 'book');
  const old = await loadIndex(client, id);
  await publish(client, old, 'progress_1.json', 'progress');
  await assert.rejects(retireBook(client, old), /412/);
  assert.equal(client.files.size, 3);
  const current = await loadIndex(client, id);
  await retireBook(client, current);
  assert.deepEqual([...client.files.keys()], [id]);
  const marker = await loadIndex(client, id);
  assert.deepEqual(marker.files, []);
  await assert.rejects(publish(client, current, 'progress_2.json', 'old'), /412/);
  await publish(client, marker, 'bookdata_2.zip', 'new');
  await assert.rejects(retireBook(client, current), /412/);
  assert.equal((await loadIndex(client, id)).files[0].name, 'bookdata_2.zip');
});
