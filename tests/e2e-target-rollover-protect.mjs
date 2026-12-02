/* 云端目标日已有迁移块时，旧页面提交缩小版不能删掉迁移内容。 */
const CDP = 'http://127.0.0.1:9334';
const ORIGIN = 'http://127.0.0.1:8123';
const URL_ = ORIGIN + '/index.html?target-protect=' + Date.now();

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
  const KEY = '__mock_target_protect';
  const b64 = (s) => btoa(unescape(encodeURIComponent(s)));
  const ub64 = (s) => decodeURIComponent(escape(atob(s)));
  const seed = () => ({ files: { 'tasks.json': [], 'checkins.json': [], 'settings.json': { devices: {} } }, sha: {}, puts: 0 });
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || seed(); } catch (e) { return seed(); } };
  const save = (st) => localStorage.setItem(KEY, JSON.stringify(st));
  window.__mock = { files: () => read().files, setRemote: (v) => { const st = read(); st.files['tasks.json'] = v; save(st); } };
  window.fetch = async (url, opts = {}) => {
    const f = String(url).split('/').pop().split('?')[0];
    const method = ((opts && opts.method) || 'GET').toUpperCase();
    const st = read();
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
await wait(700);
const date = await ev('Core.todayStr()');
const stamp = new Date().toISOString();
const sec = (key, label, body) =>
  '<div data-day-section="' + key + '"><div data-day-section-title="' + key + '"><span>' + label +
  '</span></div><div data-day-section-body="' + key + '">' + body + '</div></div>';
const full = {
  id: 'protect-target', kind: 'daypaper', title: '日程 ' + date, date,
  memo: '工作\n昨天剩下内容：\n迁移过来的工作\n事业\n\n生活\n',
  memoHtml: sec('work', '工作', '<div><b data-rollover="1">昨天剩下内容：</b></div><div>迁移过来的工作</div>') +
    sec('career', '事业', '<div><br></div>') + sec('life', '生活', '<div><br></div>'),
  notes: [], updatedAt: stamp, rolledFrom: ['2026-12-01']
};
const stale = Object.assign({}, full, {
  memo: '工作\n今天新行\n复习考试\n事业\n\n生活\n',
  memoHtml: sec('work', '工作', '<div>今天新行</div><div>复习考试</div>') +
    sec('career', '事业', '<div><br></div>') + sec('life', '生活', '<div><br></div>'),
  updatedAt: new Date().toISOString()
});
await ev(`window.__mock.setRemote(${JSON.stringify([full])}); localStorage.setItem('ts_state_v2', JSON.stringify({tasks:[${JSON.stringify(full)}],checkins:[],settings:{devices:{}}})); localStorage.setItem('ts_outbox_v2', JSON.stringify([{file:'tasks',type:'task_set',task:${JSON.stringify(stale)},base:${JSON.stringify(full)},_id:'protect-op',at:${JSON.stringify(new Date().toISOString())}}]));`);
await load(URL_);
await wait(11500);
const result = await ev(`(() => {
  const p = window.__mock.files()['tasks.json'].find((x) => x.id === 'protect-target');
  return p ? { memo: p.memo, html: p.memoHtml } : null;
})()`);
const ok = result && result.memo.includes('迁移过来的工作') &&
  result.memo.includes('复习考试') && result.memo.includes('今天新行');
console.log((ok ? 'PASS' : 'FAIL') + ' 目标日迁移块不能被缩小覆盖 ' + JSON.stringify(result));
process.exit(ok ? 0 : 1);
