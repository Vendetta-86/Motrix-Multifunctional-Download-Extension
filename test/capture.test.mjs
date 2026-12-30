import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldIntercept, takeoverDownload, DEFAULT_SETTINGS } from '../src/capture.js';

const dl = (over = {}) => ({
  id: 1, url: 'https://example.com/file.iso', filename: 'file.iso',
  fileSize: 1024 * 1024, mime: 'application/x-iso9660-image', ...over
});

test('shouldIntercept: gates', () => {
  assert.equal(shouldIntercept(dl(), DEFAULT_SETTINGS).intercept, true);
  assert.equal(shouldIntercept(dl(), { ...DEFAULT_SETTINGS, enabled: false }).reason, 'disabled');
  assert.equal(shouldIntercept(dl({ url: 'blob:https://x/1' }), DEFAULT_SETTINGS).reason, 'non-http');
  assert.equal(shouldIntercept(dl({ url: 'https://pan.baidu.com/s/abc' }), DEFAULT_SETTINGS).reason, 'excluded-host');
  assert.equal(shouldIntercept(dl({ fileSize: 10 }), { ...DEFAULT_SETTINGS, minSizeKB: 100 }).reason, 'below-min-size');
  assert.equal(shouldIntercept(dl(), { ...DEFAULT_SETTINGS, extensions: 'zip,exe' }).reason, 'extension-filter');
});

test('takeoverDownload: cancels browser ONLY after Motrix accepts', async () => {
  const order = [];
  const transport = { addUri: async () => { order.push('addUri'); return { gid: 'abc' }; } };
  const api = {
    pause: async () => order.push('pause'),
    cancel: async () => order.push('cancel'),
    resume: async () => order.push('resume')
  };
  const r = await takeoverDownload(dl(), { transport, api, settings: DEFAULT_SETTINGS, fetchImpl: undefined });
  assert.equal(r.status, 'taken-over');
  assert.deepEqual(order, ['pause', 'addUri', 'cancel']);
});

test('takeoverDownload: submit failure restores browser download, never cancels', async () => {
  const order = [];
  const transport = { addUri: async () => { throw Object.assign(new Error('unreachable'), { code: 'RPC_UNREACHABLE' }); } };
  const api = {
    pause: async () => order.push('pause'),
    cancel: async () => order.push('cancel'),
    resume: async () => order.push('resume')
  };
  const r = await takeoverDownload(dl(), { transport, api, settings: DEFAULT_SETTINGS, fetchImpl: undefined });
  assert.equal(r.status, 'restored');
  assert.deepEqual(order, ['pause', 'resume']);
});
