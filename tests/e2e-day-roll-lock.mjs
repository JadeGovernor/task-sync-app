/* 跨天后旧编辑器不能再把昨天写回云端；只允许午夜前最后一次封存。 */
const CDP = 'http://127.0.0.1:9334';
const ORIGIN = 'http://127.0.0.1:8123';
const URL_ = ORIGIN + '/index.html?roll-lock=' + Date.now();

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
  const KEY = '__mock_day_lock';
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
const oldDate = await ev('Core.todayStr()');
const stamp = new Date().toISOString();
const sec = (key, label, text) =>
  '<div data-day-section="' + key + '"><div data-day-section-title="' + key + '"><span>' + label +
  '</span></div><div data-day-section-body="' + key + '"><div>' + text + '</div></div></div>';
const remote = [{
  id: 'lock-old', kind: 'daypaper', title: '日程 ' + oldDate, date: oldDate,
  memo: '工作\n云端原内容\n事业\n\n生活',
  memoHtml: sec('work', '工作', '云端原内容') + sec('career', '事业', '<br>') + sec('life', '生活', '<br>'),
  notes: [], updatedAt: stamp
}];
await ev(`window.__mock.setRemote(${JSON.stringify(remote)}); localStorage.removeItem('ts_state_v2'); localStorage.removeItem('ts_outbox_v2');`);
await load(URL_);
await wait(900);
await ev(`document.querySelector('.nav-group[data-nav-wrap="action"] .nav-group-main').click()`);
await wait(150);
await ev(`document.querySelector('.nav-group[data-nav-wrap="action"] .tab[data-tab="agenda"]').click()`);
await wait(500);
await ev(`(() => {
  const ed = document.getElementById('daypaper-${oldDate}-work');
  ed.innerHTML = '<div>旧页面残留内容</div>';
  ed.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);
/* 模拟页面跨过 00:00:03，但没有点击、没有切 tab；只靠前台自动日期检查。 */
await ev(`(() => {
  const RealDate = Date;
  window.Date = class extends RealDate {
    constructor(...args) { args.length ? super(...args) : super(RealDate.now() + 86400000); }
    static now() { return RealDate.now() + 86400000; }
  };
  return true;
})()`);
await wait(5000);
const result = await ev(`(() => {
  const all = window.__mock.files()['tasks.json'] || [];
  const old = all.find((x) => x.id === 'lock-old');
  const nextDate = Core.shiftDate('${oldDate}', 1);
  const next = all.find((x) => x.kind === 'daypaper' && x.date === nextDate);
  return {
    old: old ? old.memo : null,
    oldRolledTo: old ? old.rolledTo : null,
    next: next ? next.memo : null,
    oldEditor: !!document.getElementById('daypaper-${oldDate}-work'),
    nextEditor: !!document.getElementById('daypaper-' + nextDate + '-work')
  };
})()`);
const ok = result.old != null && !result.old.includes('旧页面残留内容') && !!result.oldRolledTo &&
  !result.oldEditor && result.nextEditor;
console.log((ok ? 'PASS' : 'FAIL') + ' 跨天后旧编辑器不能写回 ' + JSON.stringify(result));
process.exit(ok ? 0 : 1);
