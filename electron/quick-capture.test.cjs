const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Stub Electron so we can unit-test pure payload normalization without a GUI
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { on: () => {} },
      BrowserWindow: class {},
      ipcMain: { on: () => {} },
      screen: {},
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const { normalizeQuickCapturePayload } = require('./quick-capture/quick-capture');

test('normalizeQuickCapturePayload defaults target to inbox and trims text', () => {
  const result = normalizeQuickCapturePayload({
    title: '  Follow up with Alex @tomorrow  ',
    notes: '  Send contract draft  ',
  });
  assert.deepEqual(result, {
    title: 'Follow up with Alex @tomorrow',
    notes: 'Send contract draft',
    target: 'inbox',
    keepOpen: false,
  });
});

test('normalizeQuickCapturePayload honors today target and keepOpen', () => {
  const result = normalizeQuickCapturePayload({
    title: 'Ship release',
    notes: '   ',
    target: 'today',
    keepOpen: true,
  });
  assert.deepEqual(result, {
    title: 'Ship release',
    notes: undefined,
    target: 'today',
    keepOpen: true,
  });
});

test('normalizeQuickCapturePayload rejects empty or malformed payloads', () => {
  assert.equal(normalizeQuickCapturePayload(null), null);
  assert.equal(normalizeQuickCapturePayload({}), null);
  assert.equal(normalizeQuickCapturePayload({ title: '   ' }), null);
  assert.equal(normalizeQuickCapturePayload({ title: 123 }), null);
});
