/* 近邻目录只含编号、簇内顺序和代表论文。标题、余弦前十与摘要分开读取。 */
(function () {
  "use strict";
  const PS = window.PS, {esc} = PS;
  const prefix = "/api/analysis/neighbors/";
  const sizes = {near:2048, titles:256};
  function requireValid(ok) {
    if (!ok) throw Error("近邻目录或分片与当前论文顺序、簇计数或算法不一致。");
  }

  function prepare(doc, dataset) {
    const {binding:b, ids, clusters, unassigned, files} = doc;
    requireValid(b.algorithm === "lsa-int8-cosine-v1" && b.dimension === 128 && b.k === 10 &&
      b.seed === 42 && b.dataset === dataset.sha256 && /^[a-f0-9]{64}$/.test(b.semantic) &&
      ids.length === dataset.record_count && clusters.length > 0 && clusters.length <= 16);
    const byId = new Map(ids.map((id,i)=>[id,i]));
    requireValid(byId.size === ids.length && ids.every(id=>typeof id === "string" && id));
    const labels = new Int16Array(ids.length).fill(-1);
    let count = 0;
    clusters.forEach(({count:n, members, terms, representative:r},c)=>{
      requireValid(n > 0 && n === members.length && Array.isArray(terms) && r.cluster === c &&
        r.id === ids[members[0]] && typeof r.title === "string" && Number.isFinite(r.centrality));
      for (const i of members) {
        requireValid(Number.isInteger(i) && labels[i] === -1);
        labels[i] = c;
        count++;
      }
    });
    requireValid(count + unassigned === ids.length);
    for (const [kind,size] of Object.entries(sizes)) {
      requireValid(b.sizes[kind] === size);
      for (let i=0; i<ids.length; i+=size)
        requireValid(/^[a-f0-9]{64}$/.test(files[kind+"-"+i/size+".json"]));
    }
    return {d:b.dimension, clusters, ids, byId, labels, count, b, cache:new Map()};
  }

  function validatePart(index, kind, start, part) {
    const {ids, labels, count, b} = index;
    requireValid(part.start === start && part.rows.length === Math.min(sizes[kind], ids.length-start));
    part.rows.forEach(([id, value, center],j)=>{
      const i = start+j;
      requireValid(ids[i] === id);
      if (kind === "titles") {
        requireValid(typeof value === "string" && Number.isFinite(center));
        return;
      }
      requireValid(Array.isArray(value) && value.length === (labels[i]<0 ? 0 : Math.min(b.k,count-1)));
      const used = new Set([i]);
      let previous = Infinity, last;
      for (const [row, score] of value) {
        requireValid(Number.isInteger(row) && labels[row]>=0 && !used.has(row) &&
          Number.isFinite(score) && score>=-1 && score<=1 &&
          (score<previous || (score===previous && ids[row]>last)));
        used.add(row);
        previous = score;
        last = ids[row];
      }
    });
    return part.rows;
  }

  async function read(index, kind, i) {
    const size = sizes[kind], number = Math.floor(i/size);
    const name = kind+"-"+number+".json", cache = index.cache;
    if (!cache.has(name)) {
      const pending = PS.api(prefix+name+"?index="+index.b.semantic)
        .then(part=>validatePart(index,kind,number*size,part))
        .catch(error=>{ cache.delete(name); throw error; });
      cache.set(name,pending);
      if (cache.size>32) cache.delete(cache.keys().next().value);
    }
    return (await cache.get(name))[i%size];
  }

  async function title(index, i) {
    const [id, text, centrality] = await read(index,"titles",i);
    return {id, title:text, centrality, cluster:index.labels[i]};
  }

  let pending, key;
  async function browse(p, offset, size) {
    const {dataset} = await PS.loadMeta();
    const context = [dataset.sha256, PS.identity.epoch, PS.identity.role, PS.identity.user].join("/");
    if (context !== key || !pending) {
      key = context;
      pending = PS.api(prefix+"catalog.json").then(doc=>prepare(doc,dataset))
        .catch(err=>{ if (key===context) pending=null; throw err; });
    }
    const index = await pending;
    const {clusters, byId, labels} = index;
    const cluster = p.cluster ? Number(p.cluster)-1 : null;
    if (cluster!==null && !clusters[cluster]) throw Error("找不到指定主题簇。");
    let seed, rows, current;
    if (p.paper_id) {
      const i = byId.get(p.paper_id);
      if (i===undefined || labels[i]<0) throw Error("找不到这篇论文或该论文缺少有效向量。");
      const [[,top], paper] = await Promise.all([read(index,"near",i), title(index,i)]);
      seed = paper;
      rows = top.filter(([j])=>cluster===null || labels[j]===cluster);
      current = await Promise.all(rows.slice(offset,offset+size).map(async ([j,score])=>
        ({paper:await title(index,j), score})));
    } else if (cluster!==null) {
      rows = clusters[cluster].members;
      current = await Promise.all(rows.slice(offset,offset+size).map(async i=>{
        const paper = await title(index,i);
        return {paper, score:paper.centrality};
      }));
    } else {
      rows = [...clusters].sort((a,b)=>b.count-a.count);
      current = rows.slice(offset,offset+size).map(({representative:paper})=>({paper,score:paper.centrality}));
    }
    return {index, seed, current, total:rows.length};
  }

  // 只在当前页面会话持有公开编号，身份或快照变化即清空。
  const limit = 4;
  let scope, picked=[];
  function actions(id) {
    return `<a class="btn small" data-near="${esc(id)}" href="${esc(PS.router.buildHash("semantic",{paper_id:id}))}">找相似论文</a>
      <button type="button" class="btn small" data-pick="${esc(id)}">加入对比</button>`;
  }
  function bind(root) {
    const next = [PS.meta?.dataset?.sha256,PS.identity.epoch,PS.identity.role,PS.identity.user].join("/");
    if (next!==scope) { scope=next; picked=[]; }
    const bar = document.createElement("aside");
    // 键盘逐项浏览时为底部选择栏留出空间。
    root.querySelectorAll("button, a").forEach(el=>el.addEventListener("focus",()=>{
      if (!bar.hidden && el.getBoundingClientRect().bottom > bar.getBoundingClientRect().top)
        el.scrollIntoView({block:"center"});
    }));
    bar.className = "compare-bar";
    bar.setAttribute("aria-label","已选论文");
    root.append(bar);
    function sync() {
      root.querySelectorAll("[data-pick]").forEach(btn=>{
        const on = picked.includes(btn.dataset.pick);
        btn.setAttribute("aria-pressed",String(on));
        btn.textContent = on ? "移出对比" : "加入对比";
        btn.setAttribute("aria-label",btn.textContent+" "+btn.dataset.pick);
      });
      bar.hidden = !picked.length;
      bar.innerHTML = `<span role="status">已选 ${picked.length} / ${limit}</span>
        ${picked.map(id=>`<button class="btn small" data-remove="${esc(id)}" aria-label="移除 ${esc(id)}">${esc(id)} ×</button>`).join("")}
        <button class="btn primary small" data-compare ${picked.length>=2?"":"disabled"}>对比摘要</button>`;
      bar.querySelectorAll("[data-remove]").forEach(btn=>btn.onclick=()=>{
        const id=btn.dataset.remove;
        picked=picked.filter(v=>v!==id);
        sync();
        const target=[...root.querySelectorAll("[data-pick]")].find(el=>el.dataset.pick===id);
        (bar.querySelector("[data-remove]") || target || root.querySelector("[data-pick]"))?.focus();
      });
      bar.querySelector("[data-compare]").onclick=()=>compare(root, [...picked], id=>{
        picked=picked.filter(v=>v!==id);
        sync();
        return bar.querySelector("[data-compare]:enabled") || bar.querySelector("[data-remove]");
      });
    }
    root.querySelectorAll("[data-pick]").forEach(btn=>btn.onclick=event=>{
      const id = btn.dataset.pick;
      if (picked.includes(id)) picked=picked.filter(v=>v!==id);
      else if (picked.length<limit) picked.push(id);
      else return PS.toast("最多对比四篇，请先移除一篇。");
      sync();
      if (event.detail===0 && picked.length>=2) bar.querySelector("[data-compare]").focus({preventScroll:true});
    });
    root.querySelectorAll("[data-near], .ai-cluster, .ai-topic").forEach(a=>a.addEventListener("click",()=>{
      history.replaceState({...history.state, returnPaper:{href:a.hash,y:window.scrollY}}, "");
    }));
    sync();
    const back = history.state?.returnPaper;
    const link = back && [...root.querySelectorAll("[data-near], .ai-cluster, .ai-topic")].find(a=>a.hash===back.href);
    if (link) {
      link.closest("details")?.setAttribute("open","");
      link.focus({preventScroll:true});
      window.scrollTo(0,back.y);
    }
  }

  function compare(root, ids, remove) {
    const {roleLabels, explanation, load, extract, quote, locate} = PS.semantic;
    const dialog = document.createElement("dialog");
    dialog.className = "pair-dialog";
    dialog.setAttribute("aria-labelledby","pair-heading");
    dialog.innerHTML = `<div class="compare-head">
      <div><h2 id="pair-heading">对比工作台</h2><span class="compare-position" role="status"></span>
        <button class="btn small" autofocus>关闭对比</button></div>
      <div class="compare-tools" hidden>
        <select aria-label="筛选原句角色"><option value="">全部角色</option>
          ${roleLabels.map(label=>`<option>${label}</option>`).join("")}</select>
        <button class="btn small" data-original>摘要原文</button>
        <button class="btn small primary" data-export>导出 BibTeX</button>
      </div>
      <nav aria-label="切换论文"></nav>
      <div role="alert"></div></div>
      <div class="compare-note" role="status"></div><div class="pair-text"></div>`;
    const find = selector=>dialog.querySelector(selector);
    const close=find("button"), box=find(".pair-text"), note=find(".compare-note");
    const tools=find(".compare-tools"), filter=find("select"), original=find("[data-original]");
    const download=find("[data-export]"), alert=find('[role="alert"]'), nav=find("nav");
    let restore = root.querySelector("[data-compare]");
    const position=find(".compare-position");
    let papers, index, active=0, origin;
    close.onclick=()=>dialog.close();
    dialog.onclose=()=>{
      dialog.remove();
      if (restore?.isConnected) restore.focus({preventScroll:true});
    };
    root.append(dialog);
    dialog.showModal();

    function select(i) {
      active=i;
      [...box.children].forEach((el,n)=>el.classList.toggle("current",n===i));
      [...nav.children].forEach((el,n)=>el.setAttribute("aria-pressed",String(n===i)));
    }
    function clearPosition() {
      position.textContent="";
      box.querySelectorAll("mark").forEach(mark=>mark.replaceWith(mark.textContent));
    }
    function mode(full) {
      clearPosition();
      box.classList.toggle("show-source",full);
      filter.disabled=full;
      original.textContent=full ? "返回对比" : "摘要原文";
      box.querySelectorAll("[data-role]").forEach(row=>{
        row.hidden=!!filter.value && row.dataset.role!==filter.value;
      });
      dialog.scrollTop=0;
    }
    original.onclick=()=>{
      const full=!filter.disabled;
      mode(full);
      if (!full && origin) {
        origin.focus({preventScroll:true});
        origin.scrollIntoView({block:"center"});
        origin=null;
      }
    };
    filter.onchange=()=>mode(false);
    download.onclick=async()=>{
      alert.textContent="";
      const buttons=box.querySelectorAll("[data-drop]");
      buttons.forEach(button=>button.disabled=true);
      try {
        await PS.ui.downloadBib(papers.map(p=>p.paper_id),download,message=>alert.textContent=message);
      } finally {
        buttons.forEach(button=>button.disabled=false);
      }
    };

    function render() {
      tools.hidden=false;
      original.hidden=!index;
      filter.hidden=!index;
      origin=null;
      alert.textContent="";
      download.setAttribute("aria-label","导出全部 "+papers.length+" 篇 BibTeX 引用");
      box.replaceChildren();
      nav.replaceChildren();
      box.style.setProperty("--papers",papers.length);
      papers.forEach((p,i)=>{
        const id=p.paper_id, letter="ABCD"[i];
        const tab=document.createElement("button");
        tab.className="btn small";
        tab.textContent=letter;
        tab.setAttribute("aria-label",letter+" "+id);
        tab.onclick=()=>{
          select(i);
          origin=null;
          clearPosition();
          dialog.scrollTop=0;
        };
        nav.append(tab);
        const column=document.createElement("section");
        column.dataset.paperId=id;
        const rows=index ? extract(index,id,p.abstract) : [];
        const byRole=new Map(rows.map(r=>[r.label,r.sentence]));
        const labels=byRole.has("主题代表句") ? [...roleLabels,"主题代表句"] : roleLabels;
        const detail=PS.router.buildHash("discovery",{detail:id});
        column.innerHTML=`<div class="compare-paper">
          <div><a href="${esc(detail)}" target="_blank" rel="noopener noreferrer">${letter} · ${esc(id)}</a>
            <button class="btn small" data-drop aria-label="移除 ${esc(id)}">移除</button></div>
          <h3>${esc(p.title)}</h3><span class="muted">${esc((p.categories||[]).join(" / "))}</span></div>
          ${rows.length ? labels.map(label=>`<div class="quote-row" data-role="${label}">${quote(label,byRole.get(label))}</div>`).join("") :
            '<div class="quote-row">缺少摘要或有效向量，无法抽取。</div>'}
          <div class="compare-source"><h4>作者摘要原文</h4><p></p></div>`;
        box.append(column);
        const source=column.querySelector(".compare-source p");
        source.textContent=p.abstract || "无摘要";
        column.querySelectorAll("[data-sentence]").forEach(button=>{
          button.onclick=()=>{
            origin=button;
            select(i);
            mode(true);
            position.textContent=letter+" · "+id+" · 第 "+button.dataset.sentence+" 句";
            locate(source,p.abstract,byRole.get(button.closest("[data-role]").dataset.role));
          };
        });
        column.querySelector("[data-drop]").onclick=()=>{
          restore=remove(id);
          papers.splice(i,1);
          if (papers.length<2) return dialog.close();
          active=Math.min(i,papers.length-1);
          render();
          close.focus();
        };
      });
      select(active);
      mode(!index);
    }

    async function read() {
      note.textContent="正在读取作者摘要与语义索引…";
      try {
        if (!papers) {
          const data=await Promise.all(ids.map(id=>PS.api("/api/papers/"+encodeURIComponent(id))));
          if (data.some((p,i)=>p.paper_id!==ids[i])) throw Error("论文编号与选择不一致。");
          papers=data;
        }
        if (!dialog.open || !dialog.isConnected) return;
        index=await load();
        if (!dialog.open || !dialog.isConnected) return;
        note.textContent=explanation+" 选择仅在本页保留，刷新清空。";
      } catch (error) {
        if (!dialog.open || !dialog.isConnected) return;
        note.textContent=(papers ? "无法抽取，可继续阅读作者摘要。" : "读取论文失败。")+error.message+" ";
        const retry=document.createElement("button");
        retry.className="btn small";
        retry.textContent="重试";
        retry.onclick=read;
        note.append(retry);
      }
      if (papers && dialog.open && dialog.isConnected) render();
    }
    read();
  }

  // 直接对比两篇差异论文，不改变其他页面的手动选择。
  function comparePair(root, ids) {
    if (ids.length !== 2 || ids[0] === ids[1]) throw Error("请选择两篇不同的论文。");
    compare(root, ids, () => root.querySelector("[data-compare]"));
  }
  PS.neighbors = {browse, prepare, validatePart, actions, bind, comparePair};
})();
