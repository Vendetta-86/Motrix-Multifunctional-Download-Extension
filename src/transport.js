// Transport layer: browser-bridge/MDXP first (Motrix 2 pairing), WebSocket
// aria2 JSON-RPC second, HTTP JSON-RPC last (legacy aria2 only).
//
// Verified against Motrix 2.7.2 on 2026-12-28:
//  - HTTP POST http://127.0.0.1:16800/jsonrpc returns 400 regardless of token.
//  - ws://127.0.0.1:16800/jsonrpc connects but answers Unauthorized without a
//    host-issued credential; aria2.conf carries no rpc-secret (the engine is
//    spawned by the Motrix main process, so the secret lives in its memory).
// Therefore the extension must pair through Motrix's browser bridge
// (Native Messaging / MDXP) instead of asking the user to copy an RPC secret.
// Invariant: submit() resolves only after Motrix/aria2 has ACCEPTED the task
// (returned a GID). Callers must cancel the browser download only after that.

export class MotrixRpcError extends Error {
  constructor(message, { code = 'RPC_ERROR', cause } = {}) {
    super(message, { cause });
    this.code = code;
  }
}

export function buildRpcRequest({ id, method, token, params = [] }) {
  const p = token ? [`token:${token}`, ...params] : [...params];
  return { jsonrpc: '2.0', id, method, params: p };
}

export function parseRpcResponse(json) {
  if (json && 'result' in json) return json.result;
  if (json && json.error) {
    throw new MotrixRpcError(json.error.message || 'aria2 RPC error', { code: `RPC_${json.error.code ?? 'UNKNOWN'}` });
  }
  throw new MotrixRpcError('Malformed aria2 RPC response', { code: 'RPC_MALFORMED' });
}

let reqCounter = 0;

export class Aria2Transport {
  constructor({ endpoint = 'http://127.0.0.1:16800/jsonrpc', secret = '', fetchImpl = fetch, timeoutMs = 8000 } = {}) {
    this.endpoint = endpoint;
    this.secret = secret;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async call(method, ...params) {
    const id = `motrix-capture-${++reqCounter}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildRpcRequest({ id, method, token: this.secret, params })),
        signal: controller.signal
      });
      if (!res.ok) throw new MotrixRpcError(`aria2 HTTP ${res.status}`, { code: 'RPC_HTTP' });
      return parseRpcResponse(await res.json());
    } catch (err) {
      if (err instanceof MotrixRpcError) throw err;
      if (err?.name === 'AbortError') throw new MotrixRpcError('aria2 RPC timeout', { code: 'RPC_TIMEOUT', cause: err });
      throw new MotrixRpcError('aria2 RPC unreachable', { code: 'RPC_UNREACHABLE', cause: err });
    } finally {
      clearTimeout(timer);
    }
  }

  async ping() {
    try { await this.call('aria2.getVersion'); return true; } catch { return false; }
  }

  /** Idempotency guard: skip if an identical URI is already active/waiting. */
  async findExisting(uri) {
    for (const method of ['aria2.tellActive', 'aria2.tellWaiting']) {
      try {
        const tasks = await this.call(method, ['0', '1000000'], ['gid', 'files']);
        for (const t of tasks || []) {
          for (const f of t.files || []) {
            if (f.uris?.some(u => u.uri === uri)) return t.gid;
          }
        }
      } catch { /* fall through: submit anyway */ }
    }
    return null;
  }

  async addUri(uri, { out, headers = [], referer, userAgent, dir, split = '16', pause = false, timeout, maxTries, retryWait } = {}) {
    const existing = await this.findExisting(uri);
    if (existing) return { gid: existing, deduplicated: true };
    // Keep signed YouTube streams on one connection to avoid parallel Range
    // requests being rejected by the media host.
    if (/googlevideo\.com/.test(uri) && split === '16') split = '1';
    const options = { split: String(split) };
    if (out) options.out = out;
    if (dir) options.dir = dir;
    if (referer) options.referer = referer;
    if (userAgent) options['user-agent'] = userAgent;
    if (headers.length) options.header = headers;
    if (timeout != null) options.timeout = String(timeout);
    if (maxTries != null) options['max-tries'] = String(maxTries);
    if (retryWait != null) options['retry-wait'] = String(retryWait);
    if (/googlevideo\.com/.test(uri)) {
      options['max-connection-per-server'] = '1';
      if (options.timeout == null) options.timeout = '30';
      if (options['connect-timeout'] == null) options['connect-timeout'] = '10';
    }
    return { gid: await this.call('aria2.addUri', [uri], options), deduplicated: false };
  }

  async forceRemove(gid) {
    await this.call('aria2.forceRemove', gid);
  }

  async tellStatus(gid) {
    return this.call('aria2.tellStatus', gid, ['gid', 'status', 'completedLength', 'totalLength', 'downloadSpeed', 'errorMessage']);
  }
}

export class Aria2WsTransport extends Aria2Transport {
  constructor(opts = {}) {
    super(opts);
    this.wsUrl = opts.wsUrl || 'ws://127.0.0.1:16800/jsonrpc';
    this.wsImpl = opts.wsImpl || (typeof WebSocket !== 'undefined' ? WebSocket : null);
  }

  async call(method, ...params) {
    if (!this.wsImpl) throw new MotrixRpcError('WebSocket unavailable in this context', { code: 'RPC_WS_UNAVAILABLE' });
    const id = `motrix-capture-ws-${++reqCounter}`;
    return new Promise((resolve, reject) => {
      const ws = new this.wsImpl(this.wsUrl);
      const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new MotrixRpcError('aria2 WS timeout', { code: 'RPC_TIMEOUT' })); }, this.timeoutMs);
      ws.onopen = () => ws.send(JSON.stringify(buildRpcRequest({ id, method, token: this.secret, params })));
      ws.onmessage = (event) => { clearTimeout(timer); try { resolve(parseRpcResponse(JSON.parse(event.data))); } catch (e) { reject(e); } finally { try { ws.close(); } catch {} } };
      ws.onerror = () => { clearTimeout(timer); reject(new MotrixRpcError('aria2 WS unreachable', { code: 'RPC_UNREACHABLE' })); };
    });
  }
}
