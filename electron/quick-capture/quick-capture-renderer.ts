interface QuickCaptureBridge {
  submitTask: (payload: {
    title: string;
    notes?: string;
    target: 'inbox' | 'today';
    keepOpen?: boolean;
  }) => void;
  openInbox: () => void;
  close: () => void;
  onFocusInput: (callback: () => void) => () => void;
}

(() => {
  const api = (window as unknown as { quickCaptureAPI?: QuickCaptureBridge })
    .quickCaptureAPI;
  const titleInput = document.getElementById('task-title') as HTMLInputElement | null;
  const notesInput = document.getElementById('task-notes') as HTMLInputElement | null;
  const statusEl = document.getElementById('status-msg');
  const inboxBtn = document.getElementById('target-inbox');
  const todayBtn = document.getElementById('target-today');
  const openInboxBtn = document.getElementById('open-inbox-btn');

  if (!api || !titleInput || !notesInput) {
    return;
  }

  let target: 'inbox' | 'today' = 'inbox';
  let statusTimer: ReturnType<typeof setTimeout> | null = null;

  const setTarget = (next: 'inbox' | 'today'): void => {
    target = next;
    inboxBtn?.classList.toggle('is-active', next === 'inbox');
    todayBtn?.classList.toggle('is-active', next === 'today');
    titleInput.focus();
  };

  const showStatus = (msg: string): void => {
    if (!statusEl) {
      return;
    }
    statusEl.textContent = msg;
    if (statusTimer) {
      clearTimeout(statusTimer);
    }
    statusTimer = setTimeout(() => {
      statusEl.textContent = '';
    }, 1500);
  };

  const submit = (keepOpen: boolean): void => {
    const title = titleInput.value.trim();
    if (!title) {
      return;
    }
    const notes = notesInput.value.trim();
    api.submitTask({
      title,
      notes: notes || undefined,
      target,
      keepOpen,
    });
    titleInput.value = '';
    notesInput.value = '';
    if (keepOpen) {
      showStatus(target === 'today' ? 'Saved to Today' : 'Saved to Inbox');
      titleInput.focus();
    }
  };

  inboxBtn?.addEventListener('click', () => setTarget('inbox'));
  todayBtn?.addEventListener('click', () => setTarget('today'));
  openInboxBtn?.addEventListener('click', () => api.openInbox());

  document.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      api.close();
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'i') {
      ev.preventDefault();
      api.openInbox();
      return;
    }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      submit(ev.ctrlKey || ev.metaKey);
    }
  });

  api.onFocusInput(() => {
    titleInput.focus();
    titleInput.select();
  });
})();
