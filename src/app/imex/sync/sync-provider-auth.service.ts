import { inject, Injectable } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { HttpNotOkAPIError } from '../../op-log/core/errors/sync-errors';
import { SyncProviderId } from '../../op-log/sync-exports';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { SnackService } from '../../core/snack/snack.service';
import { SyncLog } from '../../core/log';
import { T } from '../../t.const';
import { getErrorTxt } from '../../util/get-error-text';
import { escapeHtml } from '../../util/escape-html';
import { filter } from 'rxjs/operators';
import { IS_ELECTRON } from '../../app.constants';
import { IS_ANDROID_WEB_VIEW } from '../../util/is-android-web-view';
import { validateOAuthState } from './oauth-state.util';
import { OAuthCallbackHandlerService } from './oauth-callback-handler.service';
import { openAndroidLoopbackOAuth } from './loopback-oauth.plugin';
import { DialogGetAndEnterAuthCodeComponent } from './dialog-get-and-enter-auth-code/dialog-get-and-enter-auth-code.component';

const LOOPBACK_OAUTH_TIMEOUT_MS = 3 * 60 * 1000;

@Injectable({
  providedIn: 'root',
})
export class SyncProviderAuthService {
  private _providerManager = inject(SyncProviderManager);
  private _matDialog = inject(MatDialog);
  private _snackService = inject(SnackService);
  private _oauthCallbackHandler = inject(OAuthCallbackHandlerService);
  private _loopbackListenerRegistered = false;
  private readonly _pendingLoopback = new Map<
    string,
    { resolve: (code: string) => void; reject: (err: Error) => void }
  >();

  async configureIfNecessary(
    providerId: SyncProviderId,
    force: boolean,
    onConfigured: () => void,
  ): Promise<{ wasConfigured: boolean }> {
    const provider = await this._providerManager.getProviderById(providerId);

    if (!provider) {
      return { wasConfigured: false };
    }

    if (!provider.getAuthHelper) {
      return { wasConfigured: false };
    }

    if (!force && (await provider.isReady())) {
      SyncLog.warn('Provider already configured');
      return { wasConfigured: false };
    }

    try {
      const { authUrl, codeVerifier, verifyCodeChallenge } =
        await provider.getAuthHelper();
      if (authUrl && codeVerifier && verifyCodeChallenge) {
        let authCode: string | undefined;
        if (
          providerId === SyncProviderId.GoogleDrive &&
          IS_ELECTRON &&
          typeof window.ea?.pluginOAuthStart === 'function' &&
          typeof window.ea?.onPluginOAuthCb === 'function'
        ) {
          authCode = await this._authorizeViaElectronLoopback(authUrl);
        } else if (providerId === SyncProviderId.GoogleDrive && IS_ANDROID_WEB_VIEW) {
          authCode = await this._authorizeViaAndroidLoopback(authUrl);
        } else {
          authCode = await this._matDialog
            .open(DialogGetAndEnterAuthCodeComponent, {
              restoreFocus: true,
              data: {
                providerName: provider.id,
                url: authUrl,
              },
            })
            .afterClosed()
            .toPromise();
        }
        if (authCode) {
          const r = await verifyCodeChallenge(authCode);
          // Preserve existing config (especially encryptKey) when updating auth
          const existingConfig = await provider.privateCfg.load();
          await this._providerManager.setProviderConfig(provider.id, {
            ...existingConfig,
            ...r,
          });
          // NOTE: exec sync afterward; promise not awaited
          setTimeout(() => {
            onConfigured();
          }, 1000);
          return { wasConfigured: true };
        } else {
          return { wasConfigured: false };
        }
      }
    } catch (error) {
      SyncLog.err(`Failed to configure auth for provider ${providerId}:`, error);
      const httpErr = error instanceof HttpNotOkAPIError ? error : null;
      const httpStatus = httpErr?.response.status;
      const isTokenExchangeError = httpStatus === 400;
      const isAuthServiceUnavailable =
        httpStatus !== undefined && httpStatus >= 500 && httpStatus < 600;
      // Dropbox recommends retaining this response ID for support investigations.
      // https://developers.dropbox.com/error-handling-guide#logging
      const providerRequestId =
        providerId === SyncProviderId.Dropbox
          ? httpErr?.response.headers.get('X-Dropbox-Request-Id')
          : null;
      // A OneDrive token-exchange 400 is almost always a misconfigured
      // Microsoft Entra app registration (typically "Allow public client
      // flows" disabled), not a mistyped/expired code — the authorize step
      // already succeeded. Point the user at the registration fix and surface
      // the Azure error detail (AADSTSxxxxx, carried on the UI-only `.detail`)
      // so it is self-diagnosable.
      let msg: string;
      let translateParams: { [key: string]: string } | undefined;
      if (isTokenExchangeError && providerId === SyncProviderId.OneDrive) {
        // Links the website page built from docs/wiki/2.09-Configure-Sync-Backend.md
        msg = T.F.SYNC.S.ONEDRIVE_AUTH_FAILED;
        translateParams = { error: httpErr?.detail || getErrorTxt(error) };
      } else if (isTokenExchangeError && providerId === SyncProviderId.GoogleDrive) {
        const detail = httpErr?.detail || getErrorTxt(error);
        msg = T.F.SYNC.S.AUTH_SETUP_FAILED_WITH_DETAIL;
        translateParams = {
          detail: `HTTP 400${detail ? `: ${detail}` : ''}`.slice(0, 220),
        };
      } else if (isTokenExchangeError) {
        msg = T.F.SYNC.S.INVALID_AUTH_CODE;
      } else if (isAuthServiceUnavailable) {
        translateParams = { status: String(httpStatus) };
        if (providerRequestId) {
          msg = T.F.SYNC.S.AUTH_SERVICE_UNAVAILABLE_WITH_REFERENCE;
          translateParams.reference = escapeHtml(providerRequestId);
        } else {
          msg = T.F.SYNC.S.AUTH_SERVICE_UNAVAILABLE;
        }
      } else {
        const rawDetail = httpStatus
          ? `HTTP ${httpStatus}${httpErr?.detail ? `: ${httpErr.detail}` : ''}`
          : getErrorTxt(error);
        const detail = rawDetail?.trim().slice(0, 220);
        if (detail) {
          msg = T.F.SYNC.S.AUTH_SETUP_FAILED_WITH_DETAIL;
          translateParams = { detail };
        } else {
          msg = T.F.SYNC.S.AUTH_SETUP_FAILED;
        }
      }
      this._snackService.open({
        msg,
        translateParams,
        type: 'ERROR',
        config: { duration: 0 },
      });
      return { wasConfigured: false };
    }
    return { wasConfigured: false };
  }

  private async _authorizeViaElectronLoopback(authUrl: string): Promise<string> {
    if (!this._loopbackListenerRegistered) {
      this._loopbackListenerRegistered = true;
      window.ea.onPluginOAuthCb((data) => {
        if (!data.state) {
          return;
        }
        const pending = this._pendingLoopback.get(data.state);
        if (!pending) {
          return;
        }
        this._pendingLoopback.delete(data.state);
        if (!validateOAuthState('googledrive', data.state)) {
          pending.reject(new Error('Google Drive OAuth state validation failed'));
          return;
        }
        if (data.error) {
          pending.reject(new Error(`Google OAuth error: ${data.error}`));
        } else if (data.code) {
          pending.resolve(data.code);
        } else {
          pending.reject(new Error('Missing authorization code in Google callback'));
        }
      });
    }

    const expectedState = new URL(authUrl).searchParams.get('state') || '';
    if (!expectedState) {
      throw new Error('Missing OAuth state parameter');
    }

    return new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this._pendingLoopback.delete(expectedState);
        reject(new Error('Google sign-in timed out. Please try again.'));
      }, LOOPBACK_OAUTH_TIMEOUT_MS);

      this._pendingLoopback.set(expectedState, {
        resolve: (code) => {
          window.clearTimeout(timer);
          resolve(code);
        },
        reject: (err) => {
          window.clearTimeout(timer);
          reject(err);
        },
      });

      window.ea.pluginOAuthStart(authUrl);
    });
  }

  private async _authorizeViaAndroidLoopback(authUrl: string): Promise<string> {
    const expectedState = new URL(authUrl).searchParams.get('state') || '';
    if (!expectedState) {
      throw new Error('Missing OAuth state parameter');
    }

    return openAndroidLoopbackOAuth({
      authUrl,
      expectedState,
      timeoutMs: LOOPBACK_OAUTH_TIMEOUT_MS,
      validateState: (state) => validateOAuthState('googledrive', state),
      fallbackCallback$: this._oauthCallbackHandler.authCodeReceived$.pipe(
        filter((data) => data.provider === 'googledrive'),
      ),
    });
  }
}
