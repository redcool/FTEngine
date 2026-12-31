// FtTestCdpHelper.mjs — 决策 #152 共享防挂死 CDP 测试底座（<=180L · 0 空 catch · 0 盘符）。
// 1) ws close/error 立即 reject 全部在途 pending；2) 单次 CDP 调用强制 30s 超时熔断（.unref() 防阻退出）；
// 3) safeCloseBrowserAndServer 先优雅 Browser.close 再仅关闭本用例 spawn 的 chromeProc 与 devServerProc（绝禁碰人类 Chrome！）。

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export function waitMs(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

export function findFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

export function findIsolatedBrowserExe() {
  const envPath = process.env.CHROME_PATH ? String(process.env.CHROME_PATH).trim() : '';
  if (envPath && fs.existsSync(envPath)) return envPath;
  for (const root of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
    for (const sub of [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]) {
      const full = path.join(root, ...sub);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

export async function waitHttpOk(url, timeoutMs = 15000) {
  const t0 = Date.now();
  let lastMsg = 'no response';
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (res.ok) return;
      lastMsg = `HTTP ${res.status}`;
    } catch (err) { lastMsg = err?.message || String(err); }
    await waitMs(100);
  }
  throw new Error(`HTTP timeout (${timeoutMs}ms): ${url} (${lastMsg})`);
}

export async function waitForCdpPageWsUrl(cdpPort, timeoutMs = 15000, predicate = null) {
  const t0 = Date.now();
  let lastMsg = 'no targets';
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        const list = await res.json();
        const pg = list.find((p) => (predicate ? predicate(p) : (p.type === 'page' && p.webSocketDebuggerUrl)));
        if (pg?.webSocketDebuggerUrl) return pg.webSocketDebuggerUrl;
      }
    } catch (err) { lastMsg = err?.message || String(err); }
    await waitMs(120);
  }
  throw new Error(`CDP target timeout (${timeoutMs}ms) on port ${cdpPort}: ${lastMsg}`);
}

export class SafeCdpClient {
  constructor(wsUrl, { defaultTimeoutMs = 30000, connectTimeoutMs = 15000, onEvent = null } = {}) {
    this.wsUrl = wsUrl; this.defaultTimeoutMs = defaultTimeoutMs; this.onEvent = onEvent;
    this.id = 1; this.closed = false; this.pending = new Map();
    this.consoleErrors = []; this.gpuWarnings = []; this.pageErrors = [];
    this.httpErrors = []; this.requestedUrls = []; this.sharedAssetRequests = [];
    this.ws = new WebSocket(wsUrl);

    this.ready = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return; settled = true; this.close();
        reject(new Error(`CDP connect timeout (${connectTimeoutMs}ms): ${wsUrl}`));
      }, connectTimeoutMs);
      timer.unref?.();
      const finish = (fn, arg) => { if (settled) return; settled = true; clearTimeout(timer); fn(arg); };
      this.ws.addEventListener('open', () => finish(resolve, undefined), { once: true });
      this.ws.addEventListener('error', (ev) => finish(reject, new Error(`CDP connect error: ${ev?.message || wsUrl}`)), { once: true });
      this.ws.addEventListener('close', (ev) => finish(reject, new Error(`CDP closed before open (code=${ev?.code ?? 0})`)), { once: true });
    });

    this.ws.addEventListener('close', (ev) => { this.closed = true; this._rejectAllPending(new Error(`CDP WebSocket closed (code=${ev?.code ?? 0})`)); });
    this.ws.addEventListener('error', (ev) => { this.closed = true; this._rejectAllPending(new Error(`CDP WebSocket error: ${ev?.message || 'socket error'}`)); });
    this.ws.addEventListener('message', (ev) => this._handleMessage(ev));
  }

  _rejectAllPending(err) {
    for (const [id, entry] of this.pending) { clearTimeout(entry.timer); this.pending.delete(id); entry.rej(err); }
  }

  _handleMessage(ev) {
    let m;
    try { m = JSON.parse(String(ev.data)); } catch (err) { this.pageErrors.push(`CDP parse error: ${err?.message || err}`); return; }
    if (m.id && this.pending.has(m.id)) {
      const entry = this.pending.get(m.id);
      clearTimeout(entry.timer); this.pending.delete(m.id);
      if (m.error) entry.rej(new Error(m.error.message || JSON.stringify(m.error))); else entry.res(m.result);
      return;
    }
    if (m.method === 'Runtime.exceptionThrown') this.pageErrors.push(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || 'exception');
    else if (m.method === 'Console.messageAdded') {
      const msg = m.params?.message || {};
      if (msg.level === 'error') this.consoleErrors.push(msg.text || 'console.error');
      else if (msg.level === 'warning' && /webgpu|dawn|validation|wgpu/i.test(msg.text || '')) this.gpuWarnings.push(msg.text);
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
      const txt = m.params.args?.map((a) => a.value ?? a.description).join(' ') || 'console.error';
      if (!this.consoleErrors.includes(txt)) this.consoleErrors.push(txt);
    } else if (m.method === 'Network.requestWillBeSent') {
      const u = m.params?.request?.url || '';
      if (u) { this.requestedUrls.push(u); if (/\/shared-assets\//i.test(u)) this.sharedAssetRequests.push(u); }
    } else if (m.method === 'Network.responseReceived' && Number(m.params?.response?.status || 0) >= 400) {
      this.httpErrors.push(`${m.params.response.status} ${m.params?.response?.url || ''}`);
    }
    this.onEvent?.(m);
  }

  send(method, params = {}, timeoutMs = this.defaultTimeoutMs) {
    if (this.closed || this.ws.readyState >= 2) return Promise.reject(new Error(`CDP send on closed socket: ${method}`));
    const id = this.id++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (!this.pending.has(id)) return; this.pending.delete(id); rej(new Error(`CDP timeout (${timeoutMs}ms): ${method}`)); }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { res, rej, timer });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (err) { clearTimeout(timer); this.pending.delete(id); rej(err); }
    });
  }

  async eval(expression, timeoutMs = this.defaultTimeoutMs) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
    if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'eval error');
    return r?.result?.value;
  }

  resetErrors() {
    this.consoleErrors = []; this.gpuWarnings = []; this.pageErrors = [];
    this.httpErrors = []; this.requestedUrls = []; this.sharedAssetRequests = [];
  }

  close() {
    this.closed = true;
    this._rejectAllPending(new Error('CDP client closed'));
    try { if (this.ws.readyState < 2) this.ws.close(); } catch (err) { void err; }
  }
}

export async function safeCloseBrowserAndServer({ cdp = null, cdps = [], chromeProc = null, chrome = null, devServerProc = null, server = null, userDataDir = null, profileDir = null, closeGraceMs = 2500 } = {}) {
  const clients = [cdp, ...(Array.isArray(cdps) ? cdps : [])].filter(Boolean);
  const procs = [chromeProc || chrome, devServerProc || server].filter(Boolean);
  const rmDir = userDataDir || profileDir;
  if (clients[0]) {
    try { await Promise.race([clients[0].send('Browser.close', {}, closeGraceMs), waitMs(closeGraceMs)]); } catch (err) { void err; }
  }
  for (const c of clients) { try { c.close(); } catch (err) { void err; } }
  for (const proc of procs) {
    try { if (proc.exitCode === null && !proc.killed) proc.kill(); } catch (err) { void err; }
    try { proc.unref?.(); } catch (err) { void err; }
  }
  await waitMs(250);
  for (const proc of procs) {
    try { if (proc.exitCode === null) proc.kill('SIGKILL'); } catch (err) { void err; }
  }
  if (rmDir) {
    try { fs.rmSync(rmDir, { recursive: true, force: true }); } catch (err) { void err; }
  }
}
