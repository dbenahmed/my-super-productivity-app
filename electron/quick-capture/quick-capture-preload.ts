import { contextBridge, ipcRenderer } from 'electron';

export interface QuickCapturePayload {
  title: string;
  notes?: string;
  target: 'inbox' | 'today';
  keepOpen?: boolean;
}

contextBridge.exposeInMainWorld('quickCaptureAPI', {
  submitTask: (payload: QuickCapturePayload) => {
    ipcRenderer.send('quick-capture-submit', payload);
  },
  openInbox: () => {
    ipcRenderer.send('quick-capture-open-inbox');
  },
  close: () => {
    ipcRenderer.send('quick-capture-close');
  },
  onFocusInput: (callback: () => void) => {
    const listener = (): void => callback();
    ipcRenderer.on('quick-capture-focus', listener);
    return () => {
      ipcRenderer.removeListener('quick-capture-focus', listener);
    };
  },
});
