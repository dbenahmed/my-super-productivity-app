import { Browser } from '@capacitor/browser';
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { Observable, Subscription } from 'rxjs';

export interface LoopbackOAuthCallbackData {
  code?: string;
  error?: string;
  error_description?: string;
  state?: string;
}

export interface LoopbackOAuthPluginInterface {
  prepare(): Promise<{ port: number }>;
  cancel(): Promise<void>;
  addListener(
    eventName: 'oauthCallback',
    listenerFunc: (data: LoopbackOAuthCallbackData) => void,
  ): Promise<PluginListenerHandle>;
}

export const LoopbackOAuth = registerPlugin<LoopbackOAuthPluginInterface>(
  'LoopbackOAuth',
  {
    web: {
      prepare: async (): Promise<{ port: number }> => {
        throw new Error('LoopbackOAuth is only available on Android');
      },
      cancel: async (): Promise<void> => {
        // No-op on non-Android platforms.
      },
      addListener: async (): Promise<PluginListenerHandle> => ({
        remove: async () => {},
      }),
    },
  },
);

const waitForForeground = (maxWaitMs: number = 2500): Promise<void> => {
  if (typeof document === 'undefined' || document.visibilityState === 'visible') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      // Brief settle so Android restores foreground DNS/network before token POST
      window.setTimeout(resolve, 150);
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') {
        finish();
      }
    };
    const timer = window.setTimeout(finish, maxWaitMs);
    document.addEventListener('visibilitychange', onVisibility);
  });
};

export const openAndroidLoopbackOAuth = async (args: {
  authUrl: string;
  expectedState: string;
  timeoutMs: number;
  validateState?: (state: string) => boolean;
  fallbackCallback$?: Observable<{
    code?: string;
    error?: string;
    error_description?: string;
  }>;
}): Promise<string> => {
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let fallbackSub: Subscription | undefined;
    let pluginHandle: PluginListenerHandle | undefined;

    const cleanup = (): void => {
      window.clearTimeout(timer);
      fallbackSub?.unsubscribe();
      void pluginHandle?.remove();
      void LoopbackOAuth.cancel();
    };

    const finishResolve = (code: string): void => {
      if (settled) return;
      settled = true;
      cleanup();
      void waitForForeground().then(() => resolve(code));
    };

    const finishReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const timer = window.setTimeout(() => {
      finishReject(new Error('Google sign-in timed out. Please try again.'));
    }, args.timeoutMs);

    if (args.fallbackCallback$) {
      fallbackSub = args.fallbackCallback$.subscribe((data) => {
        if (data.error) {
          finishReject(new Error(data.error_description || data.error));
        } else if (data.code) {
          finishResolve(data.code);
        } else {
          finishReject(new Error('Missing authorization code in Google callback'));
        }
      });
    }

    void LoopbackOAuth.addListener('oauthCallback', (data) => {
      if (!data.state || data.state !== args.expectedState) {
        return;
      }
      if (args.validateState && !args.validateState(data.state)) {
        finishReject(new Error('Google Drive OAuth state validation failed'));
        return;
      }
      if (data.error) {
        finishReject(new Error(data.error_description || data.error));
      } else if (data.code) {
        finishResolve(data.code);
      } else {
        finishReject(new Error('Missing authorization code in Google callback'));
      }
    })
      .then((handle) => {
        if (settled) {
          void handle.remove();
          return;
        }
        pluginHandle = handle;
        return Browser.open({ url: args.authUrl });
      })
      .catch((err) => {
        finishReject(err instanceof Error ? err : new Error(String(err)));
      });
  });
};
