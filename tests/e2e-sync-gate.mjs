/* 启动门禁：云端未成功拉取前只读；成功刷新后才允许写入。 */
const CDP = 'http://127.0.0.1:9334';
const ORIGIN = 'http://127.0.0.1:8123';
const URL_ = ORIGIN + '/index.html?gate=' + Date.now();

const list = await (await fetch(CDP + '/json/list')).json();
const target = list.find((x) => x.type === 'page' && x.url.startsWith(ORIGIN)) ||
  list.find((x) => x.type === 'page' && !x.url.startsWith('devtools'));
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const i = ++id;
  pending.set(i, { resolve, reject });
  ws.send(JSON.stringify({ id: i, method, params }));
});
await new Promise((resolve) => ws.addEventListener('open', resolve));
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  }
});
await send('Page.enable');
await send('Runtime.enable');
await send('Page.bringToFront');
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description || r.exceptionDetails).slice(0, 500));
  return r.result.value;
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const load = (url) => new Promise((resolve) => {
  const handler = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Page.loadEventFired') {
      ws.removeEventListener('message', handler);
      resolve();
    }
  };
  ws.addEventListener('message', handler);
  send('Page.navigate', { url });
});

const MOCK = `(() => {
  const KEY = '__mock_sync_gate';
  const b64 = (s) => btoa(unescape(encodeURIComponent(s)));
  const ub64 = (s) => decodeURIComponent(escape(atob(s)));
  const seed = () => ({ fail: false, files: { 'tasks.json': [], 'checkins.json': [], 'settings.json': { devices: {} } }, sha: {}, puts: 0 });
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || seed(); } catch (e) { return seed(); } };
  const save = (st) => localStorage.setItem(KEY, JSON.stringify(st));
  window.__mock = {
    files: () => read().files,
    setFail: (v) => { const st = read(); st.fail = !!v; save(st); },
    setRemote: (v) => { const st = read(); st.files['tasks.json'] = v; save(st); }
  };
  window.fetch = async (url, opts = {}) => {
    const st = read();
    if (st.fail) throw new TypeError('offline mock');
    const f = String(url).split('/').pop().split('?')[0];
    const method = ((opts && opts.method) || 'GET').toUpperCase();
    if (method === 'GET') {
      save(st);
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({
        content: b64(JSON.stringify(st.files[f] === undefined ? [] : st.files[f])), sha: st.sha[f] || 's0'
      }) };
    }
    const body = JSON.parse(opts.body);
    st.files[f] = JSON.parse(ub64(body.content));
    st.puts += 1; st.sha[f] = 's' + st.puts; save(st);
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ content: { sha: st.sha[f] } }) };
  };
  localStorage.setItem('ts_token_v1', 'fake-token');
})();`;

await send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Page.addScriptToEvaluateOnNewDocument', { source: MOCK });
await load(URL_);
await wait(900);
const initial = await ev(`(() => ({
  gateHidden: document.getElementById('sync-gate').classList.contains('hidden'),
  title: document.getElementById('sync-gate-title').textContent
}))()`);
const okReady = initial.gateHidden && initial.title === '已连接云端';

/* 模拟网络断开：门禁必须重新出现。 */
await ev(`window.__mock.setFail(true); window.dispatchEvent(new Event('online'));`);
await wait(700);
const offline = await ev(`(() => ({
  gateHidden: document.getElementById('sync-gate').classList.contains('hidden'),
  title: document.getElementById('sync-gate-title').textContent,
  detail: document.getElementById('sync-gate-detail').textContent
}))()`);
const okOffline = !offline.gateHidden && /离线|失败/.test(offline.title + offline.detail);

/* 离线时即使直接改编辑器，也不能把内容写回云端。 */
await ev(`document.querySelector('.tab[data-tab="memo"]').click()`);
await wait(250);
await ev(`(() => {
  const ed = document.getElementById('memo-text');
  ed.innerHTML = '<div>离线乱写</div>';
  ed.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
await wait(1400);
const blockedWrite = await ev(`JSON.stringify(window.__mock.files()['tasks.json']).indexOf('离线乱写') < 0`);

/* 连接恢复后点重试，门禁应解除；此时编辑才写进云端。 */
await ev(`window.__mock.setFail(false); document.getElementById('sync-gate-retry').click()`);
await wait(1400);
const afterRetry = await ev(`document.getElementById('sync-gate').classList.contains('hidden')`);
await ev(`(() => {
  const ed = document.getElementById('memo-text');
  ed.innerHTML = '<div>联网后写入</div>';
  ed.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
await wait(1500);
const allowedWrite = await ev(`JSON.stringify(window.__mock.files()['tasks.json']).indexOf('联网后写入') >= 0`);

/* 启动失败时应快速重试，而不是一直等 10 秒心跳。 */
await ev(`window.__mock.setFail(true);`);
await load(URL_);
await wait(1200);
const bootstrapOffline = await ev(`!document.getElementById('sync-gate').classList.contains('hidden')`);
await ev(`window.__mock.setFail(false);`);
await wait(4200);
const bootstrapReady = await ev(`document.getElementById('sync-gate').classList.contains('hidden')`);
const ok = okReady && okOffline && blockedWrite && afterRetry && allowedWrite && bootstrapOffline && bootstrapReady;
console.log((ok ? 'PASS' : 'FAIL') + ' 同步门禁 ' +
  JSON.stringify({ initial, offline, blockedWrite, afterRetry, allowedWrite, bootstrapOffline, bootstrapReady }));
process.exit(ok ? 0 : 1);
