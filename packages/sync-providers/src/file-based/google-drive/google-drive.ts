import type { SyncLogger } from '@sp/sync-core';
import type { ProviderPlatformInfo } from '../../platform/provider-platform-info';
import type { WebFetchFactory } from '../../platform/web-fetch-factory';
import {
  executeNativeRequestWithRetry,
  type NativeHttpExecutor,
  type NativeHttpResponse,
} from '../../http/native-http-retry';
import type { SyncCredentialStorePort } from '../../credential-store-port';
import type { FileSyncProvider, SyncProviderAuthHelper } from '../../provider-types';
import {
  AuthFailSPError,
  HttpNotOkAPIError,
  MissingRefreshTokenAPIError,
  NoRevAPIError,
  RemoteFileNotFoundAPIError,
  TooManyRequestsAPIError,
  UploadRevToMatchMismatchAPIError,
} from '../../errors';
import { assertUploadedSizeMatches } from '../verify-upload-size';
import { generateCodeChallenge, generateCodeVerifier } from '../../pkce';
import type {
  GoogleDrivePrivateCfg,
  GoogleDriveTokenResponse,
} from './google-drive.model';

export const PROVIDER_ID_GOOGLE_DRIVE = 'GoogleDrive' as const;

export interface GoogleDriveDeps {
  logger: SyncLogger;
  platformInfo: ProviderPlatformInfo;
  webFetch: WebFetchFactory;
  credentialStore: SyncCredentialStorePort<
    typeof PROVIDER_ID_GOOGLE_DRIVE,
    GoogleDrivePrivateCfg
  >;
  addOAuthState: (provider: string, state: string) => void;
  getRedirectUri: () => Promise<string> | string;
  nativeHttpExecutor: NativeHttpExecutor;
}

const GOOGLE_PROTOCOL = {
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  driveApiBaseUrl: 'https://www.googleapis.com/drive/v3',
  driveUploadBaseUrl: 'https://www.googleapis.com/upload/drive/v3',
  scope: 'https://www.googleapis.com/auth/drive.file',
  folderMimeType: 'application/vnd.google-apps.folder',
  tokenRefreshSkewMs: 60_000,
} as const;

const DEFAULT_SYNC_FOLDER_PATH = 'Super Productivity Sync';

const GOOGLE_API_HOSTS: ReadonlySet<string> = new Set([
  'www.googleapis.com',
  'oauth2.googleapis.com',
]);

interface DriveFileMeta {
  id: string;
  name: string;
  version?: string;
  md5Checksum?: string;
  size?: string;
  modifiedTime?: string;
}

interface OAuthTokenRequest {
  grantType: 'authorization_code' | 'refresh_token';
  authCode?: string;
  codeVerifier?: string;
  refreshToken?: string;
  redirectUri?: string;
}

const escapeDriveQueryLiteral = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

const computeTokenExpiresAt = (expiresInSec?: number): number => {
  const ttlMs = (expiresInSec ?? 3600) * 1000;
  return Date.now() + ttlMs;
};

const splitNormalizedSegments = (value: string): string[] => {
  const segments = value
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.');
  if (segments.some((s) => s === '..')) {
    throw new Error('GoogleDrive: invalid path segment ".."');
  }
  return segments;
};

export class GoogleDrive implements FileSyncProvider<
  typeof PROVIDER_ID_GOOGLE_DRIVE,
  GoogleDrivePrivateCfg
> {
  readonly id = PROVIDER_ID_GOOGLE_DRIVE;
  readonly isUploadForcePossible = true;
  readonly maxConcurrentRequests = 4;

  readonly privateCfg: SyncCredentialStorePort<
    typeof PROVIDER_ID_GOOGLE_DRIVE,
    GoogleDrivePrivateCfg
  >;

  private readonly _folderIdCache = new Map<string, string>();
  private readonly _folderEnsureInFlight = new Map<string, Promise<string>>();
  private _tokenRefreshInFlightPromise: Promise<string> | null = null;
  private readonly _deps: GoogleDriveDeps;

  constructor(deps: GoogleDriveDeps) {
    this._deps = deps;
    this.privateCfg = deps.credentialStore;
  }

  async isReady(): Promise<boolean> {
    const cfg = await this.privateCfg.load();
    return !!(cfg?.clientId?.trim() && cfg?.accessToken && cfg?.refreshToken);
  }

  async setPrivateCfg(privateCfg: GoogleDrivePrivateCfg): Promise<void> {
    this._folderIdCache.clear();
    await this.privateCfg.setComplete(privateCfg);
  }

  async clearAuthCredentials(): Promise<void> {
    const cfg = await this.privateCfg.load();
    if (!cfg) {
      return;
    }
    this._tokenRefreshInFlightPromise = null;
    await this.privateCfg.setComplete({
      ...cfg,
      accessToken: '',
      refreshToken: '',
      tokenExpiresAt: 0,
    });
  }

  async getAuthHelper(): Promise<SyncProviderAuthHelper> {
    const cfg = await this._cfgOrError();
    const clientId = cfg.clientId?.trim();
    if (!clientId) {
      throw new AuthFailSPError('Google Drive OAuth Client ID is required');
    }

    // Generate fresh PKCE, state, and loopback redirect URI on each call so retries
    // or interleaved backup OAuth runs never reuse an abandoned/closed loopback port.
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = await generateCodeChallenge(codeVerifier);
    const redirectUri = await this._deps.getRedirectUri();
    const state = Array.from(crypto.getRandomValues(new Uint8Array(24)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    this._deps.addOAuthState('googledrive', state);

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: GOOGLE_PROTOCOL.scope,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'consent',
      state,
    });

    const authUrl = `${GOOGLE_PROTOCOL.authUrl}?${params.toString()}`;
    return {
      authUrl,
      codeVerifier,
      verifyCodeChallenge: async <T>(authCode: string) => {
        const tokens = await this._exchangeAuthCode(
          authCode,
          codeVerifier,
          redirectUri,
          cfg,
        );
        return tokens as T;
      },
    };
  }

  async getFileRev(targetPath: string, _localRev: string): Promise<{ rev: string }> {
    const cfg = await this._cfgOrError();
    try {
      const { folderId, fileName } = await this._resolveTargetLocation(
        targetPath,
        cfg,
        false,
      );
      const file = await this._findFileInFolder(folderId, fileName);
      if (!file) {
        throw new RemoteFileNotFoundAPIError(targetPath);
      }
      return { rev: this._toRev(file) };
    } catch (e) {
      this._mapAndThrow(e, targetPath);
    }
  }

  async downloadFile(targetPath: string): Promise<{ rev: string; dataStr: string }> {
    const cfg = await this._cfgOrError();
    try {
      const { folderId, fileName } = await this._resolveTargetLocation(
        targetPath,
        cfg,
        false,
      );
      const metaBefore = await this._findFileInFolder(folderId, fileName);
      if (!metaBefore) {
        throw new RemoteFileNotFoundAPIError(targetPath);
      }

      const revBefore = this._toRev(metaBefore);
      if (!revBefore) {
        throw new NoRevAPIError('GoogleDrive download missing version');
      }

      const res = await this._request({
        method: 'GET',
        url: `${GOOGLE_PROTOCOL.driveApiBaseUrl}/files/${encodeURIComponent(metaBefore.id)}?alt=media`,
      });
      const dataStr = await res.text();

      const metaAfter = await this._getFileMetadata(metaBefore.id);
      if (metaAfter && this._toRev(metaAfter) !== revBefore) {
        throw new UploadRevToMatchMismatchAPIError(
          'GoogleDrive file changed during download',
        );
      }

      return { rev: revBefore, dataStr };
    } catch (e) {
      this._mapAndThrow(e, targetPath);
    }
  }

  async uploadFile(
    targetPath: string,
    dataStr: string,
    revToMatch: string | null,
    isForceOverwrite = false,
  ): Promise<{ rev: string }> {
    const cfg = await this._cfgOrError();
    try {
      const { folderId, fileName } = await this._resolveTargetLocation(
        targetPath,
        cfg,
        true,
      );
      const existing = await this._findFileInFolder(folderId, fileName);

      if (!isForceOverwrite) {
        if (!revToMatch && existing) {
          throw new UploadRevToMatchMismatchAPIError(
            `${targetPath}: remote file already exists`,
          );
        }
        if (revToMatch && (!existing || this._toRev(existing) !== revToMatch)) {
          throw new UploadRevToMatchMismatchAPIError(
            `${targetPath}: remote revision mismatch`,
          );
        }
      }

      let result: DriveFileMeta;
      if (existing) {
        const headers = new Headers();
        headers.set('Content-Type', 'text/plain; charset=UTF-8');
        const patchUrl =
          `${GOOGLE_PROTOCOL.driveUploadBaseUrl}/files/${encodeURIComponent(existing.id)}` +
          `?uploadType=media&fields=id,name,version,md5Checksum,size`;
        const res = await this._request({
          method: 'PATCH',
          url: patchUrl,
          headers,
          body: dataStr,
        });
        result = (await res.json()) as DriveFileMeta;
      } else {
        const boundary = `sp_gd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const metaPart = JSON.stringify({
          name: fileName,
          parents: [folderId],
          mimeType: 'text/plain',
        });
        const multipartBody =
          `--${boundary}\r\n` +
          `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
          `${metaPart}\r\n` +
          `--${boundary}\r\n` +
          `Content-Type: text/plain; charset=UTF-8\r\n\r\n` +
          `${dataStr}\r\n` +
          `--${boundary}--`;
        const headers = new Headers();
        headers.set('Content-Type', `multipart/related; boundary=${boundary}`);
        const res = await this._request({
          method: 'POST',
          url: `${GOOGLE_PROTOCOL.driveUploadBaseUrl}/files?uploadType=multipart&fields=id,name,version,md5Checksum,size`,
          headers,
          body: multipartBody,
        });
        result = (await res.json()) as DriveFileMeta;
      }

      const rev = this._toRev(result);
      if (!rev) {
        throw new NoRevAPIError('GoogleDrive upload missing version');
      }

      const storedSize =
        result.size !== undefined && !Number.isNaN(Number(result.size))
          ? Number(result.size)
          : undefined;
      assertUploadedSizeMatches(dataStr, storedSize, targetPath);

      return { rev };
    } catch (e) {
      this._mapAndThrow(e, targetPath);
    }
  }

  async removeFile(targetPath: string): Promise<void> {
    const cfg = await this._cfgOrError();
    try {
      const { folderId, fileName } = await this._resolveTargetLocation(
        targetPath,
        cfg,
        false,
      );
      const existing = await this._findFileInFolder(folderId, fileName);
      if (!existing) {
        throw new RemoteFileNotFoundAPIError(targetPath);
      }
      await this._request({
        method: 'DELETE',
        url: `${GOOGLE_PROTOCOL.driveApiBaseUrl}/files/${encodeURIComponent(existing.id)}`,
      });
    } catch (e) {
      this._mapAndThrow(e, targetPath);
    }
  }

  private _toRev(meta: Pick<DriveFileMeta, 'version' | 'md5Checksum'>): string {
    if (meta.version) {
      return String(meta.version);
    }
    return meta.md5Checksum || '';
  }

  private async _resolveTargetLocation(
    targetPath: string,
    cfg: GoogleDrivePrivateCfg,
    createIfMissing: boolean,
  ): Promise<{ folderId: string; fileName: string }> {
    const rootSegments = splitNormalizedSegments(
      cfg.syncFolderPath?.trim() || DEFAULT_SYNC_FOLDER_PATH,
    );
    const targetSegments = splitNormalizedSegments(targetPath);
    if (targetSegments.length === 0) {
      throw new Error('GoogleDrive: empty targetPath');
    }

    const fileName = targetSegments[targetSegments.length - 1];
    const folderSegments = [...rootSegments, ...targetSegments.slice(0, -1)];
    const folderId = await this._ensureFolderChain(folderSegments, createIfMissing);
    return { folderId, fileName };
  }

  private async _ensureFolderChain(
    segments: readonly string[],
    createIfMissing: boolean,
  ): Promise<string> {
    let parentId = 'root';
    let pathAcc = '';

    for (const segment of segments) {
      pathAcc = pathAcc ? `${pathAcc}/${segment}` : segment;
      const cached = this._folderIdCache.get(pathAcc);
      if (cached) {
        parentId = cached;
        continue;
      }

      const inFlight = this._folderEnsureInFlight.get(pathAcc);
      if (inFlight) {
        parentId = await inFlight;
        continue;
      }

      const currentParentId = parentId;
      const currentPathAcc = pathAcc;
      const promise = this._findOrCreateFolder(
        currentParentId,
        segment,
        createIfMissing,
      ).then((id) => {
        this._folderIdCache.set(currentPathAcc, id);
        return id;
      });
      this._folderEnsureInFlight.set(currentPathAcc, promise);

      try {
        parentId = await promise;
      } finally {
        this._folderEnsureInFlight.delete(currentPathAcc);
      }
    }

    return parentId;
  }

  private async _findOrCreateFolder(
    parentId: string,
    name: string,
    createIfMissing: boolean,
  ): Promise<string> {
    const q =
      `'${escapeDriveQueryLiteral(parentId)}' in parents` +
      ` and name = '${escapeDriveQueryLiteral(name)}'` +
      ` and mimeType = '${GOOGLE_PROTOCOL.folderMimeType}'` +
      ` and trashed = false`;
    const findUrl =
      `${GOOGLE_PROTOCOL.driveApiBaseUrl}/files?q=${encodeURIComponent(q)}` +
      `&spaces=drive&orderBy=createdTime+asc&pageSize=1&fields=files(id,name)`;
    const findRes = await this._request({ method: 'GET', url: findUrl });
    const list = (await findRes.json()) as { files?: DriveFileMeta[] };
    const existing = list.files?.[0];
    if (existing?.id) {
      return existing.id;
    }

    if (!createIfMissing) {
      throw new RemoteFileNotFoundAPIError(name);
    }

    const headers = new Headers();
    headers.set('Content-Type', 'application/json');
    const createRes = await this._request({
      method: 'POST',
      url: `${GOOGLE_PROTOCOL.driveApiBaseUrl}/files?fields=id,name`,
      headers,
      body: JSON.stringify({
        name,
        parents: [parentId],
        mimeType: GOOGLE_PROTOCOL.folderMimeType,
      }),
    });
    const created = (await createRes.json()) as DriveFileMeta;
    return created.id;
  }

  private async _findFileInFolder(
    folderId: string,
    fileName: string,
  ): Promise<DriveFileMeta | null> {
    const q =
      `'${escapeDriveQueryLiteral(folderId)}' in parents` +
      ` and name = '${escapeDriveQueryLiteral(fileName)}'` +
      ` and mimeType != '${GOOGLE_PROTOCOL.folderMimeType}'` +
      ` and trashed = false`;
    const url =
      `${GOOGLE_PROTOCOL.driveApiBaseUrl}/files?q=${encodeURIComponent(q)}` +
      `&spaces=drive&orderBy=modifiedTime+desc&pageSize=1&fields=files(id,name,version,md5Checksum,size,modifiedTime)`;
    const res = await this._request({ method: 'GET', url });
    const list = (await res.json()) as { files?: DriveFileMeta[] };
    return list.files?.[0] ?? null;
  }

  private async _getFileMetadata(fileId: string): Promise<DriveFileMeta | null> {
    const res = await this._request({
      method: 'GET',
      url: `${GOOGLE_PROTOCOL.driveApiBaseUrl}/files/${encodeURIComponent(fileId)}?fields=id,name,version,md5Checksum,size,trashed`,
    });
    const meta = (await res.json()) as DriveFileMeta & { trashed?: boolean };
    return meta.trashed ? null : meta;
  }

  private async _cfgOrError(): Promise<GoogleDrivePrivateCfg> {
    const cfg = (await this.privateCfg.load()) || ({} as Partial<GoogleDrivePrivateCfg>);
    if (!cfg.clientId?.trim()) {
      throw new AuthFailSPError('Google Drive OAuth Client ID is missing');
    }
    return cfg as GoogleDrivePrivateCfg;
  }

  private async _clearIfConfigMatches(
    cfg: Partial<GoogleDrivePrivateCfg>,
  ): Promise<void> {
    const current = await this.privateCfg.load();
    if (
      current?.refreshToken === cfg.refreshToken &&
      current?.clientId === cfg.clientId
    ) {
      await this.clearAuthCredentials();
    }
  }

  private async _exchangeAuthCode(
    authCode: string,
    codeVerifier: string,
    redirectUri: string,
    cfg: GoogleDrivePrivateCfg,
  ): Promise<GoogleDrivePrivateCfg> {
    const tokens = await this._requestOAuthToken(
      {
        grantType: 'authorization_code',
        authCode,
        codeVerifier,
        redirectUri,
      },
      cfg,
    );

    if (!tokens.refresh_token && !cfg.refreshToken) {
      this._deps.logger.warn('[GoogleDrive] Token exchange returned no refresh_token');
    }

    return {
      ...cfg,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || cfg.refreshToken,
      tokenExpiresAt: computeTokenExpiresAt(tokens.expires_in),
    };
  }

  private async _refreshAccessTokenIfNeeded(cfg: GoogleDrivePrivateCfg): Promise<string> {
    const now = Date.now();
    if (
      cfg.accessToken &&
      cfg.tokenExpiresAt &&
      cfg.tokenExpiresAt - now > GOOGLE_PROTOCOL.tokenRefreshSkewMs
    ) {
      return cfg.accessToken;
    }

    if (!cfg.refreshToken) {
      throw new MissingRefreshTokenAPIError();
    }

    if (this._tokenRefreshInFlightPromise) {
      return this._tokenRefreshInFlightPromise;
    }

    const refreshPromise = (async () => {
      const tokens = await this._requestOAuthToken(
        {
          grantType: 'refresh_token',
          refreshToken: cfg.refreshToken,
        },
        cfg,
      );

      const currentCfg = await this.privateCfg.load();
      if (!currentCfg) {
        throw new MissingRefreshTokenAPIError();
      }
      if (
        currentCfg.refreshToken !== cfg.refreshToken ||
        currentCfg.clientId !== cfg.clientId
      ) {
        throw new Error('GoogleDrive config changed during token refresh');
      }

      const updatedCfg: GoogleDrivePrivateCfg = {
        ...currentCfg,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || currentCfg.refreshToken,
        tokenExpiresAt: computeTokenExpiresAt(tokens.expires_in),
      };
      await this.privateCfg.setComplete(updatedCfg);
      return updatedCfg.accessToken!;
    })();

    this._tokenRefreshInFlightPromise = refreshPromise;
    try {
      return await refreshPromise;
    } finally {
      if (this._tokenRefreshInFlightPromise === refreshPromise) {
        this._tokenRefreshInFlightPromise = null;
      }
    }
  }

  private async _requestOAuthToken(
    req: OAuthTokenRequest,
    cfg: GoogleDrivePrivateCfg,
  ): Promise<GoogleDriveTokenResponse> {
    const body = new URLSearchParams({
      client_id: cfg.clientId.trim(),
      grant_type: req.grantType,
    });
    if (cfg.clientSecret?.trim()) {
      body.set('client_secret', cfg.clientSecret.trim());
    }
    if (req.grantType === 'authorization_code') {
      if (req.redirectUri) {
        body.set('redirect_uri', req.redirectUri);
      }
      body.set('code', req.authCode || '');
      body.set('code_verifier', req.codeVerifier || '');
    } else {
      body.set('refresh_token', req.refreshToken || '');
    }

    const response = await this._postOAuthToken(
      GOOGLE_PROTOCOL.tokenUrl,
      body,
      req.grantType,
    );

    if (!response.ok) {
      const text = await response.text();
      const { error, errorDescription } = this._parseOAuthError(text);
      this._deps.logger.warn('[GoogleDrive] OAuth token request failed', {
        status: response.status,
        grantType: req.grantType,
        error,
      });

      if (
        (response.status === 400 && error === 'invalid_grant') ||
        response.status === 401
      ) {
        if (req.grantType === 'refresh_token') {
          await this._clearIfConfigMatches({
            refreshToken: req.refreshToken,
            clientId: cfg.clientId,
          });
          throw new MissingRefreshTokenAPIError();
        }
      }

      const tokenError = new HttpNotOkAPIError(response, this._redactSensitive(text));
      if (errorDescription) {
        tokenError.detail = errorDescription.slice(0, 300);
      }
      throw tokenError;
    }

    return (await response.json()) as GoogleDriveTokenResponse;
  }

  private async _postOAuthToken(
    url: string,
    body: URLSearchParams,
    grantType: OAuthTokenRequest['grantType'],
  ): Promise<Response> {
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' }; // eslint-disable-line @typescript-eslint/naming-convention
    if (!this._deps.platformInfo.isNativePlatform) {
      return this._deps.webFetch()(url, { method: 'POST', headers, body });
    }

    // Retry transient native DNS/network errors even on authorization_code:
    // on Android, returning from Chrome Custom Tabs can briefly hit
    // "Unable to resolve host oauth2.googleapis.com" while foreground DNS
    // wakes up, and executeNativeRequestWithRetry never retries HTTP 4xx/5xx.
    const nativeResponse = await executeNativeRequestWithRetry(
      { url, method: 'POST', headers, data: body.toString(), responseType: 'text' },
      {
        executor: this._deps.nativeHttpExecutor,
        logger: this._deps.logger,
        label: '[GoogleDrive]',
      },
    );
    return this._toFetchResponse(nativeResponse);
  }

  private async _request(
    options: {
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      url: string;
      headers?: Headers;
      body?: string;
    },
    isRetry = false,
  ): Promise<Response> {
    const parsed = new URL(options.url);
    if (parsed.protocol !== 'https:' || !GOOGLE_API_HOSTS.has(parsed.hostname)) {
      throw new Error(`GoogleDrive refused request to untrusted host: ${parsed.host}`);
    }

    const cfg = await this._cfgOrError();
    const accessToken = await this._refreshAccessTokenIfNeeded(cfg);

    const requestHeaders = new Headers(options.headers);
    requestHeaders.set('Authorization', `Bearer ${accessToken}`);

    // On native Android WebView (http://localhost origin), unpatched CapacitorWebFetch
    // can fail CORS/preflight or Doze network transitions against Google Drive APIs.
    // Route through CapacitorHttp (nativeHttpExecutor) like Dropbox/SuperSync do.
    const useNativeHttp =
      this._deps.platformInfo.isNativePlatform && !this._deps.platformInfo.isIosNative;

    let response: Response;
    if (useNativeHttp) {
      const headersObj: Record<string, string> = {};
      requestHeaders.forEach((value, key) => {
        headersObj[key] = value;
      });
      const nativeRes = await executeNativeRequestWithRetry(
        {
          url: options.url,
          method: options.method,
          headers: headersObj,
          data: options.body,
          responseType: 'text',
        },
        {
          executor: this._deps.nativeHttpExecutor,
          logger: this._deps.logger,
          label: '[GoogleDrive]',
        },
      );
      response = this._toFetchResponse(nativeRes);
    } else {
      response = await this._deps.webFetch()(options.url, {
        method: options.method,
        headers: requestHeaders,
        body: options.body,
      });
    }

    if (response.status === 401 && !isRetry) {
      try {
        await this._refreshAccessTokenIfNeeded({
          ...cfg,
          tokenExpiresAt: 0,
        });
        return this._request(options, true);
      } catch (refreshErr) {
        if (
          refreshErr instanceof MissingRefreshTokenAPIError ||
          refreshErr instanceof AuthFailSPError
        ) {
          await this._clearIfConfigMatches(cfg);
        }
        throw refreshErr;
      }
    }

    if (response.status === 401) {
      await this._clearIfConfigMatches(cfg);
      throw new AuthFailSPError('GoogleDrive 401');
    }

    if (!response.ok) {
      const responseBody = await response.text();
      throw new HttpNotOkAPIError(response, this._redactSensitive(responseBody));
    }

    return response;
  }

  private _toFetchResponse(nativeRes: NativeHttpResponse): Response {
    if (nativeRes.status < 200 || nativeRes.status > 599) {
      throw new Error(`GoogleDrive native HTTP unexpected status: ${nativeRes.status}`);
    }

    const isNullBodyStatus =
      nativeRes.status === 204 || nativeRes.status === 205 || nativeRes.status === 304;
    let body: string | null = null;
    if (!isNullBodyStatus) {
      const raw = nativeRes.data;
      if (raw === null || raw === undefined) {
        body = '';
      } else if (typeof raw === 'string') {
        body = raw;
      } else {
        body = JSON.stringify(raw);
      }
    }

    const headers = new Headers();
    if (nativeRes.headers) {
      for (const [key, value] of Object.entries(nativeRes.headers)) {
        headers.set(key.toLowerCase(), value);
      }
    }

    return new Response(body, {
      status: nativeRes.status,
      headers,
    });
  }

  private _mapAndThrow(error: unknown, targetPath?: string): never {
    if (
      error instanceof RemoteFileNotFoundAPIError ||
      error instanceof AuthFailSPError ||
      error instanceof NoRevAPIError ||
      error instanceof UploadRevToMatchMismatchAPIError ||
      error instanceof MissingRefreshTokenAPIError ||
      error instanceof TooManyRequestsAPIError
    ) {
      throw error;
    }

    if (error instanceof HttpNotOkAPIError) {
      const status = error.response.status;
      if (status === 404) {
        this._folderIdCache.clear();
        throw new RemoteFileNotFoundAPIError(targetPath);
      }
      if (status === 429) {
        throw new TooManyRequestsAPIError({ status });
      }
      if (status === 403 && error.message.includes('Rate Limit')) {
        throw new TooManyRequestsAPIError({ status });
      }
      if (status === 409 || status === 412) {
        throw new UploadRevToMatchMismatchAPIError(targetPath);
      }
      if (status === 401 || status === 403) {
        throw new AuthFailSPError(`GoogleDrive auth failed (status=${status})`);
      }
    }

    throw error;
  }

  private _parseOAuthError(body: string): {
    error?: string;
    errorDescription?: string;
  } {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      return {
        error: typeof parsed.error === 'string' ? parsed.error : undefined,
        errorDescription:
          typeof parsed['error_description'] === 'string'
            ? parsed['error_description']
            : undefined,
      };
    } catch {
      return {};
    }
  }

  private _redactSensitive(body: string): string {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      for (const key of [
        'code',
        'code_verifier',
        'client_secret',
        'refresh_token',
        'access_token',
        'id_token',
      ]) {
        if (key in parsed) {
          parsed[key] = '[REDACTED]';
        }
      }
      return JSON.stringify(parsed);
    } catch {
      return body;
    }
  }
}
