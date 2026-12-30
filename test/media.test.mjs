import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyMediaUrl, parseHlsMasterPlaylist, parseDashManifest,
  pickVariant, shouldExcludeHost, formatMediaBytes,
  isNoiseMediaUrl, youtubeItagInfo, normalizeYouTubeUrl, mediaStreamKey,
  readableMediaLabel, sortMediaEntries, isYouTubeWatchUrl,
  parseYouTubePlayerResponse, planYouTubeDownload
} from '../src/media.js';

test('classifyMediaUrl: HLS/DASH by extension and Content-Type, segments ignored', () => {
  assert.equal(classifyMediaUrl('https://h/x/master.m3u8'), 'hls');
  assert.equal(classifyMediaUrl('https://h/x?id=1', 'application/vnd.apple.mpegurl'), 'hls');
  assert.equal(classifyMediaUrl('https://h/x/manifest.mpd'), 'dash');
  assert.equal(classifyMediaUrl('https://h/x/movie.mp4'), 'direct');
  assert.equal(classifyMediaUrl('https://h/x/seg.ts'), null);
  assert.equal(classifyMediaUrl('https://h/x/init.mp4'), 'direct'); // extension wins; .m4s filtered
  assert.equal(classifyMediaUrl('https://h/x/init.m4s'), null);
  assert.equal(classifyMediaUrl('blob:https://h/abc'), null);
  assert.equal(classifyMediaUrl('https://h/page.html'), null);
});

test('parseHlsMasterPlaylist: sorted by height, resolves relative URIs', () => {
  const text = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
hi/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720
mid/index.m3u8
`;
  const v = parseHlsMasterPlaylist(text, 'https://cdn.example.com/master.m3u8');
  assert.deepEqual(v.map(x => x.label), ['1080p', '720p', '360p']);
  assert.equal(v[0].uri, 'https://cdn.example.com/hi/index.m3u8');
  assert.equal(pickVariant(v, 720).label, '720p');
  assert.equal(pickVariant(v, 240).label, '360p'); // fall back to lowest
});

test('parseDashManifest: video+audio representations, BaseURL resolved', () => {
  const xml = `<MPD><Period>
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <Representation id="v1" bandwidth="1200000" width="1280" height="720"><BaseURL>v720.mp4</BaseURL></Representation>
      <Representation id="v2" bandwidth="4000000" width="1920" height="1080"><BaseURL>v1080.mp4</BaseURL></Representation>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4">
      <Representation id="a1" bandwidth="128000"><BaseURL>a.mp4</BaseURL></Representation>
    </AdaptationSet>
  </Period></MPD>`;
  const v = parseDashManifest(xml, 'https://cdn.example.com/manifest.mpd');
  assert.equal(v.length, 3);
  assert.equal(v[0].label, '1080p');
  assert.equal(v[0].uri, 'https://cdn.example.com/v1080.mp4');
  assert.ok(v.some(x => x.kind === 'audio'));
});

test('shouldExcludeHost: cloud drives and subdomains', () => {
  assert.equal(shouldExcludeHost('pan.baidu.com'), true);
  assert.equal(shouldExcludeHost('www.pan.baidu.com'), true);
  assert.equal(shouldExcludeHost('example.com'), false);
  assert.equal(shouldExcludeHost('cdn.example.com', ['example.com']), true);
});

test('YouTube videoplayback: itag classified, noise filtered, labels readable', () => {
  const base = 'https://rr1---sn-4g5e7n7s.googlevideo.com/videoplayback?expire=1&itag=137&video_id=Wmm49wJgKDU&range=0-999&sq=0';
  assert.equal(classifyMediaUrl(base, 'application/octet-stream'), 'direct');
  assert.equal(youtubeItagInfo(base).label, '1080p');
  assert.equal(youtubeItagInfo(base).muxed, undefined);
  assert.equal(normalizeYouTubeUrl(base).includes('range='), false);
  assert.equal(normalizeYouTubeUrl(base).includes('sq='), false);
  assert.equal(mediaStreamKey(base), 'yt:Wmm49wJgKDU:137');
  assert.equal(mediaStreamKey(base.replace('sq=0', 'sq=3')), 'yt:Wmm49wJgKDU:137');
  assert.match(readableMediaLabel({ url: base, kind: 'direct', category: 'video' }), /YouTube.*1080p.*仅画面/);
  assert.equal(classifyMediaUrl('https://rr1.googlevideo.com/videoplayback?itag=140&video_id=X', 'application/octet-stream'), 'direct');
  assert.equal(youtubeItagInfo('https://rr1.googlevideo.com/videoplayback?itag=140').audio, true);
  assert.equal(isYouTubeWatchUrl('https://www.youtube.com/watch?v=Wmm49wJgKDU'), true);
  assert.equal(isYouTubeWatchUrl('https://www.youtube.com/feed'), false);
});

test('noise: thumbnails, ad pixels and placeholder audio are rejected', () => {
  assert.equal(isNoiseMediaUrl('https://i.ytimg.com/vi/t0ysdkA02cs/hqdefault.jpg'), true);
  assert.equal(isNoiseMediaUrl('https://www.google.com.tw/pagead/1p-user-list/9629856565/?backend=innertube'), true);
  assert.equal(isNoiseMediaUrl('https://www.youtube.com/s/search/audio/failure.mp3'), true);
  assert.equal(classifyMediaUrl('https://i.ytimg.com/vi/x/hqdefault.jpg'), null);
  assert.equal(classifyMediaUrl('https://www.youtube.com/s/search/audio/failure.mp3', 'audio/mpeg'), null);
  assert.equal(isNoiseMediaUrl('https://www.youtube.com/s/desktop/10f48ce7/img/favicon_144x144.png'), true);
  assert.equal(isNoiseMediaUrl('https://www.gstatic.com/youtube/img/branding/favicon/favicon_144x144_v2.png'), true);
  assert.equal(isNoiseMediaUrl('https://www.youtube.com/pcs/activeview?xai=AKAOjsu-gSBVEPZg'), true);
  assert.equal(isNoiseMediaUrl('https://lh3.googleusercontent.com/proxy/H9D_1wyy4WrFk5OSiFAHIeN625GN3UXfQChrgaBsUwvlo0gLVvgGG_zMGsOeDV'), true);
});

test('sortMediaEntries groups one YouTube video together, highest quality first', () => {
  const entries = [
    { url: 'https://x.googlevideo.com/videoplayback?itag=140&video_id=V', kind: 'direct', category: 'audio', detectedAt: 1 },
    { url: 'https://x.googlevideo.com/videoplayback?itag=137&video_id=V', kind: 'direct', category: 'video', detectedAt: 2 },
    { url: 'https://cdn.example.com/movie.mp4', kind: 'direct', category: 'video', detectedAt: 3 }
  ];
  const groups = sortMediaEntries(entries);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].group.map(e => youtubeItagInfo(e.url)?.label), ['1080p', '128 kbps']);
});

test('parseYouTubePlayerResponse: extracts formats + adaptiveFormats from embedded JSON', () => {
  const html = `<script>var ytInitialPlayerResponse = {"streamingData":{"formats":[{"itag":22,"url":"https://r1.googlevideo.com/videoplayback?itag=22&video_id=V"}],"adaptiveFormats":[{"itag":137,"url":"https://r1.googlevideo.com/videoplayback?itag=137&video_id=V"},{"itag":140,"url":"https://r1.googlevideo.com/videoplayback?itag=140&video_id=V"},{"itag":999,"cipher":"x"}]}};</script>`;
  const parsed = parseYouTubePlayerResponse(html);
  assert.deepEqual(parsed.map(p => p.itag), [22, 137, 140]);
  // Real path: content.js sends bare textContent — no </script>, and the
  // JSON contains `};` inside nested objects. Must still parse fully.
  const bare = `var ytInitialPlayerResponse = {"streamingData":{"formats":[{"itag":18,"url":"https://r.googlevideo.com/videoplayback?itag=18","metadata":{"x":1}}],"adaptiveFormats":[{"itag":137,"url":"https://r.googlevideo.com/videoplayback?itag=137"}]}}; var after=1;`;
  assert.deepEqual(parseYouTubePlayerResponse(bare).map(p => p.itag), [18, 137]);
  const obj = { streamingData: { formats: [{ itag: 18, url: 'https://r.googlevideo.com/videoplayback?itag=18' }] } };
  assert.deepEqual(parseYouTubePlayerResponse(obj).map(p => p.itag), [18]);
  assert.deepEqual(parseYouTubePlayerResponse('no config here'), []);
  // Signature URLs contain `}` and escaped quotes: naive brace counting
  // truncates early and JSON.parse fails, losing every format.
  const sigHtml = 'var ytInitialPlayerResponse = {"streamingData":{"adaptiveFormats":[{"itag":137,"url":"https://r.googlevideo.com/videoplayback?itag=137&sig=a%7Db\\"c&video_id=V"},{"itag":140,"url":"https://r.googlevideo.com/videoplayback?itag=140&video_id=V"}]}};';
  assert.deepEqual(parseYouTubePlayerResponse(sigHtml).map(p => p.itag), [137, 140]);
});

test('planYouTubeDownload: muxed preferred, else highest video + highest audio with filenames', () => {
  const yt = (itag, id = 'V') => ({ url: `https://x.googlevideo.com/videoplayback?itag=${itag}&video_id=${id}`, kind: 'direct' });
  assert.deepEqual(planYouTubeDownload([yt(137), yt(140), yt(22)]), [
    { url: yt(22).url, out: 'V.mp4', role: 'muxed' }
  ]);
  assert.deepEqual(planYouTubeDownload([yt(137), yt(140), yt(248)]), [
    { url: yt(137).url, out: 'V.video.mp4', role: 'video' },
    { url: yt(140).url, out: 'V.audio.m4a', role: 'audio' }
  ]);
  assert.deepEqual(planYouTubeDownload([{ url: 'https://cdn.example.com/movie.mp4' }]), []);
  // No video_id on the stream URL: name files after the watch page instead.
  const page = { url: 'https://rr1.googlevideo.com/videoplayback?itag=18', pageUrl: 'https://www.youtube.com/watch?v=Wmm49wJgKDU', kind: 'direct' };
  assert.deepEqual(planYouTubeDownload([page]), [{ url: page.url, out: 'Wmm49wJgKDU.mp4', role: 'muxed' }]);
  // First entry bare, second carries video_id: name from the group, not 'youtube'.
  const bare = { url: 'https://rr1.googlevideo.com/videoplayback?itag=18&expire=1', kind: 'direct' };
  assert.deepEqual(planYouTubeDownload([bare, yt(18)]), [{ url: bare.url, out: 'V.mp4', role: 'muxed' }]);
});

test('formatMediaBytes', () => {
  assert.equal(formatMediaBytes(512), '512 B');
  assert.equal(formatMediaBytes(1536), '1.5 KB');
  assert.equal(formatMediaBytes(2 * 1024 ** 3), '2.0 GB');
  assert.equal(formatMediaBytes(-1), '');
});
