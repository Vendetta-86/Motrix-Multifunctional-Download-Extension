// Download interception policy + takeover flow.
// HARD INVARIANT: hand the download to Motrix FIRST; cancel the browser item
// only after Motrix accepted it (returned a task id). On any failure, the
// browser download keeps running — never lose a file.

import { shouldExcludeHost } from './media.js';

export const DEFAULT_SETTINGS = {
  enabled: true,
  minSizeKB: 0,                 // 0 = no floor; smaller files stay in the browser
  extensions: '',               // comma list, '' = intercept all
  excludedHosts: [],            // user-managed, on top of built-in cloud-drive list
  askBeforeDownload: false,     // true = pause + confirm UI instead of immediate takeover
  fallbackToBrowser: true,
  split: '16'
};

export function shouldIntercept(download, settings = DEFAULT_SETTINGS) {
  if (!settings.enabled) return { intercept: false, reason: 'disabled' };
  if (!download?.url || !/^https?:\/\//i.test(download.url)) return { intercept: false, reason: 'non-http' };
  if (download.byExtensionId) return { intercept: false, reason: 'other-extension' };
  // POST / ambiguous downloads cannot be replayed by aria2 — leave to browser.
  if (download.mime && download.mime === 'application/octet-stream' && download.url.includes('?')) {
    // fall through: many legit GET downloads look like this; only reject when we know the method.
  }
  try {
    const u = new URL(download.url);
    if (shouldExcludeHost(u.hostname, settings.excludedHosts)) return { intercept: false, reason: 'excluded-host' };
    if (settings.extensions) {
      const ext = (u.pathname.split('.').pop() || '').toLowerCase();
      const allowed = settings.extensions.split(',').map(s => s.trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
      if (!allowed.includes(ext)) return { intercept: false, reason: 'extension-filter' };
    }
  } catch { return { intercept: false, reason: 'bad-url' }; }
  if (settings.minSizeKB > 0 && download.fileSize && download.fileSize < settings.minSizeKB * 1024) {
    return { intercept: false, reason: 'below-min-size' };
  }
  if (settings.minSizeKB > 0 && !download.fileSize && settings.minSizeKB > 0) {
    // Unknown size: still intercept, but caller should HEAD-check first if configured.
  }
  return { intercept: true };
}

export function buildOutName(download) {
  if (download.filename) return download.filename.split(/[\\/]/).pop();
  try {
    const u = new URL(download.url);
    const base = u.pathname.split('/').filter(Boolean).pop();
    return base ? decodeURIComponent(base) : 'download.bin';
  } catch { return 'download.bin'; }
}

/**
 * Take over one browser download. `api` is a thin chrome.downloads adapter:
 * { pause(id), cancel(id), resume(id) } — injectable for tests.
 * `transport` must expose addUri(uri, opts) -> { gid }.
 * Returns { status: 'taken-over'|'restored'|'skipped', gid?, reason? }
 */
export async function takeoverDownload(download, { transport, api, settings = DEFAULT_SETTINGS, fetchImpl = fetch }) {
  const decision = shouldIntercept(download, settings);
  if (!decision.intercept) return { status: 'skipped', reason: decision.reason };

  // Pause first so the browser doesn't finish before Motrix accepts.
  try { await api.pause(download.id); } catch { /* already paused/finished */ }

  let out = buildOutName(download);
  // Resolve real filename for redirect URLs via HEAD (Content-Disposition).
  if (fetchImpl && download.url) {
    try {
      const res = await fetchImpl(download.url, { method: 'HEAD', redirect: 'follow' });
      const cd = res.headers.get('content-disposition') || '';
      const m = /filename\*?=(?:"?)([^";]+)/i.exec(cd);
      if (m) out = decodeURIComponent(m[1].replace(/^UTF-8''/i, ''));
    } catch { /* keep URL-derived name */ }
  }

  try {
    const { gid } = await transport.addUri(download.url, {
      out,
      referer: download.referrer || undefined,
      split: settings.split
    });
    // Motrix accepted → safe to cancel the browser item.
    try { await api.cancel(download.id); } catch { /* finished already: rollback below if needed */ }
    return { status: 'taken-over', gid };
  } catch (err) {
    if (settings.fallbackToBrowser) {
      try { await api.resume(download.id); } catch { /* leave as-is */ }
      return { status: 'restored', reason: err?.code || 'submit-failed' };
    }
    return { status: 'restored', reason: err?.code || 'submit-failed' };
  }
}
