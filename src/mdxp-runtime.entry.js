import { ConnectionManager } from './vendor/motrix/background/ConnectionManager.ts';
import { createPairingCodeSource } from './vendor/motrix/background/pairing-code-source.ts';
import { normalizePairingCode, sanitizePairingCodeInput } from './vendor/motrix/background/mbp1/pairing-code.ts';
import { Methods } from '@motrix/mdxp/browser';

const pairing = createPairingCodeSource();
const clientInfo = {
  kind: 'extension',
  name: 'motrix-download-extension',
  version: chrome.runtime.getManifest().version,
  extensionId: chrome.runtime.id,
  browser: 'chromium',
  browserVersion: navigator.userAgent,
  locale: navigator.language || 'zh-CN'
};

const manager = new ConnectionManager({
  clientInfo,
  pairingCodeSource: pairing.provider,
  notify: () => {}
});
void manager.autostart().catch((error) => {
  lastError = error?.message || String(error);
});

let connectFlight = null;
let lastError = '';
const documentGuards = new Map();
const formatListings = new Map();

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) documentGuards.get(tabId)?.abort();
});
chrome.tabs.onRemoved.addListener((tabId) => {
  documentGuards.get(tabId)?.abort();
  documentGuards.delete(tabId);
  for (const [id, proof] of formatListings) if (proof.tabId === tabId) formatListings.delete(id);
});

export function getMdxpState() {
  return {
    state: manager.getState(),
    pairingCode: pairing.getPending(),
    rpc: manager.getRpcStatus(),
    error: lastError || manager.getLastError() || ''
  };
}

export function startMdxpPairing() {
  if (manager.getState() === 'connected') return { ok: true };
  if (connectFlight) return { ok: true, pending: true };
  lastError = '';
  connectFlight = manager.connect({
    allowLaunch: true,
    userInitiated: true,
    allowFirstPair: true
  }).then(() => {
    lastError = '';
  }).catch((error) => {
    lastError = error?.message || String(error);
  }).finally(() => {
    connectFlight = null;
  });
  return { ok: true, pending: true };
}

export function submitMdxpPairingCode(code) {
  const normalized = normalizePairingCode(sanitizePairingCodeInput(String(code || '')));
  if (!normalized) return { ok: false, error: '配对码无效：请输入 Motrix 显示的完整 8 位配对码。' };
  return pairing.submit(normalized)
    ? { ok: true }
    : { ok: false, error: '当前没有等待配对码的请求；请重新点击连接 / 配对。' };
}

export async function mdxpRequest(method, params) {
  if (manager.getState() !== 'connected') {
    throw new Error(`Motrix bridge is not paired (state: ${manager.getState()})`);
  }
  return manager.request(method, params);
}

function createDocumentGuard(tabId, expectedUrl) {
  documentGuards.get(tabId)?.abort();
  const controller = new AbortController();
  const guard = {
    signal: controller.signal,
    assertCurrent() {
      if (controller.signal.aborted) throw new Error('page changed during request');
    },
    async revalidate() {
      guard.assertCurrent();
      const tab = await chrome.tabs.get(tabId);
      if (tab.url !== expectedUrl) {
        controller.abort();
        throw new Error('page changed during request');
      }
    },
    abort: () => controller.abort()
  };
  documentGuards.set(tabId, guard);
  return guard;
}

export async function mdxpMediaFormats(tabId, url) {
  if (!Number.isInteger(tabId) || typeof url !== 'string') throw new Error('invalid page context');
  const tab = await chrome.tabs.get(tabId);
  if (tab.url !== url) throw new Error('page changed; rescan this page');
  const guard = createDocumentGuard(tabId, url);
  const result = await manager.listMediaFormats({ url }, guard);
  guard.assertCurrent();
  const listingId = crypto.randomUUID();
  formatListings.set(listingId, {
    tabId,
    url,
    assertSession: result.assertCurrent,
    entries: result.formats.entries,
    expiresAt: Date.now() + 60_000
  });
  for (const [id, proof] of formatListings) if (proof.expiresAt <= Date.now()) formatListings.delete(id);
  return { formats: result.formats, listingId };
}

export async function mdxpSubmitPage({ tabId, pageUrl, listingId, formatKey }) {
  const proof = formatListings.get(listingId);
  if (!proof || proof.expiresAt <= Date.now() || proof.tabId !== tabId || proof.url !== pageUrl) {
    throw new Error('quality list expired; query formats again');
  }
  proof.assertSession();
  const entry = proof.entries.find((item) => item.key === formatKey);
  if (!entry || !['video', 'audio'].includes(entry.kind)) throw new Error('selected quality is no longer available');
  const guard = createDocumentGuard(tabId, pageUrl);
  await guard.revalidate();
  const tab = await chrome.tabs.get(tabId);
  const origin = new URL(pageUrl).origin;
  const result = await manager.submitDownload({
    source: {
      pageUrl,
      pageTitle: tab.title || pageUrl,
      detectedAt: Date.now(),
      siteHint: new URL(pageUrl).hostname
    },
    selection: {
      kind: 'direct',
      primary: {
        url: pageUrl,
        headers: { Referer: `${origin}/` },
        cookies: [],
        refererPolicy: 'strict-origin-when-cross-origin'
      }
    },
    meta: {
      suggestedFilename: `${new URL(pageUrl).searchParams.get('v') || 'youtube'}.${entry.kind === 'audio' ? 'mp3' : 'mp4'}`,
      // MDXP media-formats keys are the opaque picker tokens Motrix expects
      // echoed here (e.g. "360p" / "mp3"). `label` is display-only and may
      // contain localized text that the resolver cannot map to a format.
      qualityLabel: entry.key,
      ...(entry.sizeBytes ? { estimatedBytes: entry.sizeBytes } : {})
    }
  }, { assertCurrent: guard.assertCurrent, onSubmitting: guard.revalidate });
  guard.assertCurrent();
  return { taskId: result.taskId, qualityLabel: entry.key };
}

export async function mdxpSubmitUrl(url, { pageUrl = '', out = '', headers = {} } = {}) {
  const target = new URL(url);
  if (target.protocol !== 'http:' && target.protocol !== 'https:' && target.protocol !== 'magnet:') {
    throw new Error('Motrix only accepts HTTP, HTTPS, or magnet downloads');
  }
  const page = pageUrl || url;
  const selectionKind = target.protocol === 'magnet:'
    ? 'magnet'
    : /\.m3u8?$/i.test(target.pathname)
    ? 'hls'
    : /\.mpd$/i.test(target.pathname) ? 'dash' : 'direct';
  const safeHeaders = Object.fromEntries((headers || []).map((header) => {
    const at = String(header).indexOf(':');
    if (at <= 0) return ['', ''];
    const name = String(header).slice(0, at).trim();
    const value = String(header).slice(at + 1).trim();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n]/.test(value)) return ['', ''];
    return [name, value];
  }).filter(([name]) => name));
  const primary = {
    url,
    headers: safeHeaders
  };
  const result = await manager.submitDownload({
    source: {
      pageUrl: page,
      pageTitle: out || target.pathname.split('/').filter(Boolean).pop() || target.hostname,
      detectedAt: Date.now(),
      siteHint: new URL(page).hostname
    },
    selection: selectionKind === 'magnet'
      ? { kind: 'magnet', uri: url }
      : {
          kind: selectionKind,
          primary: { ...primary, cookies: [], refererPolicy: 'strict-origin-when-cross-origin' },
          ...(selectionKind === 'hls' ? { container: 'mp4' } : {}),
          ...(selectionKind === 'dash' ? { container: 'mp4' } : {})
        },
    meta: {
      suggestedFilename: out || target.pathname.split('/').filter(Boolean).pop() || 'download',
      qualityLabel: 'auto'
    }
  });
  return { taskId: result.taskId };
}
