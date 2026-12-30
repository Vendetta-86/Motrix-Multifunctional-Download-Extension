// Top-frame only: DOM fallback scan + Performance API resource scan + grab button.
// Never exposes stream URLs/Cookies to page JS — only short labels (name/resolution).
(() => {
  if (window.top !== window) return;

  // After the extension is reloaded/updated, already-injected scripts become
  // orphans: chrome.runtime calls throw "Extension context invalidated".
  // Guard every call and stop the timers once the context is gone.
  let dead = false;
  const alive = () => !dead && Boolean(chrome?.runtime?.id);
  const safeSend = (msg) => {
    if (!alive()) return;
    try {
      chrome.runtime.sendMessage(msg, () => { void chrome.runtime.lastError; });
    } catch {
      dead = true;
      clearInterval(timerId);
      clearTimeout(firstScanId);
    }
  };

  const send = (media) => { if (media.length) safeSend({ type: 'domMedia', media }); };

  const scanDom = () => {
    const found = [];
    document.querySelectorAll('video, audio').forEach(el => {
      if (el.currentSrc) found.push({ url: el.currentSrc, tag: el.tagName.toLowerCase() });
      el.querySelectorAll('source').forEach(s => { if (s.src) found.push({ url: s.src, tag: 'source' }); });
    });
    send(found);
  };

  // MSE segments may bypass / get cancelled before webRequest.onCompleted.
  // The Performance API records every resource the player actually fetched,
  // so this is the reliable fallback for videoplayback itag streams.
  const MEDIA_EXT = /\.(mp4|m4v|webm|mkv|mov|mp3|m4a|aac|flac|ogg|opus|m3u8|mpd)(\?|#|$)/i;
  const scanPerformance = () => {
    const found = [];
    for (const e of performance.getEntriesByType('resource')) {
      const name = e.name;
      if (!/^https?:\/\//i.test(name)) continue;
      if (name.includes('googlevideo.com') && name.includes('/videoplayback') && /[?&]itag=\d+/.test(name)) {
        found.push({ url: name, tag: 'perf-yt' });
      } else if (MEDIA_EXT.test(name)) {
        found.push({ url: name, tag: 'perf' });
      }
    }
    send(found);
  };

  const scan = () => { scanDom(); scanPerformance(); scanPlayerConfig(); };

  // Prefer the live player response. YouTube is an SPA, so the initial HTML
  // script can describe an earlier video after in-page navigation.
  const scanPlayerConfig = () => {
    const live = [];
    try {
      const player = document.getElementById('movie_player');
      const response = player?.getPlayerResponse?.()
        || document.querySelector('ytd-player')?.getPlayer?.()?.getPlayerResponse?.();
      if (response?.streamingData) live.push(response);
    } catch { /* player not initialized yet */ }
    try {
      if (window.ytInitialPlayerResponse?.streamingData) live.push(window.ytInitialPlayerResponse);
    } catch { /* page replaced the global during navigation */ }
    if (live.length) {
      safeSend({ type: 'ytPlayerConfig', data: live, source: 'live' });
      return;
    }

    // Before the player API is ready, fall back to the embedded HTML config.
    const scripts = document.querySelectorAll('script');
    for (const s of scripts) {
      const t = s.textContent || '';
      if (t.includes('ytInitialPlayerResponse')) {
        safeSend({ type: 'ytPlayerConfig', html: t, source: 'embedded' });
        return;
      }
    }
  };

  const button = document.createElement('button');
  button.id = 'motrix-capture-grab';
  button.textContent = '⤓ Motrix';
  button.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;background:#2563eb;color:#fff;border:0;border-radius:999px;padding:10px 16px;font:600 14px system-ui;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.3)';
  button.addEventListener('click', () => { scan(); safeSend({ type: 'openPopup' }); });
  document.addEventListener('DOMContentLoaded', () => document.body.appendChild(button), { once: true });
  const firstScanId = setTimeout(scan, 3000);
  const timerId = setInterval(() => { if (!document.hidden && alive()) { scanPerformance(); scanPlayerConfig(); } }, 2000);
})();
