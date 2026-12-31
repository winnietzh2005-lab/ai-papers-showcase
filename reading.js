/* 论文探索 · 阅读路线。地址只携带同一快照和有序的公开编号，逐步重算依据。 */
(function () {
  "use strict";
  const PS = window.PS, {esc} = PS;
  const limit = 12, count = 5;
  const paperId = id => typeof id === "string" && /^(?:\d{4}\.\d{4,5}|[a-zA-Z][a-zA-Z0-9.-]{0,90}\/\d{7})$/.test(id);
  function valid(p) {
    if (typeof p?.snap !== "string" || !/^[a-f0-9]{64}$/.test(p.snap) ||
        typeof p.trail !== "string" || p.trail.length > 101*limit) return false;
    const ids = p.trail.split(",");
    return ids.length <= limit && ids.every(paperId) && new Set(ids).size === ids.length;
  }
  const href = ids => esc(PS.router.buildHash("discovery", {trail:ids.join(","), snap:PS.meta.dataset.sha256}));
  function start(id) {
    if (!valid({snap:PS.meta?.dataset?.sha256, trail:id}) || !paperId(id)) return "";
    return `<a class="btn small" data-start-trail="${esc(id)}" href="${href([id])}">阅读路线</a>`;
  }

  function evidence(a,b) {
    const common = (left,right)=>{
      const other = new Set(right);
      return [...new Set(left)].filter(v=>other.has(v)).sort();
    };
    const tokenize = PS.keywordChange.tokenizeText;
    const terms = common(tokenize(a.title),tokenize(b.title));
    const categories = common(a.categories,b.categories);
    if (a.paper_id === b.paper_id || !terms.length || (terms.length < 2 && !categories.length))
      throw Error("相邻论文不符合推荐规则。");
    return {terms,categories};
  }

  // 取前 5 + 已读前序篇数条。排除路线中的编号后仍可补足前五，保持服务端排序。
  function choices(seed, ids, data) {
    const seen = new Set(ids), result = [];
    if (!Number.isSafeInteger(data.total) || data.total < 0 || !Array.isArray(data.items) ||
        data.items.length !== Math.min(data.total,count+ids.length-1))
      throw Error("候选数量不完整。");
    for (const row of data.items) {
      if (!paperId(row.paper_id)) throw Error("候选论文编号无效。");
      if (seen.has(row.paper_id)) continue;
      seen.add(row.paper_id);
      const shared = evidence(seed,row);
      if (["terms","categories"].some(k=>JSON.stringify(shared[k])!==JSON.stringify(row.shared?.[k])))
        throw Error("候选的推荐依据与标题或分类不一致。");
      result.push({...row,shared});
      if (result.length === count) break;
    }
    return result;
  }

  function reason({terms,categories}) {
    return `<p class="trail-why">共同标题词元 <b>${esc(terms.join("、"))}</b> · 共同分类 ${esc(categories.join("、") || "无")}</p>`;
  }
  function links(id) {
    return `<button class="btn small" data-read="${esc(id)}">摘要与引用</button>
      <a class="btn small" href="https://arxiv.org/abs/${id}" target="_blank" rel="noopener noreferrer">arXiv 原文 ↗</a>`;
  }
  function bind(root) {
    root.querySelectorAll("[data-read]").forEach(b=>b.onclick=()=>PS.ui.openDetail(b.dataset.read,b));
    const anchors = [...root.querySelectorAll("[data-next-paper], [data-start-trail]")];
    anchors.forEach(a=>a.addEventListener("click",()=>{
      history.replaceState({...history.state,readingReturn:{hash:a.hash,y:window.scrollY}}, "");
    }));
    const back = history.state?.readingReturn;
    const link = back && anchors.find(a=>a.hash===back.hash);
    if (link) {
      link.focus({preventScroll:true});
      window.scrollTo(0,back.y);
    }
  }
  function storage(p) {
    const local = PS.localLibrary;
    if (PS.campus) return "路线不会写入学院账号。";
    if (!PS.STATIC) return "课程身份仅作演示，路线不会写入账号。";
    if (!local?.supported()) return "此快照不支持本机文献库。";
    if (!local.active()) return '<a href="#/library">自愿开启本机文献库</a>后可返回保存，记录在当前浏览器以明文存储。';
    const saved = (PS.state.userState.trails || []).some(t=>t.snap===p.snap && t.trail===p.trail);
    return `<button class="btn small" id="trail-save" ${saved?"disabled":""}>${saved?"已保存":"保存路线到本机"}</button>
      <a href="#/library">我的文献</a> · 当前浏览器明文保存`;
  }

  async function render(main,token,p) {
    const back = '<a class="btn small" href="#/discovery">论文探索</a>';
    const fail = msg=>{ main.innerHTML = `${back}<p role="alert" class="note warn">${esc(msg)}</p>`; };
    if (!valid(p)) return fail("阅读路线无效。请检查是否有重复编号、缺项或超过 "+limit+" 篇。");
    if (p.snap !== PS.meta.dataset.sha256) return fail("阅读路线与当前快照不一致，请重新选择起点。");
    const ids = p.trail.split(","), last = ids.length-1;
    let papers, steps;
    try {
      papers = await Promise.all(ids.map(async id=>{
        const row = await PS.api("/api/papers/"+encodeURIComponent(id));
        if (row.paper_id !== id) throw Error("论文编号不一致。");
        return row;
      }));
      if (PS.router.stale(token)) return;
      steps = papers.map((row,i)=>`<li data-step="${row.paper_id}" ${i===last?'aria-current="step"':""}>
        <div class="trail-meta">${i===0?"起点 · ":""}${row.paper_id} · ${esc(PS.shortDate(row.published_at))} · ${esc((row.categories||[]).join(" / "))}</div>
        <h3>${esc(row.title)}</h3>
        ${i ? reason(evidence(papers[i-1],row)) : ""}
        <div class="actions">${links(row.paper_id)}
          ${i<last?`<a class="btn small" href="${href(ids.slice(0,i+1))}">从这里另选</a>`:""}</div></li>`).join("");
    } catch (err) {
      if (!PS.router.stale(token)) fail("无法恢复阅读路线。"+err.message);
      return;
    }
    main.innerHTML = `<div class="reading">
      <section class="card">
        <div class="card-title-row"><h1 tabindex="-1">阅读路线 · ${ids.length} 篇</h1>
          <div class="actions">${last?`<a class="btn small" href="${href(ids.slice(0,last))}">返回上一步</a>`:""}${back}</div></div>
        <p class="card-sub">从最后一篇继续。每一步的共同词元和分类均与上一篇比较。</p>
        <ol>${steps}</ol>
        <div class="trail-storage">${storage(p)}<span role="status"></span></div>
        <p class="card-sub">地址含论文编号和快照摘要，浏览器历史可能保留阅读顺序。</p>
      </section>
      <section class="card"><h2>选择下一篇</h2>
        <p class="card-sub">至少两个共同标题词元，或至少一个共同词元和一个共同分类。按共同词元数、共同分类数、发布时间降序，排除路线内论文后取前五。标题相近不代表引用关系。</p>
        <div id="trail-options" aria-live="polite">正在核对候选论文…</div>
      </section></div>`;
    main.querySelector("h1").focus({preventScroll:true});
    bind(main.querySelector("ol"));
    const save = main.querySelector("#trail-save");
    if (save) save.onclick = ()=>{
      try {
        PS.localLibrary.saveTrail(p);
        save.disabled=true;
        save.textContent="已保存";
        save.nextElementSibling.focus({preventScroll:true});
      } catch (err) { main.querySelector(".trail-storage [role=status]").textContent=err.message; }
    };
    const box = main.querySelector("#trail-options");
    const restart = `<a href="${href([ids[last]])}">以当前论文重新开始</a>`;
    if (ids.length === limit) {
      box.innerHTML = `已达到每条路线 ${limit} 篇的上限。${restart}`;
    } else {
      try {
        const data = await PS.api("/api/papers?related_to="+encodeURIComponent(ids[last])+"&page_size="+(count+last));
        if (PS.router.stale(token)) return;
        const rows = choices(papers[last],ids,data);
        box.innerHTML = rows.map(row=>`<article data-option="${row.paper_id}">
          <div class="trail-meta">${row.paper_id} · ${esc(PS.shortDate(row.published_at))}</div>
          <h3>${esc(row.title)}</h3>${reason(row.shared)}
          <div class="actions"><a class="btn primary small" data-next-paper="${row.paper_id}" href="${href([...ids,row.paper_id])}">接着读 →</a>
          ${links(row.paper_id)}</div></article>`).join("") ||
          `<p>没有符合条件且尚未加入路线的论文。${last?restart:'<a href="#/discovery">换一篇起点</a>'}</p>`;
      } catch (err) {
        if (PS.router.stale(token)) return;
        box.innerHTML = `<p role="alert">无法核对候选论文。${esc(err.message)}</p><button class="btn small">重试</button>`;
        box.querySelector("button").onclick = ()=>PS.router.refresh();
      }
    }
    bind(box);
  }
  PS.reading = {valid, start, render, bind, evidence, choices};
})();
