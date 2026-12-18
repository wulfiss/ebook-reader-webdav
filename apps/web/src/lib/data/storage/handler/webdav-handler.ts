/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */
import { ApiStorageHandler } from './api-handler';
import { BaseStorageHandler, type ExternalFile } from './base-handler';
import { StorageKey, InternalStorageSources } from '../storage-types';
import { createWebDavClient } from '../webdav-client';
import { indexId, loadIndex, publish, type Index } from '../webdav-library';
import { unlockStorageData } from '../storage-source-manager';
import { database, webDavStorageSource$ } from '$lib/data/store';
import pLimit from 'p-limit';

type Client = ReturnType<typeof createWebDavClient>;
const sessions = new Map<string, { modified: number; client: Promise<Client> }>();
let listening = false;

export class WebDavStorageHandler extends ApiStorageHandler {
  private snapshots = new WeakMap<ExternalFile[], Index>();
  private goals?: Index;
  private listed = new Map<string, Index>();

  constructor(window: Window) {
    super(StorageKey.WEBDAV, window, '');
  }
  protected setInternalSettings(source: string) {
    const previous = this.storageSourceName;
    this.storageSourceName =
      source && source !== InternalStorageSources.INTERNAL_DEFAULT
        ? source
        : webDavStorageSource$.getValue();
    if (previous !== this.storageSourceName) {
      this.clearData();
      this.listed.clear();
    }
  }

  private async connect() {
    if (!listening) {
      database.storageSourcesChanged$.subscribe(() => sessions.clear());
      listening = true;
    }
    const name = this.storageSourceName;
    const source = await (await database.db).get('storageSource', name);
    if (!source || source.type !== StorageKey.WEBDAV || !(source.data instanceof ArrayBuffer))
      throw new Error('Configure an encrypted WebDAV source first');
    const existing = sessions.get(name);
    if (existing && existing.modified === source.lastSourceModified) return existing.client;
    const client = unlockStorageData(
      source,
      'Unlock WebDAV',
      this.askForStorageUnlock
        ? {
            action: 'Enter the local password for ' + name,
            encryptedData: source.data
          }
        : undefined
    ).then((result) => {
      if (!result?.webDavUrl) throw new Error('WebDAV is locked');
      return createWebDavClient(result.webDavUrl, result.clientId, result.clientSecret);
    });
    sessions.set(name, { modified: source.lastSourceModified, client });
    try {
      return await client;
    } catch (error) {
      sessions.delete(name);
      throw error;
    }
  }

  async getBookList() {
    database.listLoading$.next(true);
    try {
      const client = await this.connect();
      const ids = await client.indexes();
      const limit = pLimit(4);
      const books = await Promise.all(ids.map((id) => limit(() => loadIndex(client, id))));
      this.titleToId.clear();
      this.titleToBookCard.clear();
      this.listed.clear();
      for (const book of books) {
        if (!book) continue;
        this.titleToId.set(book.title, book.id);
        this.listed.set(book.id, book);
        const data = book.files.find((f) => f.name.startsWith('bookdata_'));
        const progress = book.files.find((f) => f.name.startsWith('progress_'));
        this.addBookCard(book.title, {
          ...(data ? BaseStorageHandler.getBookMetadata(data.name) : {}),
          ...(progress ? BaseStorageHandler.getProgressMetadata(progress.name) : {})
        });
      }
      return [...this.titleToBookCard.values()];
    } finally {
      database.listLoading$.next(false);
    }
  }

  protected async ensureTitle(title?: string) {
    this.rootId = await indexId('');
    if (title === undefined) return this.rootId;
    if (!title) throw new Error('Empty WebDAV book title');
    const id = await indexId(title);
    this.titleToId.set(title, id);
    return id;
  }

  protected async getExternalFiles(id: string) {
    const index = (await loadIndex(await this.connect(), id, this.cancelSignal)) || {
      id,
      title: this.currentContext.title,
      files: []
    };
    this.snapshots.set(index.files, index);
    return index.files;
  }

  protected async setRootFiles() {
    this.rootFiles.clear();
    this.goals = (await loadIndex(await this.connect(), this.rootId, this.cancelSignal)) || {
      id: this.rootId,
      title: '',
      files: []
    };
    for (const file of this.goals.files) this.setRootFile(file.name, file);
  }

  protected async retrieve(file: ExternalFile, type: XMLHttpRequestResponseType, progress = 1) {
    const response = await (await this.connect()).read([file.id], this.cancelSignal);
    const result = type === 'json' ? await response.json() : await response.blob();
    BaseStorageHandler.reportProgress(progress);
    return result;
  }

  protected async upload(
    id: string,
    name: string,
    files: ExternalFile[],
    _file: ExternalFile | undefined,
    data: Blob | string | undefined,
    prefix?: string,
    progress = 1
  ) {
    const index = prefix ? this.goals : this.snapshots.get(files);
    if (!index || index.id !== id) throw new Error('Missing WebDAV snapshot');
    const result = await publish(await this.connect(), index, name, data, this.cancelSignal);
    BaseStorageHandler.reportProgress(progress);
    return result;
  }

  protected async executeDelete(id: string) {
    const index = this.listed.get(id);
    if (!index?.etag) throw new Error('Refresh the WebDAV library before deleting');
    const client = await this.connect();
    await client.remove([id], index.etag);
    for (const file of index.files) {
      if (file.etag) await client.remove([file.id], file.etag).catch(() => {});
    }
    this.listed.delete(id);
  }
}
