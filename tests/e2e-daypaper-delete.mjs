/* 用户真实编辑后，删除行必须保留删除结果，不能被“子集保护”复活。 */
const CDP = 'http://127.0.0.1:9334';
const ORIGIN = 'http://127.0.0.1:8123';
const URL_ = ORIGIN + '/index.html?day-delete=' + Date.now();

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
  const KEY = '__mock_day_delete';
  const b64 = (s) => btoa(unescape(encodeURIComponent(s)));
  const ub64 = (s) => decodeURIComponent(escape(atob(s)));
  const seed = () => ({ files: { 'tasks.json': [], 'checkins.json': [], 'settings.json': { devices: {} } }, sha: {}, puts: 0 });
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || seed(); } catch (e) { return seed(); } };
  const save = (st) => localStorage.setItem(KEY, JSON.stringify(st));
  window.__mock = { files: () => read().files };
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
await wait(900);
const date = await ev('Core.todayStr()');
const sec = (key, label, body) =>
  '<div data-day-section="' + key + '"><div data-day-section-title="' + key + '"><span>' + label +
  '</span></div><div data-day-section-body="' + key + '">' + body + '</div></div>';
const item = {
  id: 'delete-day', kind: 'daypaper', title: '日程 ' + date, date,
  memo: '工作\n要保留\n要删除\n事业\n\n生活\n',
  memoHtml: sec('work', '工作', '<div>要保留</div><div>要删除</div>') +
    sec('career', '事业', '<div><br></div>') + sec('life', '生活', '<div><br></div>'),
  notes: [], updatedAt: new Date().toISOString()
};
await ev(`(() => { const st=JSON.parse(localStorage.getItem('__mock_day_delete')||'{"files":{},"sha":{},"puts":0}'); st.files['tasks.json']=[${JSON.stringify(item)}]; localStorage.setItem('__mock_day_delete',JSON.stringify(st)); })()`);
await load(URL_);
await wait(1000);
await ev(`document.querySelector('.nav-group[data-nav-wrap="action"] .nav-group-main').click()`);
await wait(120);
await ev(`document.querySelector('.nav-group[data-nav-wrap="action"] .tab[data-tab="agenda"]').click()`);
await wait(500);
await ev(`(() => {
  const ed = document.getElementById('daypaper-${date}-work');
  ed.innerHTML = '<div>要保留</div>';
  ed.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
  return true;
})()`);
await wait(200);
await ev(`document.querySelector('.tab[data-tab="idea"]').click()`);
await wait(1300);
const result = await ev(`(() => {
  const p = window.__mock.files()['tasks.json'].find((x) => x.id === 'delete-day');
  return p ? p.memo : '';
})()`);
const ok = /要保留/.test(result) && !/要删除/.test(result);
console.log((ok ? 'PASS' : 'FAIL') + ' 删除行不会被合并逻辑复活 ' + JSON.stringify({ memo: result }));
process.exit(ok ? 0 : 1);
