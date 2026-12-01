/* 旧页面把三层日纸压平成纯文本后，不能再次把「事业 / 生活」写进工作。 */
const CDP = 'http://127.0.0.1:9334';
const ORIGIN = 'http://127.0.0.1:8123';
const URL_ = ORIGIN + '/index.html?flatten=' + Date.now();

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
  const KEY = '__mock_daypaper_flatten';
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
await wait(500);

const date = await ev('Core.todayStr()');
const stamp = new Date().toISOString();
const sec = (key, label, text) =>
  '<div data-day-section="' + key + '"><div data-day-section-title="' + key + '"><span>' + label +
  '</span></div><div data-day-section-body="' + key + '"><div>' + text + '</div></div></div>';
const remote = [{
  id: 'flatten-day', kind: 'daypaper', title: '日程 ' + date, date,
  memo: '工作\n云端工作\n事业\n云端事业\n生活\n云端生活',
  memoHtml: sec('work', '工作', '云端工作') + sec('career', '事业', '云端事业') + sec('life', '生活', '云端生活'),
  notes: [], updatedAt: stamp
}];
const flatHtml = '<div data-day-section="work"><div data-day-section-title="work"><span>工作</span></div>' +
  '<div data-day-section-body="work"><div>工作</div><div>本地工作</div><div>事业</div>' +
  '<div>本地事业</div><div>生活</div><div>本地生活</div></div></div>' +
  sec('career', '事业', '<br>') + sec('life', '生活', '<br>');
const flatHtmlNoSections = '<div>工作</div><div>本地工作</div><div>事业</div>' +
  '<div>本地事业</div><div>生活</div><div>本地生活</div>';
const flat = {
  id: 'flatten-day', kind: 'daypaper', title: '日程 ' + date, date,
  /* 故意多一个空行，复现 memo 与 memoHtml 轻微不一致。 */
  memo: '工作\n本地工作\n\n事业\n本地事业\n生活\n本地生活',
  memoHtml: flatHtmlNoSections, notes: [], updatedAt: '2026-01-01T00:00:00.000Z'
};
const now = new Date().toISOString();
await ev(`window.__mock.setRemote(${JSON.stringify(remote)}); localStorage.setItem('ts_state_v2', JSON.stringify({tasks:[${JSON.stringify(flat)}],checkins:[],settings:{devices:{}}})); localStorage.setItem('ts_outbox_v2', JSON.stringify([{file:'tasks',type:'task_set',task:${JSON.stringify(Object.assign({}, flat, { updatedAt: now }))},base:${JSON.stringify(flat)},_id:'flat-op',at:${JSON.stringify(now)}}]));`);
await load(URL_);
await wait(11500);

const result = await ev(`(() => {
  const p = window.__mock.files()['tasks.json'].find((x) => x.id === 'flatten-day');
  if (!p) return { error: 'missing' };
  const box = document.createElement('div');
  box.innerHTML = p.memoHtml || '';
  const body = (key) => {
    const node = box.querySelector('[data-day-section-body="' + key + '"]');
    return node ? node.textContent.trim() : '';
  };
  return { work: body('work'), career: body('career'), life: body('life'), html: p.memoHtml || '' };
})()`);
const okStale = result.work.includes('云端工作') &&
  result.career.includes('云端事业') && !result.work.includes('云端事业') &&
  result.life.includes('云端生活') && !result.work.includes('云端生活') &&
  result.html.includes('data-day-section="career"') &&
  result.html.includes('data-day-section="life"');

const flatNew = Object.assign({}, flat, {
  memo: '工作\n本地工作\n本地新增工作\n事业\n本地事业\n生活\n本地生活',
  memoHtml: flatHtml.replace('<div>事业</div>', '<div>本地新增工作</div><div>事业</div>')
});
await ev(`window.__mock.setRemote(${JSON.stringify(remote)}); localStorage.setItem('ts_state_v2', JSON.stringify({tasks:[${JSON.stringify(flat)}],checkins:[],settings:{devices:{}}})); localStorage.setItem('ts_outbox_v2', JSON.stringify([{file:'tasks',type:'task_set',task:${JSON.stringify(Object.assign({}, flatNew, { updatedAt: new Date().toISOString() }))},base:${JSON.stringify(flat)},_id:'flat-new-op',at:${JSON.stringify(new Date().toISOString())}}]));`);
await load(URL_);
await wait(11500);
const resultNew = await ev(`(() => {
  const p = window.__mock.files()['tasks.json'].find((x) => x.id === 'flatten-day');
  if (!p) return { error: 'missing' };
  const box = document.createElement('div');
  box.innerHTML = p.memoHtml || '';
  const body = (key) => {
    const node = box.querySelector('[data-day-section-body="' + key + '"]');
    return node ? node.textContent.trim() : '';
  };
  return { work: body('work'), career: body('career'), life: body('life'), html: p.memoHtml || '' };
})()`);
const okNew = resultNew.work.includes('本地新增工作') &&
  resultNew.career.includes('云端事业') && !resultNew.work.includes('云端事业') &&
  resultNew.life.includes('云端生活') && !resultNew.work.includes('云端生活') &&
  resultNew.html.includes('data-day-section="career"') &&
  resultNew.html.includes('data-day-section="life"');
const ok = okStale && okNew;
console.log((ok ? 'PASS' : 'FAIL') + ' 压平日程自动拆回三板块 ' +
  JSON.stringify({ stale: result, changed: resultNew }));
process.exit(ok ? 0 : 1);
