/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */
import type { createWebDavClient } from './webdav-client';

type Client = ReturnType<typeof createWebDavClient>;
export type Entry = { id: string; name: string; etag?: string };
export type Index = { id: string; title: string; files: Entry[]; etag?: string };

export async function indexId(title: string) {
  if (!title) return 'ttu-goals-v1.json';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(title));
  return (
    'ttu-v1-' +
    Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('') +
    '.json'
  );
}

function slot(name: string) {
  const match =
    /^(bookdata|cover|progress|statistics|audioBook|subtitles|ttu-user-goals)_[^/\\\r\n]+$/.exec(
      name
    );
  if (!match) throw new Error('Invalid TTU filename');
  return match[1];
}

function strongTag(response: Response) {
  const tag = response.headers.get('etag');
  if (!tag || !/^"[^"\r\n]*"$/.test(tag))
    throw new Error('WebDAV requires a strong ETag. Check CORS exposed headers.');
  return tag;
}

export async function loadIndex(
  client: Client,
  id: string,
  signal?: AbortSignal
): Promise<Index | undefined> {
  const response = await client.optional([id], signal);
  if (!response) return;
  const etag = strongTag(response);
  const { title, files, version } = await response.json();
  if (
    version !== 1 ||
    typeof title !== 'string' ||
    (await indexId(title)) !== id ||
    !Array.isArray(files)
  )
    throw new Error('Invalid TTU index');
  const seen = new Set<string>();
  for (const file of files) {
    const kind = slot(file.name);
    if (
      seen.has(kind) ||
      (kind === 'ttu-user-goals') !== !title ||
      typeof file.id !== 'string' ||
      !file.id.startsWith(id + '.') ||
      !/^[0-9a-f-]{36}\.bin$/.test(file.id.slice(id.length + 1))
    )
      throw new Error('Invalid TTU entry');
    seen.add(kind);
  }
  return { id, title, files, etag };
}

// Publish a new immutable payload before replacing its pointer. A stale writer
// cannot change the live index. Only clean up payloads after a confirmed update.
export async function publish(
  client: Client,
  index: Index,
  name: string,
  data: Blob | string | undefined,
  signal?: AbortSignal
) {
  const kind = slot(name);
  const previous = index.files.find((f) => slot(f.name) === kind);
  let next: Entry;
  if (data === undefined) {
    if (!previous) throw new Error('Missing TTU payload');
    next = { ...previous, name };
  } else {
    const id = index.id + '.' + crypto.randomUUID() + '.bin';
    const response = await client.write(
      [id],
      typeof data === 'string' ? new Blob([data], { type: 'application/json' }) : data,
      undefined,
      signal
    );
    next = { id, name, etag: response.headers.get('etag') || undefined };
  }
  const files = [...index.files.filter((f) => f !== previous), next];
  const body = new Blob(
    [JSON.stringify({ version: 1, revision: crypto.randomUUID(), title: index.title, files })],
    {
      type: 'application/json'
    }
  );
  try {
    await client.write([index.id], body, index.etag, signal);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('HTTP 412') &&
      next.id !== previous?.id &&
      next.etag
    ) {
      await client.remove([next.id], next.etag).catch(() => {});
    }
    throw error;
  }
  if (previous?.etag && previous.id !== next.id)
    await client.remove([previous.id], previous.etag).catch(() => {});
  return next;
}

// An empty index preserves the ETag needed to safely recreate a removed title.
// OpenCloud may ignore If-Match on DELETE, so never delete a shared name.
export async function retireBook(client: Client, index: Index, signal?: AbortSignal) {
  if (!index.etag || !index.title || index.id !== (await indexId(index.title))) {
    throw new Error('Refresh the WebDAV library before deleting');
  }
  const marker = new Blob(
    [
      JSON.stringify({
        version: 1,
        revision: crypto.randomUUID(),
        title: index.title,
        files: []
      })
    ],
    { type: 'application/json' }
  );
  await client.write([index.id], marker, index.etag, signal);
  for (const file of index.files) {
    if (file.etag) await client.remove([file.id], file.etag).catch(() => {});
  }
}
