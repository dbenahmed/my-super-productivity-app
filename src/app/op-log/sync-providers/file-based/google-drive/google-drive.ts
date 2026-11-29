import {
  GoogleDrive as PackageGoogleDrive,
  PROVIDER_ID_GOOGLE_DRIVE,
  type GoogleDriveDeps,
} from '@sp/sync-providers/google-drive';
import { SyncProviderId } from '../../provider.const';
import { SyncCredentialStore } from '../../credential-store.service';
import { OP_LOG_SYNC_LOGGER } from '../../../core/sync-logger.adapter';
import { APP_PROVIDER_PLATFORM_INFO } from '../../platform/app-provider-platform-info';
import { APP_WEB_FETCH } from '../../platform/app-web-fetch';
import { APP_NATIVE_HTTP_EXECUTOR } from '../../platform/capacitor-http-options';
import { addOAuthState } from '../../../../imex/sync/oauth-state.util';
import { LoopbackOAuth } from '../../../../imex/sync/loopback-oauth.plugin';
import { IS_ELECTRON } from '../../../../app.constants';
import { IS_ANDROID_WEB_VIEW } from '../../../../util/is-android-web-view';
import { IS_NATIVE_PLATFORM } from '../../../../util/is-native-platform';

type AssertGoogleDriveId =
  SyncProviderId.GoogleDrive extends typeof PROVIDER_ID_GOOGLE_DRIVE ? true : never;
const _idCheck: AssertGoogleDriveId = true;
void _idCheck;

export type { GoogleDrivePrivateCfg } from '@sp/sync-providers/google-drive';

const getGoogleDriveRedirectUri = async (): Promise<string> => {
  if (IS_ELECTRON && window.ea?.pluginOAuthPrepare) {
    const { port } = await window.ea.pluginOAuthPrepare();
    return `http://127.0.0.1:${port}`;
  }
  if (IS_ANDROID_WEB_VIEW) {
    const { port } = await LoopbackOAuth.prepare();
    return `http://127.0.0.1:${port}`;
  }
  if (IS_NATIVE_PLATFORM) {
    return 'com.super-productivity.app://oauth-callback/googledrive';
  }
  return window.location.origin;
};

export const createGoogleDriveProvider = (): PackageGoogleDrive => {
  const deps: GoogleDriveDeps = {
    logger: OP_LOG_SYNC_LOGGER,
    platformInfo: APP_PROVIDER_PLATFORM_INFO,
    webFetch: APP_WEB_FETCH,
    credentialStore: new SyncCredentialStore(
      SyncProviderId.GoogleDrive,
    ) as GoogleDriveDeps['credentialStore'],
    addOAuthState,
    getRedirectUri: getGoogleDriveRedirectUri,
    nativeHttpExecutor: APP_NATIVE_HTTP_EXECUTOR,
  };
  return new PackageGoogleDrive(deps);
};
