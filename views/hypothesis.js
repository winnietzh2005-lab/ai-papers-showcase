/* 假设实验室 · 同月样本，分词与字段对照。 */
(function(){
  "use strict";
  const PS=window.PS, KW=PS.keywordChange;
  const {esc,fmtNum:num}=PS;
  const names=["保留连字符","英文词边界"];
  const defaults=["multimodal","reasoning"];
  const pct=x=>x===null?"无法计算":(100*x).toFixed(2)+"%";

  function validate(doc,meta){
    const coverage=meta?.coverage, month=coverage?.months?.[doc?.month];
    if(!doc?.sha256 || doc.sha256!==meta?.dataset?.sha256 || coverage?.verified!==true ||
       coverage.dataset_sha256!==doc.sha256 || !month || doc.tokenizer!==KW.TOKENIZER_VERSION ||
       !Array.isArray(doc.rows) || !doc.rows.length || doc.rows.length!==month.count ||
       !Array.isArray(doc.terms) || doc.terms.length<2 || new Set(doc.terms).size!==doc.terms.length ||
       doc.terms.some(t=>!t || KW.normalizeTerm(t)!==t))
      throw Error("标题样本与快照、覆盖记录或分词版本不一致，已停止计算。");
    if(doc.month!=="2026-10") throw Error("当前实验只支持已核对的 2026 年 10 月样本。");
    const seen=new Set();
    for(const row of doc.rows){
      if(!Array.isArray(row) || row.length!==2 || row.some(x=>typeof x!=="string"||!x.trim()) || seen.has(row[0]))
        throw Error("论文编号重复或标题缺失，已停止计算。");
      seen.add(row[0]);
    }
    return readIndex(doc);
  }

  const categories=["cs.AI","cs.LG","cs.CV","cs.CL"];
  const fields=["仅标题","标题＋摘要"];
  const smallBase=10; // 沿用关键词榜的默认展示门槛，不用于推断显著性。
  const scopeName=s=>s==="all"?"全部分类":s;
  const labels=m=>m==="field"?fields:names;

  // 同一张表中的位图/行号必须绑定同一个月、同一分词规则和逐行编号。
  function readIndex(doc){
    const x=doc.index, n=doc.rows.length;
    if(x===undefined) return null; // P1 旧包仍可运行标题实验
    const validCount=v=>Number.isInteger(v)&&v>=0&&v<=n;
    if(x?.version!==1 || x.sha256!==doc.sha256 || x.month!==doc.month || x.tokenizer!==doc.tokenizer ||
       !Array.isArray(x.ids) || x.ids.length!==n || x.ids.some((id,i)=>id!==doc.rows[i][0]) ||
       !validCount(x.missing_abstracts) || !validCount(x.missing_categories))
      throw Error("实验索引与当前样本或编号顺序不一致，请重新构建同版快照。");
    const decode=(source,keys)=>{
      if(!source || Object.keys(source).length!==keys.length || keys.some(t=>!Object.hasOwn(source,t)))
        throw Error("实验索引缺少分类或候选词，请加载完整快照。");
      return new Map(keys.map(t=>[t,KW.hitTester(source[t],n)]));
    };
    return {abstracts:decode(x.abstracts,doc.terms),scopes:decode(x.scopes,categories),
      field:!x.missing_abstracts, stratify:!x.missing_categories};
  }

  // 两种模式的基准均为保留连字符的标题。分类谓词同时作用于对照两侧。
  // 首次按词扫描标题，缓存两套标题命中与标题、摘要的并集。之后只扫描所选倒排表。
  function engine(doc,extra=readIndex(doc)){
    const {rows,terms}=doc, index=new Map();
    const calculate=(pair,mode="token",scope="all")=>{
      if(pair.length!==2 || pair[0]===pair[1] || pair.some(t=>!terms.includes(t)||KW.normalizeTerm(t)!==t))
        throw Error("请选择两个不同的候选词。");
      if(mode!=="token" && (mode!=="field" || !extra?.field)) throw Error("缺少可核对的摘要索引。");
      if(scope!=="all" && (!extra?.stratify || !extra.scopes.has(scope))) throw Error("缺少可核对的分类。");
      const missing=pair.filter(t=>!index.has(t)).map(t=>[t,new RegExp("\\b"+t+"\\b","i"),[[],[],[]]]);
      if(missing.length){
        rows.forEach(([,title],i)=>{
          const tokens=new Set(KW.tokenizeText(title));
          for(const [t,re,hits] of missing){
            if(tokens.has(t)) hits[0].push(i);
            if(re.test(title)) hits[1].push(i);
            if(extra?.field && (tokens.has(t)||extra.abstracts.get(t)(i))) hits[2].push(i);
          }
        });
        for(const [t,,hits] of missing) index.set(t,hits);
      }
      const [a,b]=pair.map(t=>index.get(t));
      const within=scope==="all"?null:extra.scopes.get(scope);
      const rules=[0,mode==="field"?2:1].map(k=>{
        const base=within?a[k].filter(within):a[k];
        const second=new Set(b[k]), both=base.filter(i=>second.has(i));
        return {base,both,share:base.length?both.length/base.length:null};
      });
      const changes={}, overlap={}, ids=new Set();
      for(const key of ["base","both"]){
        const [x,y]=rules.map(r=>new Set(r[key]));
        const added=[...y].filter(i=>!x.has(i)), removed=[...x].filter(i=>!y.has(i));
        changes[key]={added,removed};
        overlap[key]=[...x].filter(i=>y.has(i));
        for(const i of [...added,...removed]) ids.add(i);
      }
      return {rules,changes,overlap,ids:[...ids]};
    };
    calculate.extra=extra;
    return calculate;
  }

  function guidance(rules){
    const counts=rules.map(r=>r.base.length);
    if(counts.includes(0)) return "分母为零，无法比较条件占比。请更换分母词或选择全部分类。";
    const hints=[];
    if(Math.min(...counts)<smallBase) hints.push(`小样本提醒：至少一组分母不足${smallBase}篇，个别论文就可能明显影响占比。可切回全部分类。`);
    if(rules.some(r=>!r.both.length)) hints.push("有分母但交集为空，样本内占比为 0%。可更换第二个词。");
    return hints.join(" ");
  }

  function checkAbstract(record,row,pair,extra,i){
    if(record?.paper_id!==row[0] || record.title!==row[1]) throw Error("论文编号或标题与实验样本不一致，请重新加载。");
    if(typeof record.abstract!=="string" || !record.abstract.trim()) throw Error("当前论文没有可核对的摘要，请查看原文。");
    const tokens=new Set(KW.tokenizeText(record.abstract));
    if(extra && pair.some(t=>tokens.has(t)!==extra.abstracts.get(t)(i)))
      throw Error("摘要命中与索引不一致，请重新核对快照，暂不展示高亮。");
  }
  function evidence(record,row,pair,extra,i){
    checkAbstract(record,row,pair,extra,i);
    return marked(record.abstract,pair,0);
  }
  PS.hypothesis={validate,engine,guidance,evidence,checkAbstract,marked,labels,scopeName,pct,smallBase};

  // 只高亮当前规则命中的词。先分段再转义，避免把 ai 标在 training 内。
  function marked(title,pair,k){
    const pattern=k===0?/[a-z][a-z0-9-]*/ig:new RegExp("\\b(?:"+[...pair].sort((a,b)=>b.length-a.length).join("|")+")\\b","ig");
    let html="", pos=0;
    for(const hit of title.matchAll(pattern)){
      if(!pair.includes(hit[0].toLowerCase())) continue;
      html+=esc(title.slice(pos,hit.index))+"<mark>"+esc(hit[0])+"</mark>";
      pos=hit.index+hit[0].length;
    }
    return html+esc(title.slice(pos));
  }

  PS.views.hypothesis = async function(main,token){
    const title=PS.ui.pageHeader({eyebrow:"Hypothesis Lab",title:"假设实验室",
      subtitle:"同一批论文，改变分词规则或检索范围，哪些论文会被计入？",
      actions:'<a class="btn" href="#/discovery">论文探索</a>'});
    main.innerHTML=title+'<p class="spin" role="status">正在核对单月标题与覆盖记录…</p>';
    let doc, extra;
    try {
      doc=await PS.api("/api/analysis/hypothesis");
      if(PS.router.stale(token)) return;
      extra=validate(doc,PS.meta);
    } catch(err){
      if(PS.router.stale(token)) return;
      main.innerHTML=title+PS.router.errorView(err)+'<p>无法核对样本，已暂停计算。请检查本机服务或网络，使用同版完整站点重试。离线演示需先启动本地服务。</p><div class="page-actions"><button class="btn" id="hl-retry">重新加载</button><a class="btn" href="#/analytics">返回科研分析</a></div>';
      main.querySelector("#hl-retry").onclick=()=>PS.router.refresh();
      return;
    }
    const {rows,terms,month}=doc, calculate=engine(doc,extra);
    const initial=defaults.every(t=>terms.includes(t))?defaults:terms.slice(0,2);
    let pair=initial, data, previous="", tab="both", active=1, page=0;
    const size=10;
    const options=terms.map(t=>`<option value="${esc(t)}">${esc(t)}</option>`).join("");
    let mode="token", scope="all", subset="changes", direction="explore", stats;
    let english=document.documentElement.lang.startsWith("en");
    const scopes=["all",...categories];
    const totals=new Map([["all",rows.length]]);
    if(extra?.stratify) for(const cat of categories){
      const match=extra.scopes.get(cat);
      totals.set(cat,rows.reduce((n,_,i)=>n+Number(match(i)),0));
    }
    const unavailable=!extra?"当前为旧版标题样本。请使用带分类与摘要索引的新快照。":
      [extra.field?"":`${doc.index.missing_abstracts} 篇缺少摘要，字段对照暂停。`,
       extra.stratify?"":`${doc.index.missing_categories} 篇缺少分类，分类筛选暂停。`].join("");
    const coverage=PS.meta.coverage;
    const restored=PS.router.currentRoute().params;
    const problem=PS.labDemo.checkLink(restored,doc,extra);
    if(problem){
      main.innerHTML=title+`<section class="card hl"><p role="alert">${esc(problem)}</p>
        <a class="btn primary" href="#/hypothesis">打开当前快照示例</a></section>`;
      return;
    }
    const noWindow=Array.isArray(coverage.eligible_pairs)&&!coverage.eligible_pairs.length;
    main.innerHTML=title+`<div class="hl">
      <section class="card">
        <div class="card-title-row"><div><h2>双词对照</h2>
          <p class="card-sub">arXiv · ${esc(month)}（UTC） · ${num(rows.length)} 篇 · 按 paper_id 去重</p></div>
          <div class="hl-tools">
            <button class="btn primary" id="hl-play">课堂演示</button>
            <button class="btn" id="hl-copy">复制条件链接</button>
            <button class="btn" id="hl-save">导出实验 JSON</button>
          </div></div>
        <div id="hl-feedback" role="status"></div>
        <p id="hl-pending" class="hl-warning" hidden>词对或方向尚未应用。演示、链接和导出仍使用下方已计算的结果。</p>
        <div class="hl-switch" role="group" aria-label="实验类型">
          <button class="btn" data-mode="token">分词对照</button>
          <button class="btn" data-mode="field" ${extra?.field?"":"disabled"}>字段对照</button>
          <span id="hl-method"></span>
        </div>
        ${unavailable?`<p class="note">${esc(unavailable)}</p>`:""}
        <form id="hl-form">
          <label class="control">分母词<select name="first">${options}</select></label>
          <label class="control">同时命中的词<select name="second">${options}</select></label>
          <label class="control"><span id="hl-direction-label"></span><select name="direction"></select></label>
          <button class="btn primary">应用条件</button>
          <button class="btn" type="button" id="hl-reset">恢复示例</button>
        </form>
        <p role="alert" hidden></p>
        <div class="hl-scopes" role="group" aria-label="按论文分类筛选">
          ${scopes.map(s=>`<button class="btn small" data-scope="${s}" ${totals.has(s)?"":"disabled"}>${scopeName(s)} <span>${totals.has(s)?num(totals.get(s)):"—"}</span></button>`).join("")}
        </div>
        <div id="hl-result" aria-live="polite"></div>
        <section class="hl-conclusion" aria-labelledby="hl-verdict">
          <div class="card-title-row"><strong id="hl-verdict" role="status"></strong>
            <button type="button" id="hl-language" class="btn small"></button></div>
          <div id="hl-analysis"></div>
        </section>
        <p class="hl-limit">${coverage.months[month].partial?"本月采集覆盖不完整。":""}${noWindow?"全样本无合格相邻月，跨月比较已停用。":"仅做同月对照。"}分类可重叠，篇数不可相加。</p>
        <details><summary>数据口径与覆盖限制</summary>
          <p>固定 published_at 所属的 UTC 月份。每篇在每个集合至多计一次。分类按 categories 中的任一标签匹配，可选 ${num(terms.length)} 个索引词。</p>
          <p>两套分词规则都忽略大小写。${esc(doc.tokenizer)} 保留连字符，英文词边界允许命中复合词的一部分。数字和下划线也可能影响匹配。</p>
          <p>字段对照固定保留连字符，标题与摘要分别分词，命中取并集。两个词可以分布在不同字段。当前摘要索引不支持英文词边界。分母不足 ${smallBase} 篇时提醒复核，门槛只用于展示。</p>
          <p>${esc(coverage.months[month].text)}。预设方向由使用者声明，事后选词应标为探索性。多次比较可能出现偶然差异，不能推断领域趋势或因果关系。</p>
          <p>快照 SHA-256 · ${esc(doc.sha256)}</p>
        </details>
      </section>
      <section class="card" id="hl-evidence">
        <div class="card-title-row"><h2>核对论文</h2><div id="hl-direct"></div></div>
        <div class="hl-tabs" aria-label="论文集合"></div>
        <div class="hl-subsets" role="group" aria-label="按集合关系筛选"></div>
        <p class="hl-summary" role="status"></p>
        <div id="hl-list"></div>
      </section>
    </div>`;
    const find=s=>main.querySelector(s);
    const form=find("#hl-form"), alert=find(".hl [role=alert]");
    const list=find("#hl-list"), direct=find("#hl-direct");
    const feedback=find("#hl-feedback");
    let current, closeDemo;
    function language(){
      const select=form.elements.direction, selected=select.value||direction;
      select.innerHTML=Object.entries(PS.labStats.directions).map(([key,pair])=>
        `<option value="${key}">${pair[Number(english)]}</option>`).join("");
      select.value=selected;
      find("#hl-direction-label").textContent=english?"Expected direction (self-reported)":"预设方向（自报）";
      find("#hl-language").textContent=english?"中文结论":"English summary";
      find(".hl-conclusion").lang=select.parentElement.lang=english?"en":"zh-CN";
    }
    function conclusion(){
      const t=(zh,en)=>english?en:zh;
      const s=PS.labStats.describe(stats,english);
      find("#hl-verdict").textContent=s.title;
      find("#hl-analysis").innerHTML=`<p>${esc(s.reason)} ${esc(s.method)}</p>
        <p>${esc(s.omission)} ${esc(s.sensitivity)}</p>
        <details><summary>${t("查看稳健性与反例依据","Inspect sensitivity and counterexamples")}</summary>
          <p>${t("占比差为第二组减第一组，单位为百分点。正、负、零分别判断。逐篇剔除范围只衡量单篇影响，不代表置信区间。",
            "Differences are second minus first in percentage points. Positive, negative and zero are distinct. The omission range measures individual influence, not confidence.")}</p>
          ${s.checks.map(c=>`<div class="hl-check"><strong>${esc(c.name)}</strong><span>${esc(c.counts)}</span>
            <b>${esc(c.difference)}</b><span>${esc(c.status)}</span></div>`).join("")}
          <p>${t("反例只在涉及变化的论文中查找。去掉该篇后，差值沿原方向扩大。事后选词请用探索模式，多次比较可能出现偶然差异。",
            "A counterexample is a changed paper whose omission widens the gap in its original direction. Use exploratory mode for post hoc choices. Multiple comparisons can produce chance differences.")}</p>
          <button class="btn small" id="hl-counter">${t("核对反例","Inspect counterexamples")} · ${stats.omission.counter.length}</button>
        </details>`;
      find("#hl-counter").onclick=()=>{
        const button=find('[data-hl-tab="counter"]');
        button.click();
        button.focus();
      };
    }
    language();
    find("#hl-language").onclick=()=>{
      english=!english;
      current.english=english;
      const expanded=find("#hl-analysis details").open;
      language();
      conclusion();
      find("#hl-analysis details").open=expanded;
    };
    PS.router.onCleanup(()=>closeDemo?.());
    find("#hl-play").onclick=e=>{closeDemo=PS.labDemo.present(current,e.currentTarget);};
    find("#hl-copy").onclick=()=>PS.labDemo.copy(current,feedback);
    find("#hl-save").onclick=()=>PS.labDemo.save(current,feedback);
    const countText=r=>num(r.both.length)+" / "+num(r.base.length)+" · "+pct(r.share);
    function status(i){
      const changes=[];
      for(const [key,name] of [["base","分母"],["both","交集"]]){
        const c=data.changes[key];
        if(c.added.includes(i)) changes.push(name+"新增");
        if(c.removed.includes(i)) changes.push(name+"移除");
      }
      return changes.join(" · ") || "归属不变";
    }
    const relations={changes:"新增与移除",added:"新增",removed:"移除",common:"两组重叠"};
    async function locate(button){
      const box=button.closest("article").querySelector(".hl-source");
      box.hidden=!box.hidden;
      button.setAttribute("aria-expanded",String(!box.hidden));
      if(box.hidden || box.querySelector("mark")) return;
      const i=Number(button.dataset.locate);
      box.textContent="正在核对摘要原文…";
      try{
        const record=await PS.api("/api/papers/"+encodeURIComponent(rows[i][0]));
        if(!button.isConnected || PS.router.stale(token)) return;
        box.innerHTML=evidence(record,rows[i],pair,extra,i);
        if(!box.hidden) box.querySelector("mark")?.scrollIntoView({block:"center"});
      }catch(err){
        box.textContent=err.message+" 收起后可重新打开。";
      }
    }
    function sources(i){
      if(mode!=="field") return "";
      const words=new Set(KW.tokenizeText(rows[i][1]));
      return `<div class="hl-sources">${pair.map(t=>{
        const src=[words.has(t)?"标题":"",extra.abstracts.get(t)(i)?"摘要":""].filter(Boolean);
        return `<span><b>${esc(t)}</b> · ${src.join("、")||"未命中"}</span>`;
      }).join("")}</div>`;
    }
    function drawList(){
      const names=labels(mode);
      const c=data.changes[tab];
      const sets=c?{changes:[...c.added,...c.removed],...c,common:data.overlap[tab]}:null;
      const selected=sets?sets[subset]:tab==="all"?data.ids:tab==="counter"?stats.omission.counter:
        data.rules[active][tab==="den"?"base":"both"];
      feedback.replaceChildren();
      if(page*size>=selected.length && page>0){
        page=0;
        feedback.textContent="该集合没有指定页，已回到第一页。";
      }
      const params={v:"1",snap:doc.sha256,month,mode,scope,first:pair[0],second:pair[1],
        tab,subset:sets?subset:"changes",rule:String(active),page:String(page+1)};
      if(direction!=="explore") params.direction=direction;
      const hash=PS.router.buildHash("hypothesis",params);
      PS.router.setHash(hash,{replace:true});
      current={doc,extra,pair,data,coverage,params,hash,total:totals.get(scope),size,stats,english,
        visible:selected.slice(page*size,(page+1)*size),status,sources};
      const filters=find(".hl-subsets");
      filters.hidden=!sets;
      if(sets){
        if(!filters.children.length){
          filters.innerHTML=Object.keys(relations).map(k=>`<button class="btn small" data-subset="${k}"></button>`).join("");
          filters.querySelectorAll("button").forEach(b=>b.onclick=()=>{subset=b.dataset.subset;page=0;drawList();});
        }
        for(const b of filters.children){
          const key=b.dataset.subset;
          b.textContent=relations[key]+" "+num(sets[key].length);
          b.setAttribute("aria-pressed",key===subset);
        }
      }
      const compare=selected.length===2;
      direct.innerHTML=compare?'<button type="button" class="btn primary small" data-compare>对比两篇摘要</button>':"";
      if(compare) direct.firstChild.onclick=()=>PS.neighbors.comparePair(direct,selected.map(i=>rows[i][0]));
      main.querySelectorAll("[data-hl-tab]").forEach(b=>b.setAttribute("aria-pressed",b.dataset.hlTab===tab));
      main.querySelectorAll("[data-hl-set]").forEach(b=>b.setAttribute("aria-pressed",
        b.dataset.hlSet===tab && +b.dataset.rule===active));
      const filter=c?`${tab==="both"?"交集":"分母"} · ${relations[subset]}`:
        tab==="counter"?"反例 · 单独剔除后，差值沿原方向扩大":
        tab==="all"?"合并分母与交集的变化，按编号去重":names[active]+" · "+(tab==="den"?"分母":"交集");
      find(".hl-summary").textContent=`${filter}。共 ${num(selected.length)} 篇，${mode==="field"?"标题下划线标记命中词，摘要可展开核对。":"标题按「"+names[active]+"」高亮。"}`;
      if(!selected.length){
        list.innerHTML='<p class="hint">此集合没有论文。可切换集合、点击分母计数或更换词对。</p>';
        return;
      }
      const start=page*size;
      list.innerHTML=selected.slice(start,start+size).map(i=>{
        const [id,text]=rows[i];
        const membership=data.rules.map(r=>r.both.includes(i)?"计入交集":r.base.includes(i)?"仅计入分母":"未计入分母");
        return `<article><div class="hl-meta"><span>${esc(id)}</span><strong>${status(i)}</strong></div>
          <button class="hl-title" data-paper="${esc(id)}">${marked(text,pair,mode==="field"?0:active)}</button>
          <div class="hl-meta"><span>${names[0]} · ${membership[0]}</span><span>${names[1]} · ${membership[1]}</span></div>
          ${sources(i)}
          <div class="actions">
          ${mode==="field"&&pair.some(t=>extra.abstracts.get(t)(i))?`<button class="btn small" data-locate="${i}" aria-expanded="false">定位摘要原文</button>`:""}
          <button class="btn small" data-paper="${esc(id)}">查看摘要</button>${PS.neighbors.actions(id)}</div><div class="hl-source" role="status" hidden></div></article>`;
      }).join("")+(selected.length>size?`<div class="actions"><button class="btn small" id="hl-prev" ${page?"":"disabled"}>上一页</button>
        <span>${page+1} / ${Math.ceil(selected.length/size)}</span><button class="btn small" id="hl-next" ${start+size<selected.length?"":"disabled"}>下一页</button></div>`:"");
      list.querySelectorAll("[data-paper]").forEach(b=>b.onclick=()=>PS.ui.openDetail(b.dataset.paper,b));
      for(const [id,step] of [["#hl-prev",-1],["#hl-next",1]]){
        const btn=find(id);
        if(btn) btn.onclick=()=>{page+=step;drawList();list.querySelector(".hl-title").focus();};
      }
      list.querySelectorAll("[data-locate]").forEach(b=>b.onclick=()=>locate(b));
      PS.neighbors.bind(list);
    }
    function draw(){
      const names=labels(mode);
      find("#hl-method").textContent=mode==="field"?"固定保留连字符，比较检索范围":"只查标题，比较分词规则";
      main.querySelectorAll(".hl [data-mode]").forEach(b=>b.setAttribute("aria-pressed",b.dataset.mode===mode));
      main.querySelectorAll(".hl [data-scope]").forEach(b=>b.setAttribute("aria-pressed",b.dataset.scope===scope));
      const [a,b]=pair.map(t=>esc(t[0].toUpperCase()+t.slice(1)));
      const {base,both}=data.changes;
      const diff=stats.delta_pp===null?"占比差不可计算":`占比差 ${PS.labStats.pp(stats.delta_pp)} 个百分点`;
      const warning=guidance(data.rules);
      find("#hl-result").innerHTML=`<p><strong>${scopeName(scope)} · ${num(totals.get(scope))} 篇</strong>　在${mode==="field"?"":"标题"}含 <b>${a}</b> 的论文中，有多少篇也含 <b>${b}</b>？</p>
        <div class="hl-rules">${data.rules.map((r,k)=>`<div>
          ${mode==="field"?`<strong>${names[k]}</strong>`:`<button type="button" class="btn small" data-hl-rule="${k}" aria-pressed="${active===k}">${names[k]}</button>`}
          <div class="hl-count"><button data-hl-set="hits" data-rule="${k}">${num(r.both.length)}<small>交集</small></button>
          <span>/</span><button data-hl-set="den" data-rule="${k}">${num(r.base.length)}<small>分母</small></button>
          <b>${pct(r.share)}<small>条件占比</small></b></div></div>`).join("")}</div>
          <p class="hl-change"><strong>${diff}</strong>　${names[1]}相对${names[0]}，交集新增 ${both.added.length} 篇、移除 ${both.removed.length} 篇，分母新增 ${base.added.length} 篇、移除 ${base.removed.length} 篇，共涉及 <b>${data.ids.length}</b> 篇。</p>
          ${warning?`<p class="hl-warning">${warning}</p>`:""}
          ${previous?`<p class="hint">上次对照 · ${esc(previous)}</p>`:""}`;
      conclusion();
      const tabs=[["both","交集对照"],["base","分母对照"],["all","全部涉及论文 "+num(data.ids.length)],
        ["counter","反例 "+num(stats.omission.counter.length)]];
      find(".hl-tabs").innerHTML=tabs.map(([key,name])=>`<button class="btn small" data-hl-tab="${key}">${name}</button>`).join("");
      main.querySelectorAll("[data-hl-tab]").forEach(b=>b.onclick=()=>{tab=b.dataset.hlTab;subset="changes";page=0;drawList();});
      main.querySelectorAll("[data-hl-rule],[data-hl-set]").forEach(b=>b.onclick=()=>{
        active=Number(b.dataset.rule??b.dataset.hlRule);
        if(b.dataset.hlSet) tab=b.dataset.hlSet;
        main.querySelectorAll("[data-hl-rule]").forEach(x=>x.setAttribute("aria-pressed",+x.dataset.hlRule===active));
        page=0;
        drawList();
        if(b.dataset.hlSet) find("#hl-evidence").scrollIntoView({block:"nearest"});
      });
      drawList();
    }
    function apply(next,nextMode=mode,nextScope=scope,view=null){
      alert.hidden=true;
      if(next[0]===next[1]){
        alert.textContent="请选两个不同的词。下方保留上一次的结果。";
        alert.hidden=false;
        return;
      }
      if(data) previous=scopeName(scope)+" · "+labels(mode).join(" / ")+" · "+pair.join(" × ")+"　"+data.rules.map(countText).join("　/　");
      pair=next;
      form.elements.first.value=pair[0];
      form.elements.second.value=pair[1];
      find("#hl-pending").hidden=true;
      mode=nextMode;scope=nextScope;subset="changes";
      direction=view?.direction||form.elements.direction.value;
      data=calculate(pair,mode,scope);
      stats=PS.labStats.analyze({doc,coverage,data,calculate,params:{mode,scope,direction,first:pair[0],second:pair[1]}});
      form.elements.direction.value=direction;
      active=1;page=0;tab=data.changes.both.added.length||data.changes.both.removed.length||!data.ids.length?"both":"base";
      if(view){
        active=Number(view.rule);
        tab=view.tab;
        subset=view.subset;
        page=Number(view.page)-1;
      }
      draw();
    }
    const chosen=()=>[form.elements.first.value,form.elements.second.value];
    form.onchange=()=>{find("#hl-pending").hidden=chosen().every((t,i)=>t===pair[i])&&form.elements.direction.value===direction;};
    form.onsubmit=e=>{e.preventDefault();apply(chosen());};
    main.querySelectorAll(".hl [data-mode]").forEach(b=>b.onclick=()=>apply(chosen(),b.dataset.mode,scope));
    main.querySelectorAll(".hl [data-scope]").forEach(b=>b.onclick=()=>apply(chosen(),mode,b.dataset.scope));
    find("#hl-reset").onclick=()=>{form.elements.direction.value="explore";apply(initial,"token","all");};
    if(restored.v) apply([restored.first,restored.second],restored.mode,restored.scope,restored);
    else apply(initial);
  };
})();
