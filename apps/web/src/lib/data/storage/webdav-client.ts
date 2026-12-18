/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

// Paths are decoded names relative to the configured Space or folder.
export function createWebDavClient(endpoint: string, username: string, token: string) {
  const root = new URL(endpoint);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(root.hostname);
  if (root.protocol !== 'https:' && !(local && root.protocol === 'http:')) {
    throw new Error('Use HTTPS for WebDAV');
  }
  if (
    root.username ||
    root.password ||
    root.search ||
    root.hash ||
    !username ||
    username.includes(':') ||
    !token
  ) {
    throw new Error('Invalid WebDAV settings');
  }
  if (!root.pathname.endsWith('/')) root.pathname += '/';
  const bytes = new TextEncoder().encode(username + ':' + token);
  const authorization = 'Basic ' + btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

  async function request(method: string, path: string[], options: RequestInit, statuses: number[]) {
    if (path.some((name) => !name || name === '.' || name === '..' || /[/\\]/.test(name))) {
      throw new Error('Invalid WebDAV path segment');
    }
    const url = new URL(root);
    url.pathname += path.map(encodeURIComponent).join('/');
    if (method === 'PROPFIND' && path.length) url.pathname += '/';
    const headers = new Headers(options.headers);
    headers.set('Authorization', authorization);
    const result = await fetch(url, {
      ...options,
      method,
      headers,
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    });
    if (!statuses.includes(result.status)) {
      throw new Error('WebDAV ' + method + ' failed (HTTP ' + result.status + ')');
    }
    return result;
  }

  async function remove(path: string[], etag: string, signal?: AbortSignal) {
    if (
      path.length !== 1 ||
      !/\.[0-9a-f-]{36}\.(bin|tmp)$/.test(path[0]) ||
      !/^"[^"\r\n]*"$/.test(etag)
    )
      throw new Error('Missing strong WebDAV ETag');
    await request('DELETE', path, { signal, headers: { 'If-Match': etag } }, [200, 204]);
  }

  return {
    remove,
    async indexes(signal?: AbortSignal) {
      const response = await this.list([], signal);
      const xml = new DOMParser().parseFromString(await response.text(), 'application/xml');
      if (
        xml.documentElement.namespaceURI !== 'DAV:' ||
        xml.documentElement.localName !== 'multistatus'
      ) {
        throw new Error('Expected a WebDAV multistatus document');
      }
      const names = new Set<string>();
      for (const item of xml.getElementsByTagNameNS('DAV:', 'response')) {
        const href = item.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent;
        if (!href) continue;
        // Only use a validated basename. Never follow server-provided URLs with credentials.
        const name = decodeURIComponent(new URL(href, root).pathname.split('/').pop() || '');
        if (/^ttu-v1-[a-f0-9]{64}\.json$/.test(name)) names.add(name);
      }
      return [...names];
    },
    async optional(path: string[], signal?: AbortSignal) {
      const response = await request('GET', path, { signal }, [200, 404]);
      return response.status === 404 ? undefined : response;
    },
    // Return the raw multistatus response for the storage adapter to parse.
    list(path: string[] = [], signal?: AbortSignal) {
      return request(
        'PROPFIND',
        path,
        {
          signal,
          headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
          body: '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/><d:getlastmodified/><d:getcontentlength/></d:prop></d:propfind>'
        },
        [207]
      );
    },
    read(path: string[], signal?: AbortSignal) {
      return request('GET', path, { signal }, [200]);
    },
    async write(path: string[], body: Blob, etag?: string, signal?: AbortSignal) {
      if (!path.length || (etag !== undefined && !/^"[^"\r\n]*"$/.test(etag))) {
        throw new Error('Expected a file path and an optional strong ETag');
      }
      // Some DAV servers ignore If-None-Match on PUT. Only random objects
      // can be uploaded directly. Publish shared names with a no-clobber MOVE.
      if (!etag && path.length === 1 && /^ttu-(v1-[a-f0-9]{64}|goals-v1)\.json$/.test(path[0])) {
        const staged = [path[0] + '.' + crypto.randomUUID() + '.tmp'];
        const uploaded = await request(
          'PUT',
          staged,
          {
            body,
            signal,
            headers: { 'If-None-Match': '*' }
          },
          [201]
        );
        try {
          return await request(
            'MOVE',
            staged,
            {
              signal,
              headers: { Destination: new URL(path[0], root).href, Overwrite: 'F' }
            },
            [201]
          );
        } catch (error) {
          const tag = uploaded.headers.get('etag');
          if (tag) await remove(staged, tag).catch(() => {});
          throw error;
        }
      }
      const headers: Record<string, string> = etag
        ? { 'If-Match': etag }
        : { 'If-None-Match': '*' };
      return request('PUT', path, { body, headers, signal }, [200, 201, 204]);
    }
  };
}
