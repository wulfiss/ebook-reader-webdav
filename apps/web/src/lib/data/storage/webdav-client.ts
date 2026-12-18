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
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    });
    if (!statuses.includes(result.status)) {
      throw new Error('WebDAV ' + method + ' failed (HTTP ' + result.status + ')');
    }
    return result;
  }

  return {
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
      // Create only unless the caller supplies the exact version it read.
      const headers: Record<string, string> = etag
        ? { 'If-Match': etag }
        : { 'If-None-Match': '*' };
      return request('PUT', path, { body, headers, signal }, [200, 201, 204]);
    }
  };
}
