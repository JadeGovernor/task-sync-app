/* 旧设备的空白日程编辑器不能覆盖另一台设备已经写好的板块。 */
const CDP = 'http://127.0.0.1:9334';
const ORIGIN = 'http://127.0.0.1:8123';
const URL_ = ORIGIN + '/index.html?merge=' + Date.now();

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
  const KEY = '__mock_daypaper_merge';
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
await wait(600);
const date = await ev('Core.todayStr()');
const stamp = new Date().toISOString();
const careerHtml = '<div data-day-section="career"><div data-day-section-title="career"><span>事业</span></div>' +
  '<div data-day-section-body="career"><div>云端已经写好事业内容</div></div></div>';
const remote = [{
  id: 'merge-day', kind: 'daypaper', title: '日程 ' + date, date,
  memo: '工作\n\n事业\n云端已经写好事业内容\n生活',
  memoHtml: '<div data-day-section="work"><div data-day-section-title="work"><span>工作</span></div><div data-day-section-body="work"><div><br></div></div></div>' + careerHtml +
    '<div data-day-section="life"><div data-day-section-title="life"><span>生活</span></div><div data-day-section-body="life"><div><br></div></div></div>',
  notes: [], updatedAt: stamp
}];
const stale = {
  id: 'merge-day', kind: 'daypaper', title: '日程 ' + date, date,
  memo: '工作\n\n事业\n\n生活',
  memoHtml: '<div data-day-section="work"><div data-day-section-title="work"><span>工作</span></div><div data-day-section-body="work"><div><br></div></div></div>' +
    '<div data-day-section="career"><div data-day-section-title="career"><span>事业</span></div><div data-day-section-body="career"><div><br></div></div></div>' +
    '<div data-day-section="life"><div data-day-section-title="life"><span>生活</span></div><div data-day-section-body="life"><div><br></div></div></div>',
  notes: [], updatedAt: '2026-01-01T00:00:00.000Z'
};
await ev(`window.__mock.setRemote(${JSON.stringify(remote)}); localStorage.setItem('ts_state_v2', JSON.stringify({tasks:[${JSON.stringify(stale)}],checkins:[],settings:{devices:{}}})); localStorage.setItem('ts_outbox_v2', JSON.stringify([{file:'tasks',type:'task_set',task:${JSON.stringify(stale)},base:${JSON.stringify(stale)},_id:'merge-op',at:'${stamp}'}]));`);
await load(URL_);
await wait(1800);
const result = await ev(`(() => {
  const p = window.__mock.files()['tasks.json'].find((x) => x.id === 'merge-day');
  return { memo: p ? p.memo : '', html: p ? p.memoHtml : '', puts: JSON.parse(localStorage.getItem('__mock_daypaper_merge')).puts };
})()`);
const ok = result.memo.includes('云端已经写好事业内容') && result.html.includes('云端已经写好事业内容');

/* 午夜两台设备同时迁移：后到的 540 字旧快照不能把先到的完整版缩回去。 */
const dates2 = await ev(`({ a: Core.todayStr(), b: Core.shiftDate(Core.todayStr(), 1) })`);
const sec = (key, label, text) => '<div data-day-section="' + key + '"><div data-day-section-title="' + key + '"><span>' + label + '</span></div><div data-day-section-body="' + key + '"><div>' + text + '</div></div></div>';
const sourceFull = {
  id: 'concurrent-source', kind: 'daypaper', title: '日程 ' + dates2.a, date: dates2.a,
  memo: '工作\n源内容A\n源内容B\n事业\n\n生活',
  memoHtml: sec('work', '工作', '源内容A') .replace('</div></div></div>', '</div><div>源内容B</div></div></div>') +
    sec('career', '事业', '<br>') + sec('life', '生活', '<br>'),
  notes: [], updatedAt: stamp
};
const targetFull = {
  id: 'concurrent-target', kind: 'daypaper', title: '日程 ' + dates2.b, date: dates2.b,
  memo: '工作\n今天A\n今天B\n昨天剩下内容：\n源内容A\n源内容B\n事业\n\n生活',
  memoHtml: sec('work', '工作', '今天A') .replace('</div></div></div>', '</div><div>今天B</div><div><b data-rollover="1">昨天剩下内容：</b></div><div>源内容A</div><div>源内容B</div></div></div>') +
    sec('career', '事业', '<br>') + sec('life', '生活', '<br>'),
  notes: [], updatedAt: stamp, rolledFrom: [dates2.a]
};
const targetStale = Object.assign({}, targetFull, {
  memo: '工作\n今天A\n事业\n\n生活',
  memoHtml: sec('work', '工作', '今天A') + sec('career', '事业', '<br>') + sec('life', '生活', '<br>'),
  rolledFrom: [dates2.a], updatedAt: '2026-01-01T00:00:00.000Z'
});
await ev(`window.__mock.setRemote(${JSON.stringify([sourceFull, targetFull])}); localStorage.setItem('ts_state_v2', JSON.stringify({tasks:${JSON.stringify([sourceFull, targetStale])},checkins:[],settings:{devices:{}}})); localStorage.setItem('ts_outbox_v2', JSON.stringify([{file:'tasks',type:'task_set',task:${JSON.stringify(targetStale)},base:null,_id:'stale-target',at:'${stamp}'}]));`);
await load(URL_);
await wait(1800);
const concurrent = await ev(`(() => { const p = window.__mock.files()['tasks.json'].find((x) => x.id === 'concurrent-target'); return p ? p.memo : ''; })()`);
const okConcurrent = /今天A/.test(concurrent) && /今天B/.test(concurrent) && /源内容A/.test(concurrent) && /源内容B/.test(concurrent);

/* 目标日纸还没收全源内容时，迁移清空源日纸的操作必须被拒绝。 */
const targetPartial = Object.assign({}, targetFull, {
  memo: '工作\n今天A\n事业\n\n生活',
  memoHtml: sec('work', '工作', '今天A') + sec('career', '事业', '<br>') + sec('life', '生活', '<br>')
});
const clearSource = Object.assign({}, sourceFull, {
  memo: '', memoHtml: '', rolledTo: dates2.b, updatedAt: new Date().toISOString()
});
await ev(`window.__mock.setRemote(${JSON.stringify([sourceFull, targetPartial])}); localStorage.setItem('ts_state_v2', JSON.stringify({tasks:${JSON.stringify([sourceFull, targetPartial])},checkins:[],settings:{devices:{}}})); localStorage.setItem('ts_outbox_v2', JSON.stringify([{file:'tasks',type:'task_set',task:${JSON.stringify(clearSource)},base:${JSON.stringify(sourceFull)},_id:'unsafe-clear',at:'${new Date().toISOString()}'}]));`);
await load(URL_);
await wait(1800);
const sourceAfterClear = await ev(`(() => { const p = window.__mock.files()['tasks.json'].find((x) => x.id === 'concurrent-source'); return p ? p.memo : ''; })()`);
const okClearGuard = /源内容A/.test(sourceAfterClear) && /源内容B/.test(sourceAfterClear);

/* 反向验证：用户在 base 里本来有这一段，主动清空时仍然允许删除。 */
const now = new Date().toISOString();
await ev(`window.__mock.setRemote(${JSON.stringify(remote)}); localStorage.setItem('ts_state_v2', JSON.stringify({tasks:[${JSON.stringify(remote[0])}],checkins:[],settings:{devices:{}}})); localStorage.setItem('ts_outbox_v2', JSON.stringify([{file:'tasks',type:'task_set',task:${JSON.stringify(Object.assign({}, stale, { updatedAt: now }))},base:${JSON.stringify(remote[0])},_id:'delete-op',at:'${now}'}]));`);
await load(URL_);
await wait(11500);
const deleted = await ev(`(() => { const p = window.__mock.files()['tasks.json'].find((x) => x.id === 'merge-day'); return p ? p.memo : ''; })()`);
const okDelete = !deleted.includes('云端已经写好事业内容');
console.log((ok && okConcurrent && okClearGuard && okDelete ? 'PASS' : 'FAIL') + ' 日程板块三方合并 / 并发迁移防回退 ' +
  JSON.stringify({ result, concurrent, sourceAfterClear, deleted }));
process.exit(ok && okConcurrent && okClearGuard && okDelete ? 0 : 1);
