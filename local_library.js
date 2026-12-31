/* 浏览器端个人文献库。仅在用户开启后保存论文编号、加入时间、订阅条件和主动保存的路线。
 * 公开站不请求个人 API。快照更新后，以规则各自的采集水位识别新提醒。 */
(function () {
  "use strict";
  const PS = window.PS;
  if (!PS.STATIC) return;
  const key = "paperscope.library.v1:" + location.pathname.replace(/index\.html$/, "");
  const kinds = ["read","favorites","subscriptions"];
  const MAX_RULES = 20, MAX_SAVED = 5000, PAGE = 20, MAX_TRAILS = 20;
  const supported = () => PS.meta?.browser_features?.local_library === 1;
  const empty = () => ({version:1, read:[], favorites:[], subscriptions:[], rules:[]});
  const invalid = "本机文献库无法读取，请检查浏览器存储权限或清除本机文献库。";
  let problem = "";
  function load() {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const d = JSON.parse(raw);
    if (d?.version!==1 || !kinds.every(k=>Array.isArray(d[k]) && d[k].length<=MAX_SAVED &&
        d[k].every(x=>typeof x.paper_id==="string" && Number.isFinite(Date.parse(x.created_at)))) ||
        (d.trails !== undefined && (!Array.isArray(d.trails) || d.trails.length>MAX_TRAILS ||
          !d.trails.every(t=>PS.reading.valid(t) && Object.keys(t).length===2))) ||
        !Array.isArray(d.rules) || d.rules.length>MAX_RULES ||
        !d.rules.every(r=>/^[0-9a-f-]{36}$/.test(r.id) && ["keyword","category"].includes(r.field)
          && typeof r.value==="string" && r.value.length>=2 && r.value.length<=80 && Number.isFinite(r.since))) {
      throw new Error(invalid);
    }
    return d;
  }
  function refresh() {
    if (PS.campus) return PS.campus.refresh();
    let d = null;
    problem = "";
    if (supported()) {
      try { d = load(); } catch { problem = invalid; }
    }
    PS.state.userState = d || empty();
    PS.state.localEnabled = !!d;
    if (!d?.rules.some(r=>r.field==="keyword")) PS.clearWatchCache?.();
    const note = document.getElementById("static-note");
    if (note && supported()) note.textContent = d ? "文献保存在本机" : "公开快照 · 无服务端写入";
  }
  function save(change, create=false) {
    if (!supported()) throw new Error("当前快照不支持本机文献库。");
    let d;
    try { d = load(); } catch { throw new Error(invalid); }
    if (!d && !create) throw new Error("本机文献库已关闭，请重新开启。");
    d ||= empty();
    const result = change(d);
    try { localStorage.setItem(key, JSON.stringify(d)); }
    catch { throw new Error("浏览器存储不可用或空间不足，操作未保存。"); }
    refresh();
    return result;
  }
  const active = () => supported() && !!PS.state.localEnabled;
  function enable() { save(()=>{},true); }
  function clear() {
    try { localStorage.removeItem(key); }
    catch { throw new Error(invalid); }
    refresh();
  }
  function toggle(kind, id) {
    if (PS.campus) return PS.campus.change({op:kind,paper:id});
    if (!kinds.includes(kind) || !id) throw new Error("无效的文献操作。");
    save(d=>{
      const i=d[kind].findIndex(x=>x.paper_id===id);
      if(i>=0) d[kind].splice(i,1);
      else {
        if(d[kind].length>=MAX_SAVED) throw new Error("已达到本机列表上限。");
        d[kind].push({paper_id:id,created_at:new Date().toISOString()});
      }
    });
    PS.toast("已更新本机文献库","ok");
  }
  // 只认采集时间，不把发表时间当作新采集证据，也不把首次订阅前的存量记为新提醒。
  function watermark() {
    const t = Date.parse(PS.meta.dataset.latest_collected_at);
    if (!Number.isFinite(t)) throw new Error("缺少采集水位，不能更新提醒。");
    return t;
  }
  function ruleId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, n=>n.toString(16).padStart(2,"0")).join("");
    return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join("-");
  }
  function add(field, raw) {
    if (PS.campus) return PS.campus.change({op:"add",field,value:raw});
    const value=raw.trim().replace(/\s+/gu," ");
    if(!["keyword","category"].includes(field) || value.length<2 || value.length>80 || !/[\p{L}\p{N}]/u.test(value))
      throw new Error("订阅条件应为 2 至 80 个字符，并含字母或数字。");
    return save(d=>{
      const old=d.rules.find(x=>x.field===field && x.value.toLowerCase()===value.toLowerCase());
      if(old) return {created:false,rule:old};
      if(d.rules.length>=MAX_RULES) throw new Error("已达到订阅上限。");
      const rule={id:ruleId(),field,value,since:watermark()};
      d.rules.push(rule);
      return {created:true,rule};
    });
  }
  function update(id, ack) {
    if (PS.campus) return PS.campus.change({op:ack?"ack":"cancel",id});
    save(d=>{
      const i=d.rules.findIndex(r=>r.id===id);
      if(i<0) throw new Error("订阅已变更，请刷新。");
      if(ack) d.rules[i].since=Math.max(d.rules[i].since,watermark());
      else d.rules.splice(i,1);
    });
  }
  let catalog;
  async function feed(params,onProgress) {
    const papers=await PS.loadStaticPapers();
    if (!active()) throw new Error(problem || "本机文献库未开启。");
    if (!catalog) {
      const byId=new Map(papers.map(p=>[p.paper_id,p]));
      const categories=[...new Set(papers.flatMap(p=>p.categories || []))].sort();
      const to=PS.meta.dataset.max_published_at?.slice(0,10);
      const from=to ? new Date(Date.parse(to)-6*86400000).toISOString().slice(0,10) : null;
      catalog={byId,categories,from,to};
    }
    const {byId,categories,from,to}=catalog;
    const us=PS.state.userState;
    // 展示时补回当前论文信息，持久层仅保存编号和添加时间。
    for (const k of kinds) us[k]=us[k].map(({paper_id,created_at})=>({...byId.get(paper_id),paper_id,created_at}));
    const read=new Set(us.read.map(p=>p.paper_id));
    const rules=us.rules.map(r=>({...r,term:r.value.toLowerCase(),count:0,alerts:0}));
    const view=params.get("view"), selected=params.get("rule_id"), status=params.get("status");
    const words=rules.filter(r=>r.field==="keyword");
    const index=words.length ? await PS.subscriptionHits(papers,words,onProgress) : null;
    const totals={matches:0,alerts:0,recent:0}, items=[];
    // 单次扫描 O(论文数 × 订阅数)，多规则命中同一篇只展示一次。
    for(const [i,p] of papers.entries()) {
      const matches=[], alerts=[];
      const day=p.published_at?.slice(0,10);
      const recent=from && day>=from && day<=to;
      if (recent) totals.recent++;
      const title=index?.fold(p.title||"");
      for(const r of rules) {
        if(r.field==="category" ? !(p.categories||[]).includes(r.value) : !title.includes(r.term) && !index.matches(r.id,i)) continue;
        r.count++; matches.push(r.id);
        if(Date.parse(p.collected_at)>r.since) { r.alerts++; alerts.push(r.id); }
      }
      if(matches.length) totals.matches++;
      if(alerts.length) totals.alerts++;
      const ids=view==="alerts"?alerts:matches;
      if(view==="recent" ? !recent : selected ? !ids.includes(selected) : !ids.length) continue;
      if(status!=="all" && read.has(p.paper_id)!==(status==="read")) continue;
      items.push({...p,matches,alerts});
    }
    const field=view==="alerts"?"collected_at":"published_at";
    items.sort((a,b)=>String(b[field]||"").localeCompare(String(a[field]||"")) || a.paper_id.localeCompare(b.paper_id));
    const page=Math.max(1,Math.min(Number(params.get("page"))||1,Math.ceil(items.length/PAGE)));
    return {items:items.slice((page-1)*PAGE,page*PAGE),total:items.length,page,page_size:PAGE,
      totals,rules,categories,limit:MAX_RULES,recent_from:from,recent_to:to,snapshot:PS.meta.dataset.sha256};
  }
  function saveTrail({snap,trail}, remove=false) {
    if (PS.campus || !active() || !PS.reading.valid({snap,trail}) || (!remove && snap!==PS.meta.dataset.sha256))
      throw Error("请检查本机文献库和路线快照。");
    save(d=>{
      const list = d.trails ||= [];
      const i = list.findIndex(t=>t.snap===snap && t.trail===trail);
      if (remove) {
        if (i>=0) list.splice(i,1);
      } else if (i<0) {
        if (list.length>=MAX_TRAILS) throw Error("本机最多保存 "+MAX_TRAILS+" 条路线，请先移除一条。");
        list.unshift({snap,trail});
      }
    });
  }
  PS.localLibrary={active,supported,refresh,enable,clear,toggle,add,update,feed,saveTrail,error:()=>problem};
  window.addEventListener("storage",e=>{
    if (!PS.campus && (e.key===key || e.key===null) && supported()) {
      refresh();
      PS.ui.closeDialog();
      PS.router.refresh();
    }
  });
})();
