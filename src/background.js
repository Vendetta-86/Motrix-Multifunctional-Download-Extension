// Service worker: download takeover + media sniffing + popup bridge.
// State lives in chrome.storage.session (survives worker restarts), never memory only.

import { Aria2Transport, Aria2WsTransport } from './transport.js';
import { getMdxpState, mdxpMediaFormats, mdxpSubmitPage, mdxpSubmitUrl, startMdxpPairing, submitMdxpPairingCode } from './generated/mdxp-runtime.bundle.js';
import { takeoverDownload, DEFAULT_SETTINGS } from './capture.js';
import {
  classifyMediaUrl, inferMimeType, mediaCategory, isNoiseMediaUrl,
  normalizeYouTubeUrl, mediaStreamKey, youtubeItagInfo, isGoogleVideoPlayback,
  parseYouTubePlayerResponse, isYouTubeWatchUrl
} from './media.js';

const TAB_KEY = (tabId) => `media:${tabId}`;

async function getSettings() {
  const stored = await chrome.storage.local.get(['motrixCaptureSettings']);
  return { ...DEFAULT_SETTINGS, ...(stored.motrixCaptureSettings || {}) };
}

function getTransport(settings) {
  // Motrix 2 uses its paired Native Messaging / MDXP bridge by default.
  // Legacy aria2 is opt-in only; silently sending to its unauthenticated
  // endpoint is what caused the old 0 B timeout tasks.
  if (settings.transport === 'legacy-http') {
    return new Aria2Transport({
      endpoint: settings.rpcEndpoint || 'http://127.0.0.1:16800/jsonrpc',
      secret: settings.rpcSecret || ''
    });
  }
  if (settings.transport === 'legacy-ws') return new Aria2WsTransport({
    wsUrl: settings.wsUrl || 'ws://127.0.0.1:16800/jsonrpc',
    secret: settings.rpcSecret || ''
  });
  return {
    ping: async () => getMdxpState().state === 'connected',
    addUri: async (url, opts = {}) => {
      const { taskId } = await mdxpSubmitUrl(url, { pageUrl: opts.referer, out: opts.out, headers: opts.headers || [] });
      return { gid: taskId, deduplicated: false };
    }
  };
}

const downloadsApi = {
  pause: (id) => chrome.downloads.pause(id),
  cancel: (id) => chrome.downloads.cancel(id),
  resume: (id) => chrome.downloads.resume(id)
};

// Notifications are best-effort: Chrome rejects the promise (e.g. when the
// icon cannot be fetched) and an unhandled rejection surfaces in the worker's
// Errors page. Swallow it — a missed notification must never look like a
// failed download.
function safeNotify(title, message) {
  try {
    if (!chrome.notifications) return;
    chrome.notifications.create({
      type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), title, message
    }, () => { void chrome.runtime.lastError; });
  } catch { /* notifications unavailable */ }
}

chrome.runtime.onInstalled.addListener(async () => {
  chrome.contextMenus.create({
    id: 'motrix-capture-link', title: '用 Motrix 下载此链接',
    contexts: ['link'], targetUrlPatterns: ['http://*/*', 'https://*/*']
  });
  chrome.contextMenus.create({
    id: 'motrix-capture-media', title: '用 Motrix 下载此媒体',
    contexts: ['audio', 'video', 'image'], targetUrlPatterns: ['http://*/*', 'https://*/*']
  });
  chrome.contextMenus.create({
    id: 'motrix-capture-page', title: '抓取此页面媒体',
    contexts: ['page']
  });
});

chrome.downloads.onCreated.addListener(async (download) => {
  const settings = await getSettings();
  const result = await takeoverDownload(download, {
    transport: getTransport(settings), api: downloadsApi, settings
  });
  if (result.status === 'taken-over') {
    safeNotify('已交给 Motrix', download.filename || download.url);
  } else if (result.status === 'restored') {
    safeNotify('Motrix 不可用，已恢复浏览器下载', download.filename || download.url);
  }
});

async function recordMedia(tabId, entry) {
  if (!entry?.url || tabId < 0) return;
  const kind = entry.kind || classifyMediaUrl(entry.url, entry.contentType);
  if (!kind || isNoiseMediaUrl(entry.url, entry.contentType)) return;
  // MSE URLs address individual chunks. Keep their signed query untouched;
  // the itag config supplies the full-resource URL used for downloads.
  if (isYouTubeSegmentUrl(entry.url)) return;
  const url = isGoogleVideoPlayback(entry.url) ? entry.url : normalizeYouTubeUrl(entry.url);
  const mimeType = entry.mimeType || inferMimeType(url, entry.contentType);
  const record = {
    kind, url, pageUrl: entry.pageUrl || '',
    mimeType, category: mediaCategory(mimeType),
    itag: youtubeItagInfo(url)?.label || null,
    // 'live' = URL the player actually requested (decrypted, freshest).
    // 'embedded' = ytInitialPlayerResponse fallback (may carry a stale
    // signature). A live capture must never be overwritten by embedded.
    source: entry.source || 'live',
    detectedAt: Date.now()
  };
  const key = TAB_KEY(tabId);
  const stored = await chrome.storage.session.get(key);
  const list = stored[key] || [];
  const idx = list.findIndex(e => mediaStreamKey(e.url) === mediaStreamKey(url));
  if (idx >= 0) {
    // Live (player-requested) captures win over embedded config, but a
    // *newer* embedded refresh must replace an older one — otherwise
    // "重新扫描" could never clear a stale signature.
    if (record.source === 'embedded' && list[idx].source === 'live') return; // keep fresh live URL
    if (record.source === 'embedded' && list[idx].source === 'embedded' && record.detectedAt <= list[idx].detectedAt) return;
    list[idx] = { ...list[idx], ...record, detectedAt: list[idx].detectedAt };
  } else {
    list.unshift(record);
  }
  const trimmed = list.slice(0, 60);
  await chrome.storage.session.set({ [key]: trimmed });
  chrome.action.setBadgeText({ tabId, text: String(Math.min(trimmed.length, 99)) });
}

function isYouTubeSegmentUrl(url) {
  if (!isGoogleVideoPlayback(url)) return false;
  try {
    const params = new URL(url).searchParams;
    return params.has('range') || params.has('sq');
  } catch { return false; }
}

chrome.webRequest.onCompleted.addListener(async (details) => {
  if (details.tabId < 0 || !details.responseHeaders) return;
  const ct = details.responseHeaders.find(h => h.name.toLowerCase() === 'content-type')?.value;
  if (!classifyMediaUrl(details.url, ct)) return;
  await recordMedia(details.tabId, {
    url: details.url, contentType: ct,
    pageUrl: details.initiator || details.documentUrl || ''
  });
}, { urls: ['<all_urls>'] }, ['responseHeaders']);

// MSE fetches videoplayback in small ranges that the player cancels before
// they complete — onCompleted misses them. Capture at request start so the
// itag (quality) is recorded even for cancelled segments.
chrome.webRequest.onBeforeRequest.addListener(async (details) => {
  if (details.tabId < 0 || !isGoogleVideoPlayback(details.url)) return;
  if (!youtubeItagInfo(details.url)) return;
  await recordMedia(details.tabId, { url: details.url, pageUrl: details.documentUrl || '' });
}, { urls: ['*://*.googlevideo.com/videoplayback*'] });

chrome.webNavigation?.onCommitted.addListener(async (details) => {
  if (details.frameId === 0) {
    await chrome.storage.session.remove(TAB_KEY(details.tabId));
    chrome.action.setBadgeText({ tabId: details.tabId, text: '' });
  }
});

// YouTube changes videos with History API navigation and keeps the same tab
// document alive. Retire its previous video's signed URLs before the next
// popup scan so an old itag cannot be mistaken for the current video.
chrome.webNavigation?.onHistoryStateUpdated.addListener(async (details) => {
  if (details.frameId !== 0 || !isYouTubeWatchUrl(details.url)) return;
  await chrome.storage.session.remove(TAB_KEY(details.tabId));
  chrome.action.setBadgeText({ tabId: details.tabId, text: '' });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const settings = await getSettings();
  const transport = getTransport(settings);
  if (info.menuItemId === 'motrix-capture-page' && tab) {
    await chrome.storage.session.set({ [`grab:${tab.id}`]: { requestedAt: Date.now() } });
    return;
  }
  const url = info.linkUrl || info.srcUrl;
  if (!url) return;
  try {
    const { gid } = await transport.addUri(url, { referer: tab?.url });
    safeNotify('已发送到 Motrix', `${url.slice(0, 80)} · GID ${gid}`);
  } catch (err) {
    safeNotify('发送失败', err?.message || String(err));
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (msg.type === 'ping') {
      const settings = await getSettings();
      sendResponse({ ok: await getTransport(settings).ping() });
    } else if (msg.type === 'mdxpStatus') {
      sendResponse(getMdxpState());
    } else if (msg.type === 'mdxpPair') {
      sendResponse(startMdxpPairing());
    } else if (msg.type === 'mdxpPairCode') {
      sendResponse(submitMdxpPairingCode(msg.code));
    } else if (msg.type === 'mdxpFormats') {
      try {
        const result = await mdxpMediaFormats(msg.tabId, msg.url);
        sendResponse({ ok: true, ...result });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    } else if (msg.type === 'mdxpSubmitPage') {
      try {
        const result = await mdxpSubmitPage(msg);
        sendResponse({ ok: true, ...result });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    } else if (msg.type === 'domMedia') {
      // DOM fallback from content.js: <video>/<source> srcs the network
      // listener may have missed (e.g. blob-backed players).
      for (const m of msg.media || []) {
        await recordMedia(sender.tab?.id ?? msg.tabId ?? -1, { url: m.url, pageUrl: msg.pageUrl || sender.url || '' });
      }
      sendResponse({ ok: true });
    } else if (msg.type === 'ytPlayerConfig') {
      // Embedded player config from content.js: full itag list without
      // waiting for MSE segment requests. Parse here so the content script
      // never has to interpret stream URLs.
      for (const fmt of parseYouTubePlayerResponse(msg.data || msg.html)) {
        await recordMedia(sender.tab?.id ?? msg.tabId ?? -1, {
          url: fmt.url, pageUrl: msg.pageUrl || sender.url || '', source: msg.source || 'embedded'
        });
      }
      sendResponse({ ok: true });
    } else if (msg.type === 'clearYouTubeMedia') {
      const tabId = sender.tab?.id ?? msg.tabId;
      if (Number.isInteger(tabId) && tabId >= 0) {
        const key = TAB_KEY(tabId);
        const stored = await chrome.storage.session.get(key);
        const remaining = (stored[key] || []).filter(item => !isGoogleVideoPlayback(item.url));
        if (remaining.length) await chrome.storage.session.set({ [key]: remaining });
        else await chrome.storage.session.remove(key);
        chrome.action.setBadgeText({ tabId, text: remaining.length ? String(remaining.length) : '' });
      }
      sendResponse({ ok: true });
    } else if (msg.type === 'listMedia') {
      const key = TAB_KEY(sender.tab?.id ?? msg.tabId);
      const stored = await chrome.storage.session.get(key);
      sendResponse({ media: stored[key] || [] });
    } else if (msg.type === 'submitMedia') {
      try {
        const { taskId } = await mdxpSubmitUrl(msg.url, {
          out: msg.out, pageUrl: msg.pageUrl, headers: msg.headers || []
        });
        sendResponse({ ok: true, gid: taskId, taskId });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    } else if (msg.type === 'submitBatch') {
      // Submit a planned set of streams (e.g. YouTube video+audio pair),
      // each with its own `out` filename. Partial success is reported per
      // item so the UI never claims a download that aria2 rejected.
      const results = [];
      let items = msg.items || [];
      if (isYouTubeWatchUrl(msg.pageUrl)) {
        sendResponse({ ok: false, results: [{ ok: false, error: 'YouTube 请先连接 Motrix，再从 Motrix 读取画质并选择下载。' }] });
        return;
      }
      for (const item of items) {
        try {
          const headers = Object.entries(item.headers || {}).map(([name, value]) => `${name}: ${value}`);
          const { taskId } = await mdxpSubmitUrl(item.url, { out: item.out, pageUrl: msg.pageUrl, headers });
          results.push({ ...item, ok: true, gid: taskId, taskId });
        } catch (err) {
          results.push({ ...item, ok: false, error: err?.message || String(err) });
        }
      }
      sendResponse({ ok: results.some(r => r.ok), results });
    } else if (msg.type === 'submitPage') {
      // Page URLs (YouTube /watch) are HTML, not downloadable media — sending
      // them to aria2 produced an instant `watch` error task. Refuse here and
      // let the popup download the sniffed itag streams instead.
      sendResponse({ ok: false, error: '页面 URL 不是可下载媒体，请用下方捕获的画质条目下载（或先播放/重新扫描）' });
    } else if (msg.type === 'fetchPlaylist') {
      // Fetch an HLS master / DASH manifest so the popup can show qualities.
      try {
        const res = await fetch(msg.url, { headers: { Referer: msg.pageUrl || '' } });
        sendResponse({ ok: res.ok, text: await res.text(), status: res.status });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    }
  })();
  return true; // async response
});
