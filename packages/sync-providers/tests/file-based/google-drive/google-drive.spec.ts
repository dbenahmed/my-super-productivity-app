import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GoogleDrive,
  PROVIDER_ID_GOOGLE_DRIVE,
  type GoogleDriveDeps,
  type GoogleDrivePrivateCfg,
} from '../../../src/google-drive';
import {
  AuthFailSPError,
  RemoteFileNotFoundAPIError,
  UploadRevToMatchMismatchAPIError,
} from '../../../src/errors';
import type { NativeHttpExecutor } from '../../../src/http';
import { generateCodeChallenge } from '../../../src/pkce';
import { createMockCredentialStore } from '../../helpers/credential-store';
import { createMockSyncLogger } from '../../helpers/sync-logger';

const createDriveWithMocks = (
  initialCfg: Partial<GoogleDrivePrivateCfg> | null = {
    clientId: 'client-id-123',
    clientSecret: 'client-secret-456',
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    tokenExpiresAt: Date.now() + 3_600_000,
    syncFolderPath: 'Super Productivity Sync',
  },
  overrides: Partial<GoogleDriveDeps> = {},
): {
  drive: GoogleDrive;
  fetchMock: ReturnType<typeof vi.fn>;
  credentialStore: ReturnType<
    typeof createMockCredentialStore<
      typeof PROVIDER_ID_GOOGLE_DRIVE,
      GoogleDrivePrivateCfg
    >
  >;
  addOAuthState: ReturnType<typeof vi.fn>;
  getRedirectUri: ReturnType<typeof vi.fn>;
} => {
  const credentialStore = createMockCredentialStore<
    typeof PROVIDER_ID_GOOGLE_DRIVE,
    GoogleDrivePrivateCfg
  >();
  let storedCfg: GoogleDrivePrivateCfg | null = initialCfg
    ? ({ ...initialCfg } as GoogleDrivePrivateCfg)
    : null;
  (credentialStore.load as ReturnType<typeof vi.fn>).mockImplementation(
    async () => storedCfg,
  );
  (credentialStore.setComplete as ReturnType<typeof vi.fn>).mockImplementation(
    async (nextCfg: GoogleDrivePrivateCfg) => {
      storedCfg = { ...nextCfg };
    },
  );

  const fetchMock = vi.fn();
  const addOAuthState = vi.fn();
  const getRedirectUri = vi.fn().mockResolvedValue('http://127.0.0.1:51001');
  const resolvedDeps: GoogleDriveDeps = {
    logger: createMockSyncLogger(),
    platformInfo: {
      isNativePlatform: false,
      isAndroidWebView: false,
      isIosNative: false,
    },
    webFetch: () => fetchMock as unknown as typeof fetch,
    credentialStore,
    addOAuthState,
    getRedirectUri,
    nativeHttpExecutor: vi.fn<NativeHttpExecutor>(),
    ...overrides,
  };

  const drive = new GoogleDrive(resolvedDeps);

  return {
    drive,
    fetchMock,
    credentialStore,
    addOAuthState: resolvedDeps.addOAuthState as ReturnType<typeof vi.fn>,
    getRedirectUri: resolvedDeps.getRedirectUri as ReturnType<typeof vi.fn>,
  };
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: new Headers([['Content-Type', 'application/json']]),
  });

describe('GoogleDrive', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('getAuthHelper', () => {
    it('throws AuthFailSPError when clientId is missing', async () => {
      const { drive } = createDriveWithMocks({
        clientId: '   ',
      });

      await expect(drive.getAuthHelper()).rejects.toBeInstanceOf(AuthFailSPError);
    });

    it('requests a fresh redirectUri, PKCE challenge, and state on every consecutive call', async () => {
      let port = 55000;
      const { drive, getRedirectUri, addOAuthState } = createDriveWithMocks(
        { clientId: 'client-id-123' },
        {
          getRedirectUri: vi.fn(async () => `http://127.0.0.1:${++port}`),
        },
      );

      const first = await drive.getAuthHelper();
      const second = await drive.getAuthHelper();

      const firstUrl = new URL(first.authUrl as string);
      const secondUrl = new URL(second.authUrl as string);

      expect(getRedirectUri).toHaveBeenCalledTimes(2);
      expect(firstUrl.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:55001');
      expect(secondUrl.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:55002');
      expect(first.codeVerifier).not.toBe(second.codeVerifier);
      expect(firstUrl.searchParams.get('state')).not.toBe(
        secondUrl.searchParams.get('state'),
      );
      expect(firstUrl.searchParams.get('code_challenge')).toBe(
        await generateCodeChallenge(first.codeVerifier as string),
      );
      expect(addOAuthState).toHaveBeenCalledTimes(2);
      expect(addOAuthState).toHaveBeenNthCalledWith(
        1,
        'googledrive',
        firstUrl.searchParams.get('state'),
      );
    });

    it('exchanges auth code using that helper’s redirectUri, verifier, and clientSecret', async () => {
      const { drive, fetchMock } = createDriveWithMocks({
        clientId: 'client-id-123',
        clientSecret: 'secret-xyz',
      });

      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          expires_in: 3600,
          token_type: 'Bearer',
        }),
      );

      const helper = await drive.getAuthHelper();
      const updatedCfg = (await helper.verifyCodeChallenge!(
        'auth-code-999',
      )) as unknown as GoogleDrivePrivateCfg;

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [tokenUrl, init] = fetchMock.mock.calls[0];
      expect(tokenUrl).toBe('https://oauth2.googleapis.com/token');
      const params = new URLSearchParams(init.body as string);
      expect(params.get('code')).toBe('auth-code-999');
      expect(params.get('code_verifier')).toBe(helper.codeVerifier);
      expect(params.get('redirect_uri')).toBe('http://127.0.0.1:51001');
      expect(params.get('client_id')).toBe('client-id-123');
      expect(params.get('client_secret')).toBe('secret-xyz');
      expect(params.get('grant_type')).toBe('authorization_code');
      expect(updatedCfg.accessToken).toBe('new-access');
      expect(updatedCfg.refreshToken).toBe('new-refresh');
    });
  });

  describe('file operations', () => {
    it('getFileRev returns the file version and throws RemoteFileNotFoundAPIError when missing', async () => {
      const { drive, fetchMock } = createDriveWithMocks();

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ files: [{ id: 'folder-1', name: 'Super Productivity Sync' }] }),
        )
        .mockResolvedValueOnce(
          jsonResponse({ files: [{ id: 'file-1', name: 'SYNC.json', version: '42' }] }),
        );

      const result = await drive.getFileRev('SYNC.json', '');
      expect(result).toEqual({ rev: '42' });

      fetchMock.mockResolvedValueOnce(jsonResponse({ files: [] }));
      await expect(drive.getFileRev('MISSING.json', '')).rejects.toBeInstanceOf(
        RemoteFileNotFoundAPIError,
      );
    });

    it('uploadFile creates a new file when absent and rejects overwriting without matching rev', async () => {
      const { drive, fetchMock } = createDriveWithMocks();

      // 1. Create folder + search returns empty -> multipart POST creates file
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ files: [{ id: 'folder-1', name: 'Super Productivity Sync' }] }),
        )
        .mockResolvedValueOnce(jsonResponse({ files: [] }))
        .mockResolvedValueOnce(
          jsonResponse({ id: 'file-1', name: 'SYNC.json', version: '1', size: '5' }),
        );

      const uploadRes = await drive.uploadFile('SYNC.json', 'hello', null, false);
      expect(uploadRes).toEqual({ rev: '1' });

      // 2. Uploading again with revToMatch=null and isForceOverwrite=false rejects
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ files: [{ id: 'file-1', name: 'SYNC.json', version: '1' }] }),
      );
      await expect(
        drive.uploadFile('SYNC.json', 'world', null, false),
      ).rejects.toBeInstanceOf(UploadRevToMatchMismatchAPIError);

      // 3. Uploading with mismatched revToMatch rejects
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ files: [{ id: 'file-1', name: 'SYNC.json', version: '2' }] }),
      );
      await expect(
        drive.uploadFile('SYNC.json', 'world', '1', false),
      ).rejects.toBeInstanceOf(UploadRevToMatchMismatchAPIError);

      // 4. Uploading with matching revToMatch updates via PATCH
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ files: [{ id: 'file-1', name: 'SYNC.json', version: '2' }] }),
        )
        .mockResolvedValueOnce(
          jsonResponse({ id: 'file-1', name: 'SYNC.json', version: '3', size: '5' }),
        );
      const patchRes = await drive.uploadFile('SYNC.json', 'world', '2', false);
      expect(patchRes).toEqual({ rev: '3' });
    });

    it('downloadFile returns file contents and throws if revision changes mid-download', async () => {
      const { drive, fetchMock } = createDriveWithMocks();

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ files: [{ id: 'folder-1', name: 'Super Productivity Sync' }] }),
        )
        .mockResolvedValueOnce(
          jsonResponse({ files: [{ id: 'file-1', name: 'SYNC.json', version: '7' }] }),
        )
        .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }))
        .mockResolvedValueOnce(
          jsonResponse({ id: 'file-1', name: 'SYNC.json', version: '7' }),
        );

      await expect(drive.downloadFile('SYNC.json')).resolves.toEqual({
        rev: '7',
        dataStr: '{"ok":true}',
      });

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ files: [{ id: 'file-1', name: 'SYNC.json', version: '7' }] }),
        )
        .mockResolvedValueOnce(new Response('{"ok":false}', { status: 200 }))
        .mockResolvedValueOnce(
          jsonResponse({ id: 'file-1', name: 'SYNC.json', version: '8' }),
        );

      await expect(drive.downloadFile('SYNC.json')).rejects.toBeInstanceOf(
        UploadRevToMatchMismatchAPIError,
      );
    });

    it('removeFile deletes an existing file and throws RemoteFileNotFoundAPIError when missing', async () => {
      const { drive, fetchMock } = createDriveWithMocks();

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({ files: [{ id: 'folder-1', name: 'Super Productivity Sync' }] }),
        )
        .mockResolvedValueOnce(
          jsonResponse({ files: [{ id: 'file-1', name: 'OLD.json', version: '1' }] }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));

      await expect(drive.removeFile('OLD.json')).resolves.toBeUndefined();

      fetchMock.mockResolvedValueOnce(jsonResponse({ files: [] }));
      await expect(drive.removeFile('OLD.json')).rejects.toBeInstanceOf(
        RemoteFileNotFoundAPIError,
      );
    });

    it('refreshes access token on 401 and retries the Drive request', async () => {
      const { drive, fetchMock, credentialStore } = createDriveWithMocks({
        clientId: 'client-id-123',
        accessToken: 'stale-access',
        refreshToken: 'valid-refresh',
        tokenExpiresAt: Date.now() + 3_600_000,
      });

      fetchMock
        // Initial folder lookup returns 401
        .mockResolvedValueOnce(jsonResponse({ error: 'invalid_token' }, 401))
        // Refresh token request succeeds
        .mockResolvedValueOnce(
          jsonResponse({
            access_token: 'fresh-access',
            expires_in: 3600,
          }),
        )
        // Retried folder lookup succeeds
        .mockResolvedValueOnce(
          jsonResponse({ files: [{ id: 'folder-1', name: 'Super Productivity Sync' }] }),
        )
        // File lookup succeeds
        .mockResolvedValueOnce(
          jsonResponse({ files: [{ id: 'file-1', name: 'SYNC.json', version: '9' }] }),
        );

      const rev = await drive.getFileRev('SYNC.json', '');
      expect(rev).toEqual({ rev: '9' });
      expect(credentialStore.setComplete).toHaveBeenCalledWith(
        expect.objectContaining({ accessToken: 'fresh-access' }),
      );
    });
  });

  describe('native Android HTTP routing', () => {
    it('routes Drive API calls and 204 deletes through nativeHttpExecutor without calling webFetch', async () => {
      const nativeHttpExecutor = vi
        .fn()
        // Folder lookup (auto-parsed object data like CapacitorHttp)
        .mockResolvedValueOnce({
          status: 200,
          headers: {},
          data: { files: [{ id: 'folder-1', name: 'Super Productivity Sync' }] },
        })
        // Transient network glitch before file lookup succeeds
        .mockRejectedValueOnce(
          Object.assign(new Error('Unable to resolve host "www.googleapis.com"'), {
            code: 'UnknownHostException',
          }),
        )
        // Retried file lookup succeeds
        .mockResolvedValueOnce({
          status: 200,
          headers: {},
          data: { files: [{ id: 'file-1', name: 'SYNC.json', version: '11' }] },
        })
        // File lookup inside removeFile succeeds
        .mockResolvedValueOnce({
          status: 200,
          headers: {},
          data: { files: [{ id: 'file-1', name: 'SYNC.json', version: '11' }] },
        })
        // DELETE returns 204 with null/empty data
        .mockResolvedValueOnce({
          status: 204,
          headers: {},
          data: '',
        });

      const { drive, fetchMock } = createDriveWithMocks(undefined, {
        platformInfo: {
          isNativePlatform: true,
          isAndroidWebView: true,
          isIosNative: false,
        },
        nativeHttpExecutor,
      });

      const rev = await drive.getFileRev('SYNC.json', '');
      expect(rev).toEqual({ rev: '11' });

      await expect(drive.removeFile('SYNC.json')).resolves.toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(nativeHttpExecutor).toHaveBeenCalledTimes(5);
    });

    it('routes auth code token exchange through nativeHttpExecutor on Android', async () => {
      const nativeHttpExecutor = vi.fn().mockResolvedValueOnce({
        status: 200,
        headers: {},
        data: {
          access_token: 'android-access',
          refresh_token: 'android-refresh',
          expires_in: 3600,
        },
      });

      const { drive, fetchMock } = createDriveWithMocks(
        { clientId: 'client-id-123' },
        {
          platformInfo: {
            isNativePlatform: true,
            isAndroidWebView: true,
            isIosNative: false,
          },
          nativeHttpExecutor,
        },
      );

      const helper = await drive.getAuthHelper();
      const cfg = (await helper.verifyCodeChallenge!(
        'android-auth-code',
      )) as unknown as GoogleDrivePrivateCfg;

      expect(fetchMock).not.toHaveBeenCalled();
      expect(nativeHttpExecutor).toHaveBeenCalledTimes(1);
      expect(cfg.accessToken).toBe('android-access');
      expect(cfg.refreshToken).toBe('android-refresh');
    });
  });
});
