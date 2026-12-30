// Popup: settings, explicit pairing, manual add, and sniffed-media list.

import {
  parseHlsMasterPlaylist, parseDashManifest, pickVariant, formatMediaBytes,
  readableMediaLabel, sortMediaEntries, isYouTubeWatchUrl, youtubeItagInfo
} from './media.js';

const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise((resolve) => chrome.runtime.sendMessage(msg, resolve));

async function loadSettings() {
  const stored = await chrome.storage.local.get(['motrixCaptureSettings']);
  const s = stored.motrixCaptureSettings || {};
  $('enabled').checked = s.enabled !== false;
  $('minSizeKB').value = s.minSizeKB ?? 0;
  $('rpcEndpoint').value = s.rpcEndpoint || 'http://127.0.0.1:16800/jsonrpc';
  $('wsUrl').value = s.wsUrl || 'ws://127.0.0.1:16800/jsonrpc';
  $('rpcSecret').value = s.rpcSecret || '';
  return s;
}

$('save').addEventListener('click', async () => {
  const s = {
    enabled: $('enabled').checked,
    minSizeKB: Number($('minSizeKB').value || 0),
    rpcEndpoint: $('rpcEndpoint').value.trim(),
    wsUrl: $('wsUrl').value.trim(),
    rpcSecret: $('rpcSecret').value
  };
  await chrome.storage.local.set({ motrixCaptureSettings: s });
  await refreshStatus();
});

$('testConn').addEventListener('click', async () => {
  // Test the values currently in the form, not just the saved ones.
  await chrome.storage.local.set({ motrixCaptureSettings: {
    enabled: $('enabled').checked,
    minSizeKB: Number($('minSizeKB').value || 0),
    rpcEndpoint: $('rpcEndpoint').value.trim(),
    wsUrl: $('wsUrl').value.trim(),
    rpcSecret: $('rpcSecret').value
  }});
  await refreshStatus();
});

$('pairMotrix').addEventListener('click', async () => {
  $('pairMotrix').disabled = true;
  $('status').textContent = '正在连接 Motrix…';
  const started = await send({ type: 'mdxpPair' });
  if (!started?.ok) $('status').textContent = `连接失败：${started?.error || '未能启动配对'}`;
  await pollMdxpPairing();
});

$('submitPairingCode').addEventListener('click', async () => {
  const code = $('pairingCode').value;
  const result = await send({ type: 'mdxpPairCode', code });
  if (!result?.ok) {
    $('pairingCodeHint').textContent = result?.error || '配对码未提交；请重新点击连接 / 配对。';
    return;
  }
  $('pairingCode').value = '';
  $('pairingCodeHint').textContent = '正在验证配对码…';
});

$('manualAdd').addEventListener('click', async () => {
  const url = $('manualUrl').value.trim();
  if (!url) return;
  const tabs = await new Promise(resolve => chrome.tabs.query({ active: true, currentWindow: true }, resolve));
  const r = await send({ type: 'submitMedia', url, pageUrl: tabs[0]?.url || url });
  $('manualUrl').value = '';
  alert(r.ok ? `已发送 · GID ${r.gid}` : `发送失败：${r.error}`);
});

async function refreshStatus() {
  const state = await send({ type: 'mdxpStatus' });
  $('status').textContent = state?.state === 'connected'
    ? '● Motrix 浏览器桥已配对'
    : state?.error ? `○ Motrix 未连接：${state.error}` : `○ Motrix 未连接（${state?.state || 'disconnected'}）`;
  $('pairMotrix').disabled = !['disconnected', 'denied', 'connected'].includes(state?.state);
  $('pairingCodeBox').hidden = !state?.pairingCode;
  if (state?.pairingCode) {
    const req = state.pairingCode.request;
    $('pairingCodeHint').textContent = `请在 Motrix 配对窗口确认后输入 8 位配对码（剩余约 ${Math.max(1, Math.ceil(req.timeoutMs / 1000))} 秒）`;
  }
}

async function pollMdxpPairing() {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const state = await send({ type: 'mdxpStatus' });
    await refreshStatus();
    if (state?.state === 'connected' || (state?.state === 'disconnected' && state?.error)) break;
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  await refreshStatus();
  await renderMedia();
}

function truncateUrl(url, max = 90) {
  return url.length > max ? `${url.slice(0, max)}…` : url;
}

function renderMediaItem(item) {
  const div = document.createElement('div');
  div.className = 'item';
  const label = readableMediaLabel(item);
  const badge = item.kind === 'hls' ? 'HLS' : item.kind === 'dash' ? 'DASH' : (item.category || 'file');
  div.innerHTML = `<div><span class="badge">${badge}</span> <strong>${label}</strong></div>
    <div style="word-break:break-all;font-size:11px;color:#888">${truncateUrl(item.url)}</div>`;
  const btn = document.createElement('button');
  btn.textContent = item.kind === 'hls' || item.kind === 'dash' ? '查看画质…' : '下载';
  btn.addEventListener('click', async () => {
    if (item.kind === 'hls' || item.kind === 'dash') await showQualities(item, btn);
    else {
      const r = await send({ type: 'submitMedia', url: item.url, pageUrl: item.pageUrl });
      btn.textContent = r.ok ? `已发送 ${r.gid}` : '失败';
    }
  });
  div.appendChild(btn);
  return div;
}

// YouTube group header: download the best muxed stream, or the
// highest-video + highest-audio pair, in one click. Re-scans first so the
// signed URLs are fresh — stale signatures are the main cause of timeouts.
async function refreshYouTubeStreams(tabId) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', func: () => {
        const formatsFrom = (response) => {
          const data = response?.streamingData;
          if (!data) return [];
          const targetId = new URL(location.href).searchParams.get('v');
          const responseId = response?.videoDetails?.videoId;
          if (targetId && responseId && targetId !== responseId) return [];
          return [...(data.formats || []), ...(data.adaptiveFormats || [])]
            .filter(format => format?.url && format?.itag)
            // MSE entries with these parameters are individual chunks, not a
            // full media URL. Never submit them as a complete download.
            .filter(({ url }) => {
              try {
                const params = new URL(url).searchParams;
                return !params.has('range') && !params.has('sq');
              } catch { return false; }
            })
            .map(({ url, itag }) => ({ url, itag }));
        };
        let response = null;
        try {
          response = document.getElementById('movie_player')?.getPlayerResponse?.()
            || document.querySelector('ytd-player')?.getPlayer?.()?.getPlayerResponse?.()
            || null;
        } catch { response = null; }
        const current = formatsFrom(response);
        const embedded = formatsFrom(window.ytInitialPlayerResponse);
        const targetId = new URL(location.href).searchParams.get('v');
        // Performance entries are chronological; newest signed request wins
        // when the player has already switched an adaptive stream.
        const resources = performance.getEntriesByType('resource').slice().reverse()
          .map(entry => entry.name)
          .filter(url => {
            try {
              const parsed = new URL(url);
              return parsed.hostname.endsWith('googlevideo.com')
                && parsed.pathname.includes('/videoplayback')
                  && parsed.searchParams.has('itag')
                  && parsed.searchParams.get('video_id') === targetId;
            } catch { return false; }
          })
          .map(url => ({ url, itag: Number(new URL(url).searchParams.get('itag')) }))
          .filter(format => Number.isInteger(format.itag) && format.itag > 0);
        return { current, embedded, resources };
      }
    });
    const pageUrl = await new Promise(resolve => chrome.tabs.get(tabId, tab => resolve(tab?.url || '')));
    const playerFormats = result?.result?.current || [];
    const resourceFormats = result?.result?.resources || [];
    const seen = new Set();
    const current = [];
    for (const format of [...playerFormats, ...resourceFormats]) {
      const itag = Number(format?.itag);
      if (!format?.url || !Number.isInteger(itag) || itag < 1 || seen.has(itag)) continue;
      seen.add(itag);
      current.push({ ...format, itag, pageUrl });
    }
    if (current.length) {
      await send({ type: 'ytPlayerConfig', data: { streamingData: { formats: current } }, source: 'live', pageUrl, tabId });
      return current;
    }
    const embedded = (result?.result?.embedded || []).map(format => ({ ...format, pageUrl }));
    if (embedded.length) await send({ type: 'ytPlayerConfig', data: { streamingData: { formats: embedded } }, source: 'embedded', pageUrl, tabId });
    return embedded;
  } catch { return []; }
}

function renderYouTubeQualityPicker(pageUrl, tabId) {
  const div = document.createElement('div');
  div.className = 'item';
  div.innerHTML = '<div><span class="badge">YouTube</span> <strong>由 Motrix 解析画质</strong></div><div style="font-size:11px;color:#666">画质查询和下载提交都走已配对的 Motrix 浏览器桥</div>';
  const btn = document.createElement('button');
  btn.textContent = '读取 Motrix 画质…';
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = '向 Motrix 查询中…';
    const result = await send({ type: 'mdxpFormats', tabId, url: pageUrl });
    if (!result?.ok) {
      btn.textContent = `失败：${result?.error || '连接 Motrix 后重试'}`;
      btn.disabled = false;
      return;
    }
    if (!result.formats?.available || !result.formats.entries?.length) {
      btn.textContent = `Motrix 未返回画质：${result.formats?.reason || '无可用格式'}`;
      btn.disabled = false;
      return;
    }
    btn.remove();
    const list = document.createElement('div');
    for (const entry of result.formats.entries) {
      const row = document.createElement('button');
      row.style.cssText = 'display:block;width:100%;text-align:left;margin:4px 0;padding:6px';
      row.textContent = `${entry.kind === 'audio' ? '音频' : '视频'} · ${entry.label}${entry.sizeBytes ? ` · ${(entry.sizeBytes / 1048576).toFixed(1)} MB` : ''}`;
      row.addEventListener('click', async () => {
        row.disabled = true; row.textContent = `正在交给 Motrix：${entry.label}…`;
        const submitted = await send({ type: 'mdxpSubmitPage', tabId, pageUrl, listingId: result.listingId, formatKey: entry.key });
        row.textContent = submitted?.ok
          ? `已由 Motrix 接收：${submitted.qualityLabel} · ${submitted.taskId}`
          : `失败：${submitted?.error || 'Motrix 提交失败'}`;
        row.disabled = !submitted?.ok;
      });
      list.appendChild(row);
    }
    div.appendChild(list);
  });
  div.appendChild(btn);
  return div;
}

async function showQualities(item, btn) {
  btn.disabled = true; btn.textContent = '解析中…';
  const r = await send({ type: 'fetchPlaylist', url: item.url, pageUrl: item.pageUrl });
  if (!r.ok) { btn.textContent = '解析失败'; btn.disabled = false; return; }
  const variants = item.kind === 'hls'
    ? parseHlsMasterPlaylist(r.text, item.url)
    : parseDashManifest(r.text, item.url);
  const selectable = variants.filter(v => v.uri);
  if (!selectable.length) {
    // Segment-template DASH / media-only HLS: hand the manifest to Motrix for
    // server-side resolution instead of guessing a URL.
    btn.textContent = '交给 Motrix 解析…';
    const resp = await send({ type: 'submitMedia', url: item.url, pageUrl: item.pageUrl });
    btn.textContent = resp.ok ? `已发送 ${resp.gid}` : '失败';
    return;
  }
  const container = document.createElement('div');
  for (const v of selectable) {
    const row = document.createElement('button');
    row.textContent = `${v.label} · ${v.mimeType || v.container || ''}`;
    row.style.display = 'block'; row.style.margin = '4px 0';
    row.addEventListener('click', async () => {
      const resp = await send({ type: 'submitMedia', url: v.uri, pageUrl: item.pageUrl });
      row.textContent = resp.ok ? `✓ ${v.label} ${resp.gid}` : `✗ ${v.label}`;
    });
    container.appendChild(row);
  }
  const parent = btn.parentNode;
  btn.remove();
  parent.appendChild(container);
}

async function renderMedia() {
  const tab = await new Promise(res => chrome.tabs.query({ active: true, currentWindow: true }, t => res(t[0])));
  // The popup can open before the content script's periodic scan has run.
  // Pull the live player response before reading the session list.
  if (tab?.id != null && isYouTubeWatchUrl(tab.url || '')) {
    await refreshYouTubeStreams(tab.id);
  }
  const r = await send({ type: 'listMedia', tabId: tab?.id });
  const media = tab?.url && isYouTubeWatchUrl(tab.url)
    ? r.media.filter(item => item.kind !== 'image' && item.category !== 'image')
    : r.media;
  $('count').textContent = media.length;
  const host = $('media'); host.innerHTML = '';
  if (tab?.url && isYouTubeWatchUrl(tab.url)) {
    const rescanBtn = document.createElement('button');
    rescanBtn.textContent = '⟳ 重新扫描本页';
    rescanBtn.style.cssText = 'width:100%;margin:6px 0;padding:8px';
    rescanBtn.addEventListener('click', async () => {
      rescanBtn.disabled = true; rescanBtn.textContent = '扫描中…';
      try {
        await send({ type: 'clearYouTubeMedia', tabId: tab.id });
        await refreshYouTubeStreams(tab.id);
      } catch { /* content script may not be ready yet */ }
      host.innerHTML = '';
      await renderMedia();
    });
    host.appendChild(rescanBtn);
    const note = document.createElement('p');
    note.style.cssText = 'font-size:12px;color:#666';
    note.textContent = '选择画质后由 Motrix 在本机重新解析并下载，避免使用过期的 googlevideo 签名链接。';
    host.appendChild(note);
    host.appendChild(renderYouTubeQualityPicker(tab.url, tab.id));
  }
  const visibleMedia = tab?.url && isYouTubeWatchUrl(tab.url)
    ? media.filter(item => !youtubeItagInfo(item.url))
    : media;
  if (!visibleMedia.length) {
    const empty = document.createElement('p');
    empty.textContent = tab?.url && isYouTubeWatchUrl(tab.url)
      ? '可从上方让 Motrix 读取当前视频画质。'
      : '未嗅探到可下载媒体。';
    host.appendChild(empty);
    return;
  }
  for (const { group } of sortMediaEntries(visibleMedia)) {
    for (const item of group) host.appendChild(renderMediaItem(item));
  }
}

await loadSettings();
await refreshStatus();
await renderMedia();
