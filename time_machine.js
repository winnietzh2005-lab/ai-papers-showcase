/* 科研时光机。按 UTC 月组装主题矩阵和 P5 短语序列，论文只读当前选择的一页。 */
(function () {
  "use strict";
  const PS = window.PS, TC = PS.topicCross;
  const {esc, fmtNum:num, fmtPct:pct} = PS;
  const PAGE_SIZE = 5, STEP_MS = 2600;

  function frame(entry, groups) {
    const {month, all} = entry;
    const valid = n => Number.isSafeInteger(n) && n >= 0 && n <= all;
    if (!valid(all) || !all) throw Error("当月分母缺失或为零。");
    const cells = new Map();
    for (const [i,a] of groups.entries()) for (const b of groups.slice(i)) {
      const pair = TC.pairFor(entry, a, b, groups);
      const na = entry.groups?.[a], nb = entry.groups?.[b];
      const both = pair?.both, union = pair?.union;
      const ratio = union ? both / union : null;
      if (!valid(na) || !valid(nb) || !valid(both) || !valid(union) || both > Math.min(na,nb)
          || (a === b && both !== na) || union !== na + nb - both
          || (union ? !Number.isFinite(pair.jaccard) || Math.abs(pair.jaccard-ratio)>0.00000051 : pair.jaccard !== null))
        throw Error("主题矩阵的交集、并集或占比不一致。");
      const key = TC.cellKey(a,b,groups);
      cells.set(key,{key,a,b,na,nb,both,union,ratio,share:both/all});
    }
    return {month,all,cells};
  }

  function timeline(cross, kw, dataset) {
    const sha = dataset?.sha256, groups = cross?.groups;
    if (!sha || cross?.snapshot?.dataset_sha256 !== sha || !cross.months?.length
        || groups?.length !== TC.DEFAULT_GROUPS.length || !TC.DEFAULT_GROUPS.every(g=>groups.includes(g)))
      throw Error("主题数据缺失或与当前快照不符。");
    const rows = cross.months.map(m=>frame(m,groups));
    if (rows.some((r,i)=>!/^\d{4}-(0[1-9]|1[0-2])$/.test(r.month) || (i && rows[i-1].month >= r.month))
        || rows.reduce((sum,r)=>sum+r.all,0) !== dataset.record_count)
      throw Error("月份顺序或快照总篇数不一致。");
    const result = {rows, windows:[], groups, sha};
    rows.forEach((row,i)=>{
      const m = cross.periods?.months?.[i];
      row.reason = cross.periods?.verified && m?.month === row.month && m.all === row.all
        ? m.coverage || "覆盖信息不完整" : "覆盖未核实";
    });
    // 缺短语或两套覆盖证据不一致时，仍可手动核对原矩阵，禁止跨月播放。
    const periods = kw?.periods, phrases = kw?.phrases, names = cross.rule?.keyword_phrases;
    if (kw?.snapshot?.dataset_sha256 !== sha || kw.snapshot.e6_run_dir !== cross.snapshot.e6_run_dir
        || !names?.length || phrases?.scope !== "all" || phrases.tracked?.length !== names.length
        || names.some((name,i)=>name !== phrases.tracked[i].phrase)
        || periods?.months?.length !== rows.length || cross.periods?.months?.length !== rows.length
        || rows.some(({month,all},i)=>{
          const a = cross.periods.months[i], b = periods.months[i];
          return b.month !== month || b.all !== all || ["month","all","state","included","partial"].some(k=>a[k]!==b[k]);
        })) return result;
    const scans = [...phrases.tracked,phrases.union].map(p=>PS.keywordChange.evolution(periods,p?.series,"all"));
    const union = scans.pop();
    if ([...scans,union].some(s=>s.error || s.rows.some(r=>r.rate == null))
        || rows.some((r,i)=>union.rows[i].df !== cross.months[i].groups[TC.KEYWORD_TOPIC]
          || scans.some(s=>s.rows[i].df>union.rows[i].df)
          || scans.reduce((sum,s)=>sum+s.rows[i].df,0)<union.rows[i].df)) return result;
    rows.forEach((r,i)=>{ r.terms = scans.map((s,j)=>({name:names[j],...s.rows[i]})); });
    const allowed = new Set((cross.periods.pairs || []).map(p=>p.prev+".."+p.curr));
    // P5 仅接受至少三个连续合格月。取所有短语、主题审核都允许的相邻边，再切分窗口。
    const edges = scan=>new Set(scan.windows.flatMap(w=>w.slice(1).map(r=>r.month)));
    const common = [...scans,union].map(edges);
    let run = [];
    for (const [i,row] of rows.entries()) {
      if (cross.periods.verified !== true || !allowed.has(rows[i-1]?.month+".."+row.month)
          || !common.every(set=>set.has(row.month))) run = [];
      run.push(i);
      if (run.length === 3) result.windows.push(run);
    }
    return result;
  }

  function canAdvance(windows, index, reduced) {
    return !reduced && windows.some(w=>w.includes(index) && w.includes(index+1));
  }

  function network(row, groups, selected) {
    const positions = new Map(groups.map((g,i)=>{
      const angle = -Math.PI/2 + i*2*Math.PI/groups.length;
      return [g,[200+145*Math.cos(angle),161+118*Math.sin(angle)]];
    }));
    const at = (g,i)=>positions.get(g)[i];
    const links = [], nodes = [];
    for (const c of row.cells.values()) {
      const {a,b,key} = c;
      if (a === b) {
        const active = selected.a===a || selected.b===a;
        nodes.push(`<g data-pick="${key}" transform="translate(${positions.get(a)})">
          <circle r="${15+30*Math.sqrt(c.share)}" fill="${PS.topicFill(a)}" stroke="${active?"var(--text)":"var(--surface)"}" stroke-width="${active?4:2}"/>
          <text text-anchor="middle" dy="5">${TC.abbrOf(a)}</text></g>`);
      } else if (c.both) {
        const path = `M${at(a,0)},${at(a,1)} L${at(b,0)},${at(b,1)}`;
        links.push(`<g data-pick="${key}" class="${selected.key===key?"chosen":""}">
          <path d="${path}" stroke="transparent" stroke-width="18"/>
          <path d="${path}" stroke-width="${1+18*c.ratio}"/></g>`);
      }
    }
    return `<svg viewBox="0 0 400 310" aria-hidden="true">${links.join("")}${nodes.join("")}</svg>`;
  }

  function matrix(row, groups, selected) {
    return `<table aria-label="主题占比与同月交并比"><thead><tr><th>主题</th>${groups.map(g=>`<th>${TC.abbrOf(g)}</th>`).join("")}</tr></thead>
      <tbody>${groups.map(a=>`<tr><th scope="row">${TC.abbrOf(a)}</th>${groups.map(b=>{
        const c=row.cells.get(TC.cellKey(a,b,groups));
        const text = a===b ? pct(c.share) : c.union ? pct(c.ratio) : "—";
        const name = a===b ? TC.labelOf(a)+" 占比" : TC.labelOf(a)+" 与 "+TC.labelOf(b)+" 交并比";
        return `<td><button data-pick="${c.key}" class="${a===b?"diagonal":""}" aria-pressed="${c.key===selected.key}"
          aria-label="${esc(name)} ${c.union || a===b ? text : "空并集"}">${text}</button></td>`;
      }).join("")}</tr>`).join("")}</tbody></table>`;
  }

  function mount(host, cross, kw, dataset, params) {
    let model;
    try { model = timeline(cross,kw,dataset); }
    catch (err) {
      host.innerHTML = `<p class="note warn">${esc(err.message)} 请刷新后重试。</p>`;
      return;
    }
    const {rows,windows,groups,sha} = model;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let index = rows.findIndex(r=>r.month===params.range);
    if (index < 0) index = windows.at(-1)?.[0] ?? rows.length-1;
    let key = TC.parseCellParam(params.cell,groups)?.key || TC.defaultCell("cs.AI",groups).key;
    let timer = null, request;
    const get = id=>host.querySelector("#tm-"+id);
    host.innerHTML = `<article class="card tm">
      <div class="card-title-row"><h2>科研时光机</h2><strong id="tm-date" aria-live="polite"></strong></div>
      <div class="tm-controls">
        <button class="btn small" id="tm-prev">上月</button>
        <div class="tm-track"><input type="range" min="0" max="${rows.length-1}" step="1" id="tm-month" aria-label="UTC 发布月">
          <div class="tm-scale" aria-hidden="true"></div></div>
        <button class="btn small" id="tm-next">下月</button>
        <button class="btn small primary" id="tm-play">播放</button>
      </div>
      <p class="card-sub" id="tm-status"></p>
      <details><summary id="tm-coverage">当月覆盖依据</summary><p id="tm-reason"></p></details>
      <div class="tm-grid">
        <div><div id="tm-graph"></div>
          <p class="card-sub">节点越大，主题占当月样本的比例越高。线越粗，同月交并比越高。位置固定，连线只表示共同命中。</p></div>
        <div><div id="tm-matrix"></div>
          <p class="card-sub">选节点、连线或表格核对论文。对角线为主题占比，其余为 Jaccard。空并集显示“—”。</p>
          <div id="tm-selection" class="net-current" aria-live="polite"></div></div>
      </div>
      <div class="tm-key">${groups.map(g=>`<span style="--tone:${PS.topicFill(g)}">${TC.abbrOf(g)} · ${esc(TC.labelOf(g))}</span>`).join("")}</div>
      <h3>每千篇命中数 <small>当月全部论文 · 标题与摘要合并匹配，每篇每短语计一次</small></h3>
      <div id="tm-terms"></div>
      <h3>命中论文 <small>按发布日期倒序，点标题查看详情</small></h3>
      <div id="tm-papers" aria-live="polite"></div></article>`;

    const scale = host.querySelector(".tm-scale");
    scale.innerHTML = rows.map((row,i)=>i===0 || i===rows.length-1 || rows.length<=6
      ? `<span style="left:${100*i/Math.max(1,rows.length-1)}%">${row.month}</span>` : "").join("");

    function controls() {
      const row = rows[index], playing = timer !== null;
      scale.querySelectorAll("span").forEach(span=>span.classList.toggle("current",span.textContent===row.month));
      get("month").value = index;
      get("month").setAttribute("aria-valuetext",row.month);
      get("prev").disabled = !index;
      get("next").disabled = index === rows.length-1;
      get("play").textContent = playing ? "暂停" : "播放";
      get("play").disabled = !playing && !canAdvance(windows,index,reduced.matches);
      const mode = reduced.matches ? "已开启减少动效，请手动切月。"
        : !row.terms ? "关键词序列或覆盖依据未通过核对，已停用播放。"
        : !windows.length ? "没有连续三个可比月，播放已停用。可手动浏览单月样本。"
        : get("play").disabled ? "已到窗口末尾或遇到缺口。请手动选择可播放月份。"
        : playing ? "正在播放，遇到缺口自动停止。" : "可播放连续合格月份。";
      get("status").textContent = mode + (windows.length ? " 可比窗口 " + windows.map(w=>rows[w[0]].month+" 至 "+rows[w.at(-1)].month).join("、") : "")
        + " 仅描述定向样本。";
    }
    function stop() {
      clearTimeout(timer);
      timer = null;
    }
    function pause() { stop(); controls(); }
    function schedule() {
      if (!canAdvance(windows,index,reduced.matches)) return pause();
      timer = setTimeout(()=>{
        if (document.hidden || !host.isConnected || !canAdvance(windows,index,reduced.matches)) return pause();
        index++;
        render();
        schedule();
      },STEP_MS);
      controls();
    }
    async function papers(page,focus=false) {
      request?.abort();
      const current = request = new AbortController();
      const row = rows[index], c = row.cells.get(key);
      const list = get("papers"), count = c.both;
      if (!count) { list.textContent="所选集合没有命中论文。"; return; }
      const {from,to} = PS.linkage.monthBounds(row.month);
      const selected = [...new Set([c.a,c.b])];
      const query = new URLSearchParams({groups:selected.join(","),date_from:from,date_to:to,
        sort:"published_desc",page,page_size:PAGE_SIZE});
      list.textContent = "正在核对论文…";
      try {
        const data = await PS.api("/api/papers?"+query,{signal:current.signal});
        if (current.signal.aborted) return;
        const items = data.items;
        if (data.dataset_sha256 !== sha || data.total!==count || data.page!==page || !Array.isArray(items)
            || items.length!==Math.min(PAGE_SIZE,count-(page-1)*PAGE_SIZE)
            || new Set(items.map(p=>p.paper_id)).size!==items.length
            || items.some(p=>!p.paper_id || p.published_at?.slice(0,7)!==row.month
              || selected.some(g=>g!==TC.KEYWORD_TOPIC && !p.categories?.includes(g))))
          throw Error("论文、月份或快照与矩阵不一致。");
        const last = Math.ceil(count/PAGE_SIZE);
        list.innerHTML = `<div class="bench-actions">
          <button class="btn small" data-page="${page-1}" ${page===1?"disabled":""}>上一页</button>
          <span>第 ${page} / ${last} 页 · 共 ${num(count)} 篇</span>
          <button class="btn small" data-page="${page+1}" ${page===last?"disabled":""}>下一页</button></div>
          ${items.map(p=>`<button class="river-paper" data-id="${esc(p.paper_id)}"><span>${esc(p.title)}</span>
            <small>${esc(p.paper_id)} · ${esc(p.published_at.slice(0,10))}</small></button>`).join("")}`;
        if (focus) list.querySelector("[data-id]")?.focus({preventScroll:true});
      } catch (err) {
        if (current.signal.aborted) return;
        pause();
        list.innerHTML=`<p role="alert">${esc(err.message)} <button class="btn small" data-page="${page}">重试</button></p>`;
      }
    }
    function render() {
      const row = rows[index], c = row.cells.get(key);
      controls();
      get("date").textContent = row.month+" · "+num(row.all)+" 篇";
      get("reason").textContent = row.reason;
      const audit = cross.periods?.months?.[index];
      const state = row.reason === "覆盖未核实" ? row.reason : audit?.state === "complete" ? "覆盖完整" : "覆盖不完整";
      get("coverage").textContent = row.month+" · "+state+"，展开查看依据";
      get("graph").innerHTML = network(row,groups,c);
      get("matrix").innerHTML = matrix(row,groups,c);
      const name = g=>esc(TC.labelOf(g));
      get("selection").innerHTML = c.a===c.b
        ? `<small>${name(c.a)} · 占当月样本</small><strong>${pct(c.share,2)}</strong>${num(c.both)} / ${num(row.all)} 篇`
        : `<small>${name(c.a)} ${num(c.na)} 篇 × ${name(c.b)} ${num(c.nb)} 篇</small>
          <strong>${c.union?pct(c.ratio,2):"空并集，无法计算"}</strong>交集 ${num(c.both)} / 并集 ${num(c.union)} 篇`;
      get("terms").innerHTML = row.terms?.map(t=>`<div>${esc(t.name)}<strong>${t.rate.toFixed(2)}</strong>
        <small>${num(t.df)} / ${num(t.den)} 篇</small></div>`).join("") || "短语统计未核实。";
      PS.router.setHash(PS.router.buildHash("analytics",{view:"time",range:row.month,cell:key}),{replace:true});
      papers(1);
    }
    get("month").oninput = e=>{ stop(); index=Number(e.target.value); render(); };
    get("prev").onclick = ()=>{ stop(); index--; render(); };
    get("next").onclick = ()=>{ stop(); index++; render(); };
    get("play").onclick = ()=>timer===null ? schedule() : pause();
    host.onclick = event=>{
      const el = event.target.closest("[data-pick],[data-page],[data-id]");
      if (!el) return;
      pause();
      if (el.dataset.pick) {
        const slot = [...get("matrix").querySelectorAll("button")].indexOf(el);
        key = el.dataset.pick;
        render();
        get("matrix").querySelectorAll("button")[slot]?.focus({preventScroll:true});
      } else if (el.dataset.page) {
        papers(Number(el.dataset.page),true);
      } else PS.ui.openDetail(el.dataset.id,el);
    };
    const lifecycle = new AbortController();
    reduced.addEventListener("change",pause,{signal:lifecycle.signal});
    document.addEventListener("visibilitychange",pause,{signal:lifecycle.signal});
    PS.router.onCleanup(()=>{clearTimeout(timer); request?.abort(); lifecycle.abort();});
    render();
  }
  PS.timeMachine = {mount,frame,timeline,canAdvance};
})();

