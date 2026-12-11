import { DropboxWebDriver } from './dropbox';
import { GDriveWebDriver } from './gdrive';
import { OAuthProvider, WebTokenManager } from './oauth';
import { OneDriveWebDriver } from './onedrive';
import { CloudDriver, CloudEntry, CloudIdentity, CloudProviderId, OAuthTokens, WebDAVCreds } from './types';
import { WebDAVWebDriver } from './webdav';

function normPath(p: string): string {
  return (p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
}

export class RootPrefixedCloudFS {
  private root: string;

  constructor(private driver: CloudDriver, remoteRoot = 'Nimbus') {
    this.root = normPath(remoteRoot);
  }

  private full(relPath: string): string {
    const rel = normPath(relPath);
    if (!this.root) return rel;
    return rel ? `${this.root}/${rel}` : this.root;
  }

  get rootPath(): string {
    return this.root;
  }

  /** The whole cloud account, for reading folders to import from. */
  account(): RootPrefixedCloudFS {
    return new RootPrefixedCloudFS(this.driver, '');
  }

  get canImport(): boolean {
    return !!this.driver.downloadRange;
  }

  downloadRange(relPath: string, start: number, length: number): Promise<Uint8Array> {
    if (!this.driver.downloadRange) return Promise.reject(new Error('Partial downloads are not supported'));
    return this.driver.downloadRange(this.full(relPath), start, length);
  }

  openReader(relPath: string): Promise<(start: number, length: number) => Promise<Uint8Array>> {
    if (this.driver.openReader) return this.driver.openReader(this.full(relPath));
    return Promise.resolve((start, length) => this.downloadRange(relPath, start, length));
  }

  /**
   * Copies a file from anywhere in the cloud account into the Nimbus folder: inside the cloud when
   * the provider can, else through the browser.
   */
  async copyIntoNimbus(accountPath: string, toRel: string): Promise<void> {
    if (this.driver.copyFile) {
      try {
        await this.driver.copyFile(normPath(accountPath), this.full(toRel));
        return;
      } catch (err) {
        console.warn('Cloud copy failed, copying through the browser instead', err);
      }
    }
    await this.uploadBytes(toRel, await this.driver.downloadBytes(normPath(accountPath)), 'application/octet-stream');
  }

  testConnection(): Promise<string> {
    return this.driver.testConnection();
  }

  identify(): Promise<CloudIdentity> {
    return this.driver.identify();
  }

  /** The name another device gave the library in this folder, if any. */
  async readLibraryName(): Promise<string | null> {
    try {
      const data = await this.downloadJson<{ name?: unknown }>('_sync/library.json');
      return typeof data.name === 'string' && data.name ? data.name : null;
    } catch {
      return null;
    }
  }

  writeLibraryName(name: string): Promise<void> {
    return this.uploadJson('_sync/library.json', { name, updated_at: Math.floor(Date.now() / 1000) });
  }

  uploadBytes(relPath: string, data: Uint8Array | Blob, contentType?: string): Promise<void> {
    return this.driver.uploadBytes(this.full(relPath), data, contentType);
  }

  async uploadJson(relPath: string, obj: unknown): Promise<void> {
    const json = JSON.stringify(obj, null, 2);
    await this.uploadBytes(relPath, new TextEncoder().encode(json), 'application/json; charset=utf-8');
  }

  downloadBytes(relPath: string): Promise<Uint8Array> {
    return this.driver.downloadBytes(this.full(relPath));
  }

  async downloadJson<T>(relPath: string): Promise<T> {
    const bytes = await this.downloadBytes(relPath);
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  }

  listDir(relDir: string): Promise<CloudEntry[]> {
    return this.driver.listDir(this.full(relDir));
  }

  deletePath(relPath: string): Promise<void> {
    return this.driver.deletePath(this.full(relPath));
  }
}

export interface NimbusWebConfig {
  provider: CloudProviderId;
  remoteRoot: string;
  deviceId: string;
  webdav?: WebDAVCreds;
  oauthTokens?: Partial<Record<OAuthProvider, OAuthTokens>>;
}

export function buildWebCloudFS(
  config: NimbusWebConfig,
  onSaveTokens?: (provider: OAuthProvider, tokens: OAuthTokens) => void,
): RootPrefixedCloudFS {
  if (config.provider === 'webdav' && config.webdav) {
    return new RootPrefixedCloudFS(new WebDAVWebDriver(config.webdav), config.remoteRoot);
  }
  if (config.provider === 'gdrive' || config.provider === 'onedrive' || config.provider === 'dropbox') {
    const tokens = config.oauthTokens?.[config.provider];
    if (!tokens) throw new Error(`Not signed in to ${config.provider}`);
    const tm = new WebTokenManager(config.provider, tokens, (t) => onSaveTokens?.(config.provider as OAuthProvider, t));
    const drv =
      config.provider === 'gdrive'
        ? new GDriveWebDriver(tm)
        : config.provider === 'onedrive'
          ? new OneDriveWebDriver(tm)
          : new DropboxWebDriver(tm);
    return new RootPrefixedCloudFS(drv, config.remoteRoot);
  }
  throw new Error('Cloud provider is not configured.');
}
