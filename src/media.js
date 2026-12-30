// Media classification + HLS/DASH variant parsing.
// Pure functions only — no chrome.* access — so they unit-test under node:test.

const HLS_CT = /(?:application\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl)|audio\/(?:x-mpegurl|mpegurl))/i;
const DASH_CT = /application\/dash\+xml/i;
const DIRECT_CT = /^(audio|image|video)\//i;

const EXTENSION_MIME = {
  mp4: 'video/mp4', m4v: 'video/x-m4v', webm: 'video/webm', mov: 'video/quicktime',
  avi: 'video/x-msvideo', mkv: 'video/x-matroska', mpeg: 'video/mpeg', mpg: 'video/mpeg',
  ogv: 'video/ogg', m2ts: 'video/mp2t', '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav',
  flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', weba: 'audio/webm',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp'
};
// Segment-only resources are noise on HLS/DASH pages: never surface them as downloads.
const SEGMENT_EXTS = new Set(['ts', 'm4s', 'm4v-seg']);

// YouTube `videoplayback` itag table (the only thing MSE exposes on the wire).
// `muxed: true` = single file with video+audio; otherwise adaptive (video-only
// or audio-only) and Motrix+ffmpeg must merge the tracks.
const YT_ITAGS = {
  18: { height: 360, container: 'mp4', muxed: true, label: '360p' },
  22: { height: 720, container: 'mp4', muxed: true, label: '720p' },
  37: { height: 1080, container: 'mp4', muxed: true, label: '1080p' },
  38: { height: 3072, container: 'mp4', muxed: true, label: '4320p' },
  43: { height: 360, container: 'webm', muxed: true, label: '360p' },
  44: { height: 480, container: 'webm', muxed: true, label: '480p' },
  45: { height: 720, container: 'webm', muxed: true, label: '720p' },
  46: { height: 1080, container: 'webm', muxed: true, label: '1080p' },
  133: { height: 240, container: 'mp4', label: '240p' },
  134: { height: 360, container: 'mp4', label: '360p' },
  135: { height: 480, container: 'mp4', label: '480p' },
  136: { height: 720, container: 'mp4', label: '720p' },
  137: { height: 1080, container: 'mp4', label: '1080p' },
  138: { height: 2160, container: 'mp4', label: '2160p' },
  139: { audioKbps: 48, container: 'm4a', audio: true, label: '48 kbps' },
  140: { audioKbps: 128, container: 'm4a', audio: true, label: '128 kbps' },
  141: { audioKbps: 256, container: 'm4a', audio: true, label: '256 kbps' },
  171: { audioKbps: 128, container: 'weba', audio: true, label: '128 kbps' },
  242: { height: 240, container: 'webm', label: '240p' },
  243: { height: 360, container: 'webm', label: '360p' },
  244: { height: 480, container: 'webm', label: '480p' },
  247: { height: 720, container: 'webm', label: '720p' },
  248: { height: 1080, container: 'webm', label: '1080p' },
  249: { audioKbps: 50, container: 'weba', audio: true, label: '50 kbps' },
  250: { audioKbps: 70, container: 'weba', audio: true, label: '70 kbps' },
  251: { audioKbps: 160, container: 'weba', audio: true, label: '160 kbps' },
  266: { height: 2160, container: 'webm', label: '2160p' },
  278: { height: 144, container: 'webm', label: '144p' },
  302: { height: 144, container: 'webm', label: '144p 60fps' },
  303: { height: 240, container: 'webm', label: '240p 60fps' },
  308: { height: 144, container: 'webm', label: '144p 60fps' },
  313: { height: 2160, container: 'webm', label: '2160p 60fps' },
  399: { height: 720, container: 'webm', label: '720p AV1' },
  400: { height: 1080, container: 'webm', label: '1080p AV1' },
  401: { height: 1440, container: 'webm', label: '1440p AV1' },
  402: { height: 2160, container: 'webm', label: '2160p AV1' },
  403: { height: 2160, container: 'webm', label: '2160p HDR AV1' },
  404: { height: 1440, container: 'webm', label: '1440p HDR AV1' },
  405: { height: 2160, container: 'webm', label: '2160p 60fps HDR AV1' },
  406: { height: 1440, container: 'webm', label: '1440p 60fps HDR AV1' },
  407: { height: 2160, container: 'webm', label: '2160p 60fps HDR AV1' },
  408: { height: 1080, container: 'webm', label: '1080p 60fps' },
  409: { height: 1440, container: 'webm', label: '1440p 60fps' },
  410: { height: 2160, container: 'webm', label: '2160p 60fps' },
  411: { height: 2160, container: 'webm', label: '2160p 60fps HDR' },
  412: { height: 1440, container: 'webm', label: '1440p 60fps HDR' },
  413: { height: 2160, container: 'webm', label: '2160p 60fps HDR AV1' },
  414: { height: 1440, container: 'webm', label: '1440p 60fps HDR AV1' },
  415: { height: 2160, container: 'webm', label: '2160p 60fps HDR AV1' },
  416: { height: 2160, container: 'webm', label: '2160p 60fps HDR AV1' }
};

function parseUrl(url) {
  try { return new URL(url); } catch { return null; }
}

function hostOf(url) {
  return parseUrl(url)?.hostname.toLowerCase() || '';
}

export function isGoogleVideoPlayback(url) {
  const u = parseUrl(url);
  return Boolean(u && u.hostname.toLowerCase().endsWith('googlevideo.com') && u.pathname.includes('/videoplayback'));
}

function youtubeItag(url) {
  const raw = parseUrl(url)?.searchParams.get('itag');
  return raw ? Number(raw) : null;
}

export function youtubeVideoId(url) {
  const u = parseUrl(url);
  if (!u) return null;
  if (u.hostname.toLowerCase().endsWith('googlevideo.com')) return u.searchParams.get('video_id');
  if (u.pathname === '/watch') return u.searchParams.get('v');
  const short = u.pathname.match(/^\/(?:shorts|embed|live)\/([^/?#]+)/);
  return short ? short[1] : null;
}

export function isYouTubeWatchUrl(url) {
  const u = parseUrl(url);
  return Boolean(u && u.hostname.toLowerCase().replace(/^www\./, '') === 'youtube.com' && u.pathname === '/watch' && Boolean(u.searchParams.get('v')));
}

export function youtubeItagInfo(url) {
  const itag = youtubeItag(url);
  return itag ? YT_ITAGS[itag] || null : null;
}

/**
 * MSE requests carry `range=` / `sq=` segment parameters that make every
 * chunk look like a different URL. Strip them so one itag becomes one entry
 * and the stored URL fetches the full stream instead of a single chunk.
 */
export function normalizeYouTubeUrl(url) {
  const u = parseUrl(url);
  if (!u || !isGoogleVideoPlayback(u.href)) return url;
  u.searchParams.delete('range');
  u.searchParams.delete('sq');
  return u.href;
}

export function mediaStreamKey(url) {
  if (isGoogleVideoPlayback(url)) {
    const id = youtubeVideoId(url) || 'unknown';
    return `yt:${id}:${youtubeItag(url) ?? 'unknown'}`;
  }
  return normalizeYouTubeUrl(url);
}

/**
 * Parse YouTube's embedded `ytInitialPlayerResponse` JSON. The page ships
 * the full format list in its initial HTML, so this works even before any
 * MSE segment request fires — the most reliable sniff path for YouTube.
 * Returns [{ url, itag }] for every stream carrying a real `url`.
 * Accepts a parsed object or a raw HTML/JSON string.
 */
export function parseYouTubePlayerResponse(input) {
  let data = input;
  if (typeof input === 'string') {
    // Extract by brace depth, not a lazy regex: JSON contains `};` inside
    // nested objects, and `textContent` carries no `</script>` terminator.
    const at = input.indexOf('ytInitialPlayerResponse');
    if (at < 0) return [];
    const start = input.indexOf('{', at);
    if (start < 0) return [];
    // String-aware brace counting: signature URLs contain `}` and escaped
    // quotes; counting braces inside strings truncates the JSON early and
    // JSON.parse then fails, dropping every format.
    let depth = 0, end = -1, inStr = false, esc = false;
    for (let i = start; i < input.length; i++) {
      const c = input[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) return [];
    try { data = JSON.parse(input.slice(start, end + 1)); } catch { return []; }
  }
  const list = Array.isArray(data) ? data : [data];
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    const sd = entry?.streamingData;
    if (!sd) continue;
    for (const fmt of [...(sd.formats || []), ...(sd.adaptiveFormats || [])]) {
      if (!fmt?.url || !fmt?.itag || seen.has(fmt.itag)) continue;
      seen.add(fmt.itag);
      out.push({ url: fmt.url, itag: fmt.itag });
    }
  }
  return out;
}

/**
 * Plan a YouTube download from a group of captured itag entries (same
 * video_id). Never submit a bare videoplayback URL: aria2 names the file
 * `videoplayback` and a video-only stream has no audio. Pick the highest
 * muxed format if one exists; otherwise pair the highest video-only stream
 * with the highest audio stream and name both files after the video_id.
 * Returns [{ url, out, role: 'muxed'|'video'|'audio' }] (video first).
 */
export function planYouTubeDownload(group) {
  const items = group
    .map(e => ({ entry: e, info: youtubeItagInfo(e.url) }))
    .filter(x => x.info);
  if (!items.length) return [];
  // Some videoplayback URLs carry no `video_id` param; fall back to any
  // entry in the group that does (or its watch page URL) before using a
  // generic name — items[0] alone may be a bare embedded URL.
  const id = items.map(x => youtubeVideoId(x.entry.url) || youtubeVideoId(x.entry.pageUrl)).find(Boolean) || 'youtube';
  const muxed = items.filter(x => x.info.muxed)
    .sort((a, b) => (b.info.height || 0) - (a.info.height || 0))[0];
  if (muxed) return [{ url: muxed.entry.url, out: `${id}.${muxed.info.container}`, role: 'muxed' }];
  const video = items.filter(x => !x.info.audio)
    .sort((a, b) => (b.info.height || 0) - (a.info.height || 0))[0];
  const audio = items.filter(x => x.info.audio)
    .sort((a, b) => (b.info.audioKbps || 0) - (a.info.audioKbps || 0))[0];
  const plan = [];
  if (video) plan.push({ url: video.entry.url, out: `${id}.video.${video.info.container}`, role: 'video' });
  if (audio) plan.push({ url: audio.entry.url, out: `${id}.audio.${audio.info.container}`, role: 'audio' });
  return plan;
}

/**
 * Tracking pixels, ad beacons, thumbnails and placeholder sounds are not
 * downloads. They flooded the sniffer list with unreadable URLs.
 */
export function isNoiseMediaUrl(url, contentType) {
  const u = parseUrl(url);
  if (!u) return true;
  const host = u.hostname.toLowerCase();
  const path = u.pathname.toLowerCase();
  if (host.endsWith('googlevideo.com') && path.includes('/videoplayback')) return false;
  if (host === 'i.ytimg.com' || host.endsWith('.ytimg.com') || host === 'ggpht.com' || host.endsWith('.ggpht.com')) return true;
  // Thumbnail/avatar proxies are images, not downloadable media.
  if (host.endsWith('googleusercontent.com') && path.startsWith('/proxy/')) return true;
  // gstatic serves only YouTube chrome: fonts, icons, branding. Never media.
  if (host === 'gstatic.com' || host.endsWith('.gstatic.com')) return true;
  // Favicons and site chrome assets are not downloads (YouTube serves them
  // from youtube.com/s/... and gstatic branding paths).
  if (path.includes('/favicon') || path.includes('/branding/favicon') || host === 'www.gstatic.com' && path.includes('/favicon')) return true;
  if (host.includes('pagead') || host.includes('doubleclick') || host.includes('googlesyndication') || host.includes('googleadservices')) return true;
  if (path.includes('/pagead/') || path.includes('/s/search/audio/')) return true;
  if (u.searchParams.get('backend') === 'innertube') return true;
  if (path.endsWith('/failure.mp3') || path.endsWith('/success.mp3')) return true;
  // Extensionless, content-type-less MSE fetches can only be judged by URL
  // shape: youtube.com/s/<build>/ static assets and small icons are noise.
  if (host.endsWith('youtube.com') && /^\/s\//.test(path) && !path.includes('videoplayback')) return true;
  // YouTube telemetry / ad-view beacons (pcs/activeview, log_event, …) are
  // not media, even though they return an image-like content type.
  if (host.endsWith('youtube.com') && (path.startsWith('/pcs/') || path.includes('/log_event') || path.includes('activeview'))) return true;
  if (contentType === 'image/gif' && (path.includes('pagead') || host.includes('google'))) return true;
  return false;
}

export function extensionOf(url) {
  try {
    const pathname = new URL(url).pathname;
    const dot = pathname.lastIndexOf('.');
    if (dot < 0) return '';
    return pathname.slice(dot + 1).toLowerCase();
  } catch {
    return '';
  }
}

/** @returns {'hls'|'dash'|'direct'|null} */
export function classifyMediaUrl(url, contentType) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null; // blob:, data:, rtmp: etc.
  if (isNoiseMediaUrl(url, contentType)) return null;
  // MSE videoplayback: extensionless + application/octet-stream — only the
  // `itag` parameter tells video from audio and which quality it is.
  if (isGoogleVideoPlayback(url)) return youtubeItag(url) ? 'direct' : null;
  const ext = extensionOf(url);
  if (SEGMENT_EXTS.has(ext)) return null;
  if (ext === 'm3u8' || (contentType && HLS_CT.test(contentType))) return 'hls';
  if (ext === 'mpd' || (contentType && DASH_CT.test(contentType))) return 'dash';
  if (EXTENSION_MIME[ext]) return 'direct';
  if (contentType && DIRECT_CT.test(contentType)) return 'direct';
  return null;
}

export function mediaCategory(mimeType) {
  if (!mimeType) return null;
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('image/')) return 'image';
  return null;
}

export function inferMimeType(url, contentType) {
  if (contentType && contentType !== 'application/octet-stream') {
    return contentType.split(';')[0].trim().toLowerCase();
  }
  const itagInfo = youtubeItagInfo(url);
  if (itagInfo) return itagInfo.audio ? `audio/${itagInfo.container === 'weba' ? 'webm' : 'mp4'}` : `video/${itagInfo.container}`;
  return EXTENSION_MIME[extensionOf(url)] || null;
}

export function formatMediaBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${units[i]}`;
}

/** Human-readable label so the popup never shows a bare URL first. */
export function readableMediaLabel(entry) {
  const info = youtubeItagInfo(entry.url);
  if (info) {
    const kind = info.audio ? '音频' : (info.muxed ? '音画合一' : '仅画面');
    const id = youtubeVideoId(entry.url);
    return `YouTube ${id ? `· ${id} ` : ''}${info.label} · ${kind} · ${info.container.toUpperCase()}`;
  }
  if (entry.kind === 'hls') return 'HLS 流媒体（选画质）';
  if (entry.kind === 'dash') return 'DASH 流媒体（选画质）';
  const base = (() => { try { return new URL(entry.url).pathname.split('/').filter(Boolean).pop() || ''; } catch { return ''; } })();
  const name = base ? decodeURIComponent(base) : '';
  const kindLabel = entry.category === 'audio' ? '音频' : entry.category === 'image' ? '图片' : entry.category === 'video' ? '视频' : '文件';
  return name ? `${kindLabel} · ${name}` : `${kindLabel} · ${entry.mimeType || '未知类型'}`;
}

/** Higher = better: muxed video > adaptive video > audio > image. */
export function mediaPriority(entry) {
  const info = youtubeItagInfo(entry.url);
  if (info) return info.muxed ? 4 : info.audio ? 2 : 3;
  if (entry.kind === 'hls' || entry.kind === 'dash') return 4;
  return entry.category === 'video' ? 3 : entry.category === 'audio' ? 2 : 1;
}

/**
 * Sort for display: video streams first, then audio, then images. YouTube
 * entries for the same video_id are grouped together (highest quality first)
 * so a single video shows as one cluster instead of 16 scattered rows.
 */
export function sortMediaEntries(entries) {
  const byKey = new Map();
  for (const e of entries) {
    const key = isGoogleVideoPlayback(e.url) ? `yt:${youtubeVideoId(e.url)}` : mediaStreamKey(e.url);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(e);
  }
  const groups = [...byKey.values()].map(group => {
    group.sort((a, b) => mediaPriority(b) - mediaPriority(a)
      || (youtubeItagInfo(b.url)?.height ?? 0) - (youtubeItagInfo(a.url)?.height ?? 0)
      || (youtubeItagInfo(b.url)?.audioKbps ?? 0) - (youtubeItagInfo(a.url)?.audioKbps ?? 0));
    return { top: group[0], group };
  });
  // Grouped (multi-entry) groups first: a YouTube video cluster outranks a
  // single stray file of the same priority. Ties: most-recently-seen first.
  groups.sort((a, b) => (b.group.length > 1) - (a.group.length > 1)
    || mediaPriority(b.top) - mediaPriority(a.top)
    || b.top.detectedAt - a.top.detectedAt);
  return groups;
}

function resolveAgainst(base, ref) {
  try { return new URL(ref, base).href; } catch { return null; }
}

/**
 * Parse an HLS master playlist into quality variants.
 * Returns [{ label: '1080p', width, height, bandwidth, uri, container }]
 * Sorted highest resolution first. Non-master (media) playlists return [].
 */
export function parseHlsMasterPlaylist(text, baseUrl) {
  const variants = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
    const resolution = /RESOLUTION=(\d+)x(\d+)/.exec(line);
    const bandwidth = /BANDWIDTH=(\d+)/.exec(line);
    const uri = (lines[i + 1] || '').trim();
    if (!uri || uri.startsWith('#')) continue;
    const resolved = resolveAgainst(baseUrl, uri);
    if (!resolved) continue;
    const width = resolution ? Number(resolution[1]) : 0;
    const height = resolution ? Number(resolution[2]) : 0;
    const container = extensionOf(resolved) === 'm3u8' ? 'hls' : (inferMimeType(resolved) || 'video');
    variants.push({
      label: height ? `${height}p` : (bandwidth ? `${Math.round(Number(bandwidth[1]) / 1000)} kbps` : 'auto'),
      width, height,
      bandwidth: bandwidth ? Number(bandwidth[1]) : 0,
      uri: resolved, container
    });
  }
  variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
  return variants;
}

/**
 * Minimal DASH MPD Representation extraction (single Period, AdaptationSet-level
 * type). Returns [{ label, width, height, bandwidth, mimeType, uri }] sorted
 * highest first. Segment-template based manifests yield uri=null and are marked
 * for server-side (Motrix/yt-dlp) resolution instead of being guessed.
 */
export function parseDashManifest(xml, baseUrl) {
  const variants = [];
  const adaptationSets = xml.match(/<AdaptationSet\b[^>]*>[\s\S]*?<\/AdaptationSet>/g) || [];
  for (const set of adaptationSets) {
    const contentType = /contentType="([^"]+)"/.exec(set)?.[1];
    const mimeType = /mimeType="([^"]+)"/.exec(set)?.[1];
    const reps = set.match(/<Representation\b[^>]*?(?:\/>|>[\s\S]*?<\/Representation>)/g) || [];
    for (const rep of reps) {
      const id = /id="([^"]+)"/.exec(rep)?.[1];
      const width = Number(/width="(\d+)"/.exec(rep)?.[1] || 0);
      const height = Number(/height="(\d+)"/.exec(rep)?.[1] || 0);
      const bandwidth = Number(/bandwidth="(\d+)"/.exec(rep)?.[1] || 0);
      const base = /<BaseURL>([^<]+)<\/BaseURL>/.exec(rep)?.[1];
      const uri = base ? resolveAgainst(baseUrl, base.trim()) : null;
      const kind = contentType || (mimeType?.startsWith('audio/') ? 'audio' : mimeType?.startsWith('video/') ? 'video' : null);
      if (kind !== 'video' && kind !== 'audio') continue;
      variants.push({
        label: kind === 'audio'
          ? `${Math.round(bandwidth / 1000) || '?'} kbps audio`
          : height ? `${height}p` : (bandwidth ? `${Math.round(bandwidth / 1000)} kbps` : 'auto'),
        kind, id, width, height, bandwidth, mimeType, uri
      });
    }
  }
  variants.sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
  return variants;
}

/** Pick the highest variant at or below `maxHeight`; fall back to the lowest available. */
export function pickVariant(variants, maxHeight = 1080) {
  const ok = variants.filter(v => v.kind !== 'audio' && v.uri);
  if (!ok.length) return null;
  const within = ok.filter(v => v.height && v.height <= maxHeight);
  return (within[0] || ok[ok.length - 1]);
}

export const CLOUD_DRIVE_HOSTS = [
  'pan.baidu.com', 'drive.uc.cn', 'alipan.com', 'pan.quark.cn', 'www.aliyundrive.com',
  'cloud.189.cn', '115.com', 'pan.xunlei.com', '123pan.com', 'lanzou.com'
];

export function shouldExcludeHost(hostname, extraExcluded = []) {
  const h = (hostname || '').toLowerCase();
  const matches = (list) => list.some(d => h === d || h.endsWith(`.${d}`));
  return matches(CLOUD_DRIVE_HOSTS) || matches(extraExcluded.map(d => d.toLowerCase()));
}
