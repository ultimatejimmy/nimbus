import { WebTokenManager } from './oauth';
import { CloudDriver, CloudEntry, CloudIdentity, CloudNotFoundError, rangeBody } from './types';

const RPC_API = 'https://api.dropboxapi.com/2';
const CONTENT_API = 'https://content.dropboxapi.com/2';

function dbxPath(p: string): string {
  const norm = (p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  return norm ? `/${norm}` : '';
}

/** HTTP headers must be ASCII, so other characters are sent as JSON escapes. */
function apiArg(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export class DropboxWebDriver implements CloudDriver {
  constructor(private tm: WebTokenManager) {}

  private async headers(extra?: Record<string, string>): Promise<Record<string, string>> {
    const token = await this.tm.getAccessToken();
    return { Authorization: `Bearer ${token}`, ...extra };
  }

  async testConnection(): Promise<string> {
    return (await this.identify()).label;
  }

  async identify(): Promise<CloudIdentity> {
    const resp = await fetch(`${RPC_API}/users/get_current_account`, {
      method: 'POST',
      headers: await this.headers(),
    });
    if (!resp.ok) throw new Error(`Dropbox connection failed (${resp.status})`);
    const data = await resp.json();
    return {
      label: data.email || data.name?.display_name || 'Dropbox',
      key: data.account_id ? `dropbox:${data.account_id}` : undefined,
    };
  }

  async ensurePath(remoteDir: string): Promise<string> {
    const p = dbxPath(remoteDir);
    if (!p) return '';
    const resp = await fetch(`${RPC_API}/files/create_folder_v2`, {
      method: 'POST',
      headers: await this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: p, autorename: false }),
    });
    if (!resp.ok && resp.status !== 409) throw new Error(`Dropbox folder create failed (${resp.status})`);
    return p;
  }

  async uploadBytes(remotePath: string, data: Uint8Array | Blob): Promise<void> {
    const p = dbxPath(remotePath);
    const bodyData = data instanceof Blob ? data : data.slice().buffer;
    const resp = await fetch(`${CONTENT_API}/files/upload`, {
      method: 'POST',
      headers: await this.headers({
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': apiArg({ path: p, mode: 'overwrite', mute: true }),
      }),
      body: bodyData,
    });
    if (!resp.ok) throw new Error(`Dropbox upload failed (${resp.status})`);
  }

  async downloadBytes(remotePath: string): Promise<Uint8Array> {
    const p = dbxPath(remotePath);
    const resp = await fetch(`${CONTENT_API}/files/download`, {
      method: 'POST',
      headers: await this.headers({
        'Dropbox-API-Arg': apiArg({ path: p }),
      }),
    });
    if (resp.status === 409) throw new CloudNotFoundError(remotePath);
    if (!resp.ok) throw new Error(`Dropbox download failed (${resp.status})`);
    return new Uint8Array(await resp.arrayBuffer());
  }

  async downloadRange(remotePath: string, start: number, length: number): Promise<Uint8Array> {
    const resp = await fetch(`${CONTENT_API}/files/download`, {
      method: 'POST',
      headers: await this.headers({
        'Dropbox-API-Arg': apiArg({ path: dbxPath(remotePath) }),
        Range: `bytes=${start}-${start + length - 1}`,
      }),
    });
    if (resp.status === 409) throw new CloudNotFoundError(remotePath);
    if (!resp.ok) throw new Error(`Dropbox download failed (${resp.status})`);
    return rangeBody(resp, start, length);
  }

  async copyFile(fromPath: string, toPath: string): Promise<void> {
    const resp = await fetch(`${RPC_API}/files/copy_v2`, {
      method: 'POST',
      headers: await this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ from_path: dbxPath(fromPath), to_path: dbxPath(toPath), autorename: false }),
    });
    if (resp.ok) return;
    const text = await resp.text();
    // Already copied by an earlier, interrupted import.
    if (resp.status === 409 && text.includes('conflict')) return;
    throw new Error(`Dropbox copy failed (${resp.status})`);
  }

  async listDir(remoteDir: string): Promise<CloudEntry[]> {
    const p = dbxPath(remoteDir);
    let url = `${RPC_API}/files/list_folder`;
    let payload: Record<string, unknown> = { path: p, recursive: false };
    const entries: CloudEntry[] = [];

    while (true) {
      const resp = await fetch(url, {
        method: 'POST',
        headers: await this.headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });
      if (resp.status === 409) return [];
      if (!resp.ok) throw new Error(`Dropbox list failed (${resp.status})`);
      const data = await resp.json();
      for (const item of data.entries || []) {
        entries.push({
          name: item.name,
          path: String(item.path_display || item.path_lower || '').replace(/^\/+/, ''),
          is_dir: item['.tag'] === 'folder',
          size: Number(item.size || 0),
          mtime: item.server_modified,
          rev: item.rev,
          file_id: item.id,
        });
      }
      if (!data.has_more) break;
      url = `${RPC_API}/files/list_folder/continue`;
      payload = { cursor: data.cursor };
    }
    return entries;
  }

  async deletePath(remotePath: string): Promise<void> {
    const p = dbxPath(remotePath);
    const resp = await fetch(`${RPC_API}/files/delete_v2`, {
      method: 'POST',
      headers: await this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: p }),
    });
    if (!resp.ok && resp.status !== 409) throw new Error(`Dropbox delete failed (${resp.status})`);
  }
}
