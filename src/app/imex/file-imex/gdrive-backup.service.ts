import { computed, inject, Injectable, signal } from '@angular/core';
import { IS_ELECTRON } from '../../app.constants';
import { IS_ANDROID_WEB_VIEW } from '../../util/is-android-web-view';
import { Log } from '../../core/log';
import { LoopbackOAuth, openAndroidLoopbackOAuth } from '../sync/loopback-oauth.plugin';
import { FullBackupBundleService } from './full-backup-bundle.service';

export type AutoBackupInterval = 'off' | '1h' | '6h' | '24h' | '7d';

export interface GdriveBackupConfig {
  clientId: string;
  clientSecret?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  userEmail?: string;
  folderId?: string;
  folderName: string;
  autoBackupInterval: AutoBackupInterval;
  maxBackupsToKeep: number;
  lastBackupAt?: number;
  lastBackupFileName?: string;
  lastError?: string;
}

export interface GdriveBackupEntry {
  id: string;
  name: string;
  sizeBytes: number;
  createdTime: string;
  modifiedTime: string;
}

const STORAGE_KEY = 'sp_tt_gdrive_backup_cfg';
const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_DRIVE_API = 'https://www.googleapis.com/drive/v3';
const GOOGLE_DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DEFAULT_FOLDER_NAME = 'Super Productivity Backups';
const AUTO_ROTATE_PREFIX = 'super-productivity-full-backup_';
const OAUTH_TIMEOUT_MS = 3 * 60 * 1000;

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface DriveFileApiItem {
  id: string;
  name: string;
  size?: string;
  createdTime?: string;
  modifiedTime?: string;
  trashed?: boolean;
}

const DEFAULT_CONFIG: GdriveBackupConfig = {
  clientId: '',
  clientSecret: '',
  folderName: DEFAULT_FOLDER_NAME,
  autoBackupInterval: 'off',
  maxBackupsToKeep: 10,
};

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};

const createRandomBase64Url = (byteLength: number): string => {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
};

const createCodeChallengeS256 = async (verifier: string): Promise<string> => {
  const encoded = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return toBase64Url(new Uint8Array(digest));
};

const concatUint8Arrays = (parts: Uint8Array[]): Uint8Array => {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
};

const createContentHeaders = (contentType: string, bearerToken?: string): Headers => {
  const headers = new Headers();
  headers.set('Content-Type', contentType);
  if (bearerToken) {
    headers.set('Authorization', `Bearer ${bearerToken}`);
  }
  return headers;
};

const computeExpiresAt = (expiresInSec?: number): number => {
  const ttlMs = Math.max(60, expiresInSec ?? 3600) * 1000;
  return Date.now() + ttlMs;
};

@Injectable({
  providedIn: 'root',
})
export class GdriveBackupService {
  private readonly _fullBackupBundle = inject(FullBackupBundleService);

  private readonly _config = signal<GdriveBackupConfig>(this._loadConfig());
  private readonly _backups = signal<GdriveBackupEntry[]>([]);
  private readonly _isBusy = signal(false);

  readonly config = this._config.asReadonly();
  readonly backups = this._backups.asReadonly();
  readonly isBusy = this._isBusy.asReadonly();

  readonly isConnected = computed(() => {
    const cfg = this._config();
    if (cfg.refreshToken) {
      return true;
    }
    return Boolean(cfg.accessToken && (cfg.tokenExpiresAt ?? 0) > Date.now());
  });

  private _refreshPromise: Promise<string> | null = null;
  private _electronCbListenerRegistered = false;
  private readonly _pendingOAuthStates = new Map<
    string,
    {
      resolve: (code: string) => void;
      reject: (err: Error) => void;
    }
  >();

  updateConfig(partial: Partial<GdriveBackupConfig>): void {
    const next: GdriveBackupConfig = {
      ...this._config(),
      ...partial,
      folderName:
        partial.folderName !== undefined
          ? partial.folderName.trim() || DEFAULT_FOLDER_NAME
          : this._config().folderName,
      maxBackupsToKeep: Math.max(
        1,
        Math.min(
          100,
          Math.floor(partial.maxBackupsToKeep ?? this._config().maxBackupsToKeep ?? 10),
        ),
      ),
    };
    this._saveConfig(next);
  }

  async connect(): Promise<void> {
    const cfg = this._config();
    const clientId = cfg.clientId.trim();
    if (!clientId) {
      throw new Error('Please enter your Google OAuth Client ID first.');
    }

    this._isBusy.set(true);
    try {
      const codeVerifier = createRandomBase64Url(32);
      const codeChallenge = await createCodeChallengeS256(codeVerifier);
      const state = createRandomBase64Url(24);

      const { code, redirectUri } = await this._authorizeWithGoogle(
        clientId,
        codeChallenge,
        state,
      );

      const tokens = await this._exchangeAuthCode({
        clientId,
        clientSecret: cfg.clientSecret?.trim() || undefined,
        code,
        codeVerifier,
        redirectUri,
      });

      const expiresAt = computeExpiresAt(tokens.expires_in);
      this.updateConfig({
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? cfg.refreshToken,
        tokenExpiresAt: expiresAt,
        lastError: undefined,
      });

      if (tokens.access_token) {
        const email = await this._fetchUserEmail(tokens.access_token);
        const folderId = await this._ensureFolderId(tokens.access_token);
        this.updateConfig({
          userEmail: email ?? cfg.userEmail,
          folderId,
          lastError: undefined,
        });
      }

      await this.refreshBackups();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.updateConfig({ lastError: msg });
      throw e;
    } finally {
      this._isBusy.set(false);
    }
  }

  disconnect(): void {
    const cfg = this._config();
    this._saveConfig({
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      folderName: cfg.folderName || DEFAULT_FOLDER_NAME,
      autoBackupInterval: 'off',
      maxBackupsToKeep: cfg.maxBackupsToKeep || 10,
      lastBackupAt: cfg.lastBackupAt,
      lastBackupFileName: cfg.lastBackupFileName,
    });
    this._backups.set([]);
  }

  async refreshBackups(): Promise<GdriveBackupEntry[]> {
    if (!this.isConnected()) {
      this._backups.set([]);
      return [];
    }

    try {
      const token = await this._getValidAccessToken();
      const folderId = await this._ensureFolderId(token);
      const entries = await this._listFolderZipFiles(token, folderId);
      this._backups.set(entries);
      this.updateConfig({ lastError: undefined });
      return entries;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      Log.err('GdriveBackupService: list backups failed', e);
      this.updateConfig({ lastError: msg });
      throw e;
    }
  }

  async backupNow(): Promise<GdriveBackupEntry> {
    if (!this.isConnected()) {
      throw new Error('Google Drive is not connected.');
    }

    this._isBusy.set(true);
    try {
      const token = await this._getValidAccessToken();
      const folderId = await this._ensureFolderId(token);
      const { fileName, blob } = await this._fullBackupBundle.buildFullBackupZip();
      const zipBytes = new Uint8Array(await blob.arrayBuffer());

      const boundary = `sp_zip_${Date.now()}_${createRandomBase64Url(6)}`;
      const metadata = JSON.stringify({
        name: fileName,
        parents: [folderId],
        mimeType: 'application/zip',
      });

      const encoder = new TextEncoder();
      const preamble = encoder.encode(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
          `--${boundary}\r\nContent-Type: application/zip\r\n\r\n`,
      );
      const closing = encoder.encode(`\r\n--${boundary}--`);
      const bodyBytes = concatUint8Arrays([preamble, zipBytes, closing]);

      const res = await fetch(
        `${GOOGLE_DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,name,size,createdTime,modifiedTime`,
        {
          method: 'POST',
          headers: createContentHeaders(`multipart/related; boundary=${boundary}`, token),
          body: new Uint8Array(bodyBytes).buffer,
        },
      );

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Google Drive upload failed (${res.status}): ${errText}`);
      }

      const uploaded = (await res.json()) as DriveFileApiItem;
      const entry: GdriveBackupEntry = {
        id: uploaded.id,
        name: uploaded.name || fileName,
        sizeBytes: Number(uploaded.size ?? zipBytes.byteLength),
        createdTime: uploaded.createdTime ?? new Date().toISOString(),
        modifiedTime: uploaded.modifiedTime ?? new Date().toISOString(),
      };

      this.updateConfig({
        lastBackupAt: Date.now(),
        lastBackupFileName: entry.name,
        lastError: undefined,
      });

      await this._rotateOldDriveBackups(token, folderId);
      await this.refreshBackups();
      return entry;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      Log.err('GdriveBackupService: backupNow failed', e);
      this.updateConfig({ lastError: msg });
      throw e;
    } finally {
      this._isBusy.set(false);
    }
  }

  async downloadBackup(fileId: string): Promise<ArrayBuffer> {
    if (!this.isConnected()) {
      throw new Error('Google Drive is not connected.');
    }
    this._isBusy.set(true);
    try {
      const token = await this._getValidAccessToken();
      const res = await fetch(
        `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      );
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Download failed (${res.status}): ${errText}`);
      }
      return await res.arrayBuffer();
    } finally {
      this._isBusy.set(false);
    }
  }

  private async _authorizeWithGoogle(
    clientId: string,
    codeChallenge: string,
    state: string,
  ): Promise<{ code: string; redirectUri: string }> {
    const buildAuthUrl = (redirectUri: string): string => {
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: DRIVE_FILE_SCOPE,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        access_type: 'offline',
        prompt: 'consent',
        state,
      });
      return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
    };

    if (
      IS_ELECTRON &&
      typeof window.ea?.pluginOAuthPrepare === 'function' &&
      typeof window.ea?.pluginOAuthStart === 'function'
    ) {
      this._ensureElectronOAuthListener();
      const { port } = await window.ea.pluginOAuthPrepare();
      const redirectUri = `http://127.0.0.1:${port}`;
      const authUrl = buildAuthUrl(redirectUri);

      const code = await new Promise<string>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          this._pendingOAuthStates.delete(state);
          reject(new Error('Google sign-in timed out. Please try again.'));
        }, OAUTH_TIMEOUT_MS);

        this._pendingOAuthStates.set(state, {
          resolve: (authCode) => {
            window.clearTimeout(timer);
            resolve(authCode);
          },
          reject: (err) => {
            window.clearTimeout(timer);
            reject(err);
          },
        });

        window.ea.pluginOAuthStart(authUrl);
      });

      return { code, redirectUri };
    }

    if (IS_ANDROID_WEB_VIEW) {
      const { port } = await LoopbackOAuth.prepare();
      const redirectUri = `http://127.0.0.1:${port}`;
      const authUrl = buildAuthUrl(redirectUri);
      const code = await openAndroidLoopbackOAuth({
        authUrl,
        expectedState: state,
        timeoutMs: OAUTH_TIMEOUT_MS,
      });
      return { code, redirectUri };
    }

    const redirectUri = window.location.origin;
    const authUrl = buildAuthUrl(redirectUri);
    const popup = window.open(authUrl, 'sp-gdrive-oauth', 'width=520,height=680');
    if (!popup) {
      throw new Error('Popup blocked. Please allow popups for Google sign-in.');
    }

    const code = await new Promise<string>((resolve, reject) => {
      const startedAt = Date.now();
      const intervalId = window.setInterval(() => {
        if (Date.now() - startedAt > OAUTH_TIMEOUT_MS) {
          window.clearInterval(intervalId);
          try {
            popup.close();
          } catch {
            // Ignore popup close errors.
          }
          reject(new Error('Google sign-in timed out.'));
          return;
        }
        if (popup.closed) {
          window.clearInterval(intervalId);
          reject(new Error('Google sign-in window was closed.'));
          return;
        }
        try {
          const href = popup.location.href;
          if (!href || !href.startsWith(redirectUri)) {
            return;
          }
          const url = new URL(href);
          const returnedState = url.searchParams.get('state');
          if (returnedState !== state) {
            return;
          }
          const err = url.searchParams.get('error');
          const authCode = url.searchParams.get('code');
          window.clearInterval(intervalId);
          popup.close();
          if (err) {
            reject(new Error(`Google OAuth error: ${err}`));
          } else if (authCode) {
            resolve(authCode);
          } else {
            reject(
              new Error('Google OAuth response did not contain an authorization code.'),
            );
          }
        } catch {
          // Cross-origin while user is still on accounts.google.com — keep waiting.
        }
      }, 250);
    });

    return { code, redirectUri };
  }

  private _ensureElectronOAuthListener(): void {
    if (this._electronCbListenerRegistered || !window.ea?.onPluginOAuthCb) {
      return;
    }
    this._electronCbListenerRegistered = true;
    window.ea.onPluginOAuthCb((data) => {
      const state = data.state;
      if (!state) {
        return;
      }
      const pending = this._pendingOAuthStates.get(state);
      if (!pending) {
        return;
      }
      this._pendingOAuthStates.delete(state);
      if (data.error) {
        pending.reject(new Error(`Google OAuth error: ${data.error}`));
      } else if (data.code) {
        pending.resolve(data.code);
      } else {
        pending.reject(new Error('Missing authorization code from OAuth callback.'));
      }
    });
  }

  private async _exchangeAuthCode(args: {
    clientId: string;
    clientSecret?: string;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }): Promise<TokenResponse> {
    const body = new URLSearchParams({
      client_id: args.clientId,
      code: args.code,
      code_verifier: args.codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: args.redirectUri,
    });
    if (args.clientSecret) {
      body.set('client_secret', args.clientSecret);
    }

    const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: createContentHeaders('application/x-www-form-urlencoded'),
      body: body.toString(),
    });
    const json = (await res.json()) as TokenResponse;
    if (!res.ok || json.error || !json.access_token) {
      throw new Error(
        json.error_description || json.error || `Token exchange failed (${res.status})`,
      );
    }
    return json;
  }

  private async _getValidAccessToken(): Promise<string> {
    const cfg = this._config();
    if (cfg.accessToken && (cfg.tokenExpiresAt ?? 0) > Date.now() + 60_000) {
      return cfg.accessToken;
    }
    if (!cfg.refreshToken) {
      throw new Error('Google Drive session expired. Please reconnect.');
    }
    if (!this._refreshPromise) {
      this._refreshPromise = this._refreshAccessToken(cfg).finally(() => {
        this._refreshPromise = null;
      });
    }
    return this._refreshPromise;
  }

  private async _refreshAccessToken(cfg: GdriveBackupConfig): Promise<string> {
    const body = new URLSearchParams({
      client_id: cfg.clientId.trim(),
      refresh_token: cfg.refreshToken ?? '',
      grant_type: 'refresh_token',
    });
    if (cfg.clientSecret?.trim()) {
      body.set('client_secret', cfg.clientSecret.trim());
    }

    const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: createContentHeaders('application/x-www-form-urlencoded'),
      body: body.toString(),
    });
    const json = (await res.json()) as TokenResponse;
    if (!res.ok || json.error || !json.access_token) {
      if (json.error === 'invalid_grant') {
        this.updateConfig({
          accessToken: undefined,
          refreshToken: undefined,
          tokenExpiresAt: undefined,
          lastError: 'Google Drive session expired. Please reconnect.',
        });
      }
      throw new Error(
        json.error_description || json.error || `Token refresh failed (${res.status})`,
      );
    }

    this.updateConfig({
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? cfg.refreshToken,
      tokenExpiresAt: computeExpiresAt(json.expires_in),
      lastError: undefined,
    });
    return json.access_token;
  }

  private async _fetchUserEmail(token: string): Promise<string | undefined> {
    try {
      const res = await fetch(`${GOOGLE_DRIVE_API}/about?fields=user(emailAddress)`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        return undefined;
      }
      const data = (await res.json()) as { user?: { emailAddress?: string } };
      return data.user?.emailAddress;
    } catch {
      return undefined;
    }
  }

  private async _ensureFolderId(token: string): Promise<string> {
    const cfg = this._config();
    if (cfg.folderId) {
      const verifyRes = await fetch(
        `${GOOGLE_DRIVE_API}/files/${encodeURIComponent(cfg.folderId)}?fields=id,trashed`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (verifyRes.ok) {
        const meta = (await verifyRes.json()) as DriveFileApiItem;
        if (meta.id && !meta.trashed) {
          return meta.id;
        }
      }
    }

    const folderName = cfg.folderName || DEFAULT_FOLDER_NAME;
    const escapedName = folderName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const query = `name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
    const findUrl = `${GOOGLE_DRIVE_API}/files?q=${encodeURIComponent(query)}&spaces=drive&fields=files(id,name)&pageSize=5`;
    const findRes = await fetch(findUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (findRes.ok) {
      const list = (await findRes.json()) as { files?: DriveFileApiItem[] };
      const existing = list.files?.[0];
      if (existing?.id) {
        this.updateConfig({ folderId: existing.id });
        return existing.id;
      }
    }

    const createRes = await fetch(`${GOOGLE_DRIVE_API}/files`, {
      method: 'POST',
      headers: createContentHeaders('application/json', token),
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    });
    if (!createRes.ok) {
      const errText = await createRes.text();
      throw new Error(`Failed to create Drive folder (${createRes.status}): ${errText}`);
    }
    const created = (await createRes.json()) as DriveFileApiItem;
    this.updateConfig({ folderId: created.id });
    return created.id;
  }

  private async _listFolderZipFiles(
    token: string,
    folderId: string,
  ): Promise<GdriveBackupEntry[]> {
    const escapedParent = folderId.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const query = `'${escapedParent}' in parents and trashed = false and name contains '.zip'`;
    const url =
      `${GOOGLE_DRIVE_API}/files?q=${encodeURIComponent(query)}` +
      `&spaces=drive&orderBy=createdTime+desc&pageSize=30&fields=files(id,name,size,createdTime,modifiedTime)`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to list Drive backups (${res.status}): ${errText}`);
    }
    const data = (await res.json()) as { files?: DriveFileApiItem[] };
    return (data.files ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      sizeBytes: Number(item.size ?? 0),
      createdTime: item.createdTime ?? '',
      modifiedTime: item.modifiedTime ?? '',
    }));
  }

  private async _rotateOldDriveBackups(token: string, folderId: string): Promise<void> {
    const keepCount = Math.max(1, Math.min(100, this._config().maxBackupsToKeep || 10));
    const entries = await this._listFolderZipFiles(token, folderId);
    const managed = entries.filter((entry) => entry.name.startsWith(AUTO_ROTATE_PREFIX));
    const toDelete = managed.slice(keepCount);
    for (const entry of toDelete) {
      try {
        await fetch(`${GOOGLE_DRIVE_API}/files/${encodeURIComponent(entry.id)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch (e) {
        Log.warn('GdriveBackupService: failed to rotate old Drive backup', entry.name, e);
      }
    }
  }

  private _loadConfig(): GdriveBackupConfig {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return { ...DEFAULT_CONFIG };
      }
      const parsed = JSON.parse(raw) as Partial<GdriveBackupConfig>;
      return {
        ...DEFAULT_CONFIG,
        ...parsed,
        folderName: parsed.folderName?.trim() || DEFAULT_FOLDER_NAME,
        maxBackupsToKeep: Math.max(1, Math.min(100, parsed.maxBackupsToKeep ?? 10)),
      };
    } catch {
      return { ...DEFAULT_CONFIG };
    }
  }

  private _saveConfig(cfg: GdriveBackupConfig): void {
    this._config.set(cfg);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch (e) {
      Log.err('GdriveBackupService: failed to persist config', e);
    }
  }
}
