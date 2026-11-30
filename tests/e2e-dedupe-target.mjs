/* 同一天存在多个日纸副本时，必须先合并再迁移，不能留下旧副本覆盖新内容。 */
const CDP = 'http://127.0.0.1:9334';
const ORIGIN = 'http://127.0.0.1:8123';
const URL_ = ORIGIN + '/index.html?dedupe=' + Date.now();
const list = await (await fetch(CDP + '/json/list')).json();
const target = list.find((x) => x.type === 'page' && x.url.startsWith(ORIGIN)) || list.find((x) => x.type === 'page');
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
  const KEY='__mock_dedupe';
  const b64=s=>btoa(unescape(encodeURIComponent(s)));
  const ub64=s=>decodeURIComponent(escape(atob(s)));
  const seed=()=>({files:{'tasks.json':[],'checkins.json':[],'settings.json':{devices:{}}},sha:{},puts:0});
  const read=()=>{try{return JSON.parse(localStorage.getItem(KEY))||seed()}catch(e){return seed()}};
  const save=st=>localStorage.setItem(KEY,JSON.stringify(st));
  window.__mock={files:()=>read().files,setRemote:v=>{const st=read();st.files['tasks.json']=v;save(st)}};
  window.fetch=async(url,opts={})=>{
    const f=String(url).split('/').pop().split('?')[0], m=((opts&&opts.method)||'GET').toUpperCase(), st=read();
    if(m==='GET'){save(st);return{ok:true,status:200,headers:{get:()=>null},json:async()=>({content:b64(JSON.stringify(st.files[f]===undefined?[]:st.files[f])),sha:st.sha[f]||'s0'})}}
    const body=JSON.parse(opts.body);st.files[f]=JSON.parse(ub64(body.content));st.puts++;st.sha[f]='s'+st.puts;save(st);
    return{ok:true,status:200,headers:{get:()=>null},json:async()=>({content:{sha:st.sha[f]}})}};
  localStorage.setItem('ts_token_v1','fake-token');
})();`;
await send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Page.addScriptToEvaluateOnNewDocument', { source: MOCK });
await load(URL_);
await wait(700);
const dates = await ev(`(() => { const t=Core.todayStr(); return {t, y:Core.shiftDate(t,-1)}; })()`);
const stamp = new Date().toISOString();
const sec = (key, label, text) => '<div data-day-section="' + key + '"><div data-day-section-title="' + key + '"><span>' + label + '</span></div><div data-day-section-body="' + key + '"><div>' + text + '</div></div></div>';
const empty = (key, label) => sec(key, label, '<br>');
const targetBase = { id: 'dup-base', kind: 'daypaper', title: '日程 ' + dates.t, date: dates.t, memo: '工作\n\n事业\n今天原有\n生活', memoHtml: empty('work','工作') + sec('career','事业','今天原有') + empty('life','生活'), notes: [], updatedAt: '2026-01-02T00:00:00.000Z' };
const targetExtra = { id: 'dup-extra', kind: 'daypaper', title: '日程 ' + dates.t, date: dates.t, memo: '工作\n\n事业\n今天副本\n生活', memoHtml: empty('work','工作') + sec('career','事业','今天副本') + empty('life','生活'), notes: [], updatedAt: '2026-01-01T00:00:00.000Z' };
const source = { id: 'dup-y', kind: 'daypaper', title: '日程 ' + dates.y, date: dates.y, memo: '工作\n旧工作\n事业\n\n生活', memoHtml: sec('work','工作','旧工作') + empty('career','事业') + empty('life','生活'), notes: [], updatedAt: stamp };
await ev(`window.__mock.setRemote(${JSON.stringify([targetBase,targetExtra,source])}); localStorage.removeItem('ts_state_v2'); localStorage.removeItem('ts_outbox_v2');`);
await load(URL_);
await wait(2200);
const result = await ev(`(() => { const a=window.__mock.files()['tasks.json']; const t=a.filter(x=>x.kind==='daypaper'&&x.date===${JSON.stringify(dates.t)}); return {copies:t.length,text:t.map(x=>x.memo).join('\\n'),y:a.find(x=>x.id==='dup-y').memo}; })()`);
const ok = result.copies === 1 && /今天原有/.test(result.text) && /今天副本/.test(result.text) && !String(result.y).trim();
console.log((ok ? 'PASS' : 'FAIL') + ' 同日重复日纸合并 ' + JSON.stringify(result));
process.exit(ok ? 0 : 1);
