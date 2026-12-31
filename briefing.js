/* 定制简报只使用公开周报与编号索引。主题并集由编号逐篇计算，不能相加各主题篇数。 */
(function () {
  "use strict";
  const PS=window.PS, {esc,fmtNum:num}=PS;
  const keys=doc=>[...new Set([...doc.rule.categories,"genai_keywords"])];
  const validId=id=>typeof id==="string" && /^(?:\d{4}\.\d{4,5}|[A-Za-z][A-Za-z0-9.-]{0,90}\/\d{7})$/.test(id);
  const ruleFields=["categories","keyword_phrases","source","run_dir"];
  function requireData(ok) {
    if (!ok) throw Error("周报的编号、统计或选文依据不一致，请核对快照。");
  }
  function coverage(doc,w) {
    if (doc.coverage?.verified!==true || w.coverage_complete==null) return "覆盖未核实";
    const covered=Array.from({length:7},(_,i)=>PS.briefing.day(w.week,i))
      .every(date=>doc.coverage.complete_days?.some(([a,b])=>a<=date && date<=b));
    requireData(w.coverage_complete===covered);
    return !covered ? "覆盖不完整" : w.days===7 ? "覆盖已核验" : "记录不足七天";
  }

  function compile(doc,index,p) {
    const {day}=PS.briefing;
    const order=keys(doc), selected=p.groups.split(",");
    if (doc.sha256!==p.snap || index.sha256!==doc.sha256)
      throw Error("定制条件或编号索引与当前快照不一致。");
    requireData(index.version===1 && index.record_count===doc.record_count && index.tokenizer===doc.tokenizer &&
      index.tokenizer===PS.keywordChange.TOKENIZER_VERSION && /^[a-f0-9]{64}$/.test(doc.sha256) &&
      ruleFields.every(k=>JSON.stringify(index.rule[k])===JSON.stringify(doc.rule[k])) &&
      JSON.stringify(order)===JSON.stringify(index.keys) && order.every(k=>PS.router.topicKeys().includes(k)) &&
      new Set(selected).size===selected.length && selected.every(k=>order.includes(k)) &&
      Number.isInteger(doc.evidence) && doc.evidence>0);
    const weeks=new Map(doc.weeks.map(w=>[w.week,w]));
    requireData(weeks.size===doc.weeks.length && Object.keys(index.weeks).length===weeks.size &&
      weeks.has(p.week) && weeks.has(p.until) && p.week<=p.until);
    const seen=new Set(), periods=[], totals=selected.map(key=>({key,count:0}));
    let total=0,hits=0;
    for (let date=p.week;date<=p.until;date=day(date,7)) {
      const w=weeks.get(date);
      if (!w) throw Error("所选区间有整周缺失，请缩短时间范围。");
      const part=index.weeks[date];
      requireData(w.total>0 && part?.rows?.length===w.total && w.topics.length===order.length &&
        w.daily.length===7 && Array.isArray(part.picks));
      const days=Array(7).fill(0), positions=new Map(), counts=order.map(()=>0);
      const sample_ids=[], matched_ids=[], topics=selected.map(key=>({key,ids:[]}));
      const bits=selected.map(key=>1<<order.indexOf(key));
      for (const [id,d,mask] of part.rows) {
        requireData(validId(id) && !seen.has(id) && Number.isInteger(d) && d>=0 && d<7 &&
          Number.isInteger(mask) && mask>=0 && mask<2**order.length);
        seen.add(id);
        days[d]++;
        positions.set(id,d);
        sample_ids.push(id);
        counts.forEach((_,i)=>{ if (mask & (1<<i)) counts[i]++; });
        let hit=false;
        bits.forEach((bit,i)=>{ if (mask & bit) { topics[i].ids.push(id); hit=true; } });
        if (hit) matched_ids.push(id);
      }
      requireData(days.every((n,i)=>(n || null)===w.daily[i]) && days.filter(Boolean).length===w.days &&
        w.start===day(date,days.findIndex(Boolean)) && w.end===day(date,days.findLastIndex(Boolean)) &&
        counts.every((n,i)=>w.topics[i].key===order[i] && w.topics[i].count===n));
      const picks=new Map(part.picks.map(r=>[r.topic,r]));
      requireData(picks.size===part.picks.length && picks.size===counts.filter(Boolean).length);
      const papers=new Map();
      topics.forEach(({key,ids},i)=>{
        totals[i].count+=ids.length;
        const r=picks.get(key);
        if (!ids.length) return requireData(!r);
        requireData(r && ids.includes(r.paper_id) && r.date===day(date,positions.get(r.paper_id)) &&
          typeof r.title==="string" && r.title && ["specific","frequency","id"].includes(r.basis) &&
          Array.isArray(r.terms) && r.terms.length<=doc.evidence && (r.terms.length===0)===(r.basis==="id") &&
          new Set(r.terms).size===r.terms.length && r.terms.every(t=>PS.keywordChange.tokenizeText(r.title).includes(t)));
        const item=papers.get(r.paper_id) || {paper_id:r.paper_id,date:r.date,title:r.title,reasons:[]};
        requireData(item.title===r.title);
        item.reasons.push({topic:key,basis:r.basis,terms:[...r.terms]});
        papers.set(item.paper_id,item);
      });
      total+=w.total;
      hits+=matched_ids.length;
      periods.push({week:date,end:day(date,6),days:w.days,coverage:coverage(doc,w),
        total:w.total,hits:matched_ids.length,sample_ids,matched_ids,topics,papers:[...papers.values()]});
    }
    // 逐字段构造下载内容。不展开整份接口对象、路由状态、账号或文献库。
    const phrases=selected.includes("genai_keywords") ? doc.rule.keyword_phrases : [];
    requireData(Array.isArray(phrases) && phrases.every(s=>typeof s==="string" && s.trim()));
    const run=doc.rule.source==="e6" && /^\d{8}_\d{6}_e6$/.test(doc.rule.run_dir) ? doc.rule.run_dir : null;
    return {version:1,source:"arXiv",rule_run:run,sha256:doc.sha256,tokenizer:doc.tokenizer,evidence_limit:doc.evidence,
      start:p.week,end:day(p.until,6),topics:totals,keyword_phrases:[...phrases],
      total,hits,periods,methods:[
        "按 published_at 的 UTC 自然周分组。分母为所选周全部有效记录，任一所选主题命中即计入，按论文编号去重。各主题可重叠。",
        (run?"采用 E6 "+run+" 的主题规则。":"")+"分类匹配任一分类号。"+(phrases.length?"生成式 AI 匹配标题或摘要中的任一短语（"+phrases.join(" / ")+"），忽略大小写。":""),
        "每周每主题独立选一篇，按标题中最多 "+doc.evidence+" 个词的组内占比相对全周的正差之和排序。无正差时按组内词频，并列取较小编号。同篇合并展示，选文不表示质量排名。",
        "仅描述样本构成，不作环比。定向采集和分页限制影响覆盖，部分 OAI 记录按版本日期归周。"
      ]};
  }

  function form(doc,p,hidden=false) {
    const {day,name}=PS.briefing;
    const options=value=>doc.weeks.map(w=>`<option value="${esc(w.week)}" ${w.week===value?"selected":""}>${esc(w.week)} — ${day(w.week,6)}${w.days===7?"":" · 部分周"}</option>`).join("");
    return `<form id="brief-form" class="card" ${hidden?"hidden":""}>
      <fieldset><legend>关注主题 · 命中任一项</legend>
        ${keys(doc).map(k=>`<label><input type="checkbox" name="topic" value="${esc(k)}" ${p.groups.split(",").includes(k)?"checked":""}>${esc(name(k))}</label>`).join("")}
      </fieldset>
      <div class="wr-tools"><label>起始周<select name="week">${options(p.week)}</select></label>
        <label>结束周<select name="until">${options(p.until)}</select></label>
        <button class="btn primary">生成简报</button></div>
      <p class="card-sub">按 UTC 周一至周日统计。条件会出现在地址中，简报只使用公开论文数据。</p>
      <div role="alert"></div></form>`;
  }
  function bind(main,doc,invalidate) {
    const panel=main.querySelector("#brief-form"), toggle=main.querySelector("#wr-custom");
    const alert=panel.querySelector("[role=alert]");
    if (toggle) toggle.onclick=()=>{
      panel.hidden=!panel.hidden;
      toggle.setAttribute("aria-expanded",String(!panel.hidden));
      if (!panel.hidden) panel.querySelector("input").focus();
    };
    panel.onchange=()=>{
      if (main.querySelector(".brief-result")) {
        invalidate?.();
        alert.textContent="筛选条件已修改，请重新生成简报。";
        main.querySelectorAll(".brief-export button").forEach(b=>b.disabled=true);
      }
    };
    panel.onsubmit=e=>{
      e.preventDefault();
      const data=new FormData(panel), groups=data.getAll("topic"), week=data.get("week"), until=data.get("until");
      if (!groups.length) { alert.textContent="请至少选择一个关注主题。"; return; }
      if (week>until) { alert.textContent="起始周不能晚于结束周。"; return; }
      const hash=PS.router.buildHash("reports",{week,until,groups:groups.join(","),snap:doc.sha256});
      if (hash===location.hash) PS.router.refresh();
      else location.hash=hash;
    };
  }

  function summary(r) {
    return `命中 ${num(r.hits)} / ${num(r.total)} 篇，占样本的 ${PS.briefing.share(r.hits,r.total)}。`;
  }
  const period=w=>w.week+" 至 "+w.end+" · "+w.coverage+" · "+w.days+" 天有记录";
  const title=d=>d.topics.map(t=>PS.briefing.name(t.key)).join("、");
  const reasons=r=>r.reasons.map(x=>PS.briefing.name(x.topic)+" · "+PS.briefing.basis(x));
  function markdown(d) {
    const {md,name,arxiv}=PS.briefing;
    const lines=["# PaperScope 定制简报","",d.start+" 至 "+d.end+"（UTC） · "+md(title(d)),"",summary(d),"",
      ...d.topics.map(t=>"- "+md(name(t.key))+"（"+md(t.key)+"） "+num(t.count)+" 篇"),""];
    for (const w of d.periods) {
      lines.push("## "+period(w),"",summary(w),"",...w.topics.map(t=>"- "+md(name(t.key))+" "+num(t.ids.length)+" 篇"),"");
      if (!w.hits) lines.push("本周没有命中所选主题的论文。","");
      for (const r of w.papers) lines.push("### ["+md(r.title)+"]("+arxiv(r.paper_id)+")","",
        "arXiv "+md(r.paper_id)+" · "+r.date,"",...reasons(r).map(s=>"- "+md(s)),"");
    }
    return [...lines,"## 数据与方法","",...d.methods.map(s=>"- "+md(s)),"",
      "分词 "+md(d.tokenizer)+" · SHA-256 "+d.sha256,""].join("\n");
  }

  function article(d) {
    const {arxiv,name,share}=PS.briefing;
    return `<article class="wr-report wr-page brief-result">
      <header class="wr-mast"><div><div class="wr-brand">PaperScope　/　RESEARCH BRIEF</div>
        <h1 tabindex="-1">定制简报</h1></div><div class="wr-date">${d.start} 至 ${d.end}<small>UTC · ${d.periods.length} 周</small></div></header>
      <div class="brief-stats"><div><h2>${esc(title(d))} · 去重后</h2>
        <strong>${num(d.hits)}</strong> / ${num(d.total)} 篇 · ${share(d.hits,d.total)}</div>
        <div>${d.topics.map(t=>`<div><span>${esc(name(t.key))}</span><b>${num(t.count)} 篇</b></div>`).join("")}</div></div>
      <p class="wr-caption">${esc(d.methods[0])}</p>
      <p class="note ${d.periods.every(w=>w.coverage==="覆盖已核验")?"info":"warn"}">${esc(d.methods[3])}</p>
      ${d.periods.map(w=>`<section class="brief-week" data-period="${w.week}">
        <h2>${w.week} 至 ${w.end}<small>${w.coverage} · ${w.days} 天有记录</small></h2><p>${summary(w)}</p>
        <div class="brief-links">${w.topics.map(t=>{
          const link=PS.router.buildHash("discovery",{date_from:w.week,date_to:w.end,
            ...(t.key==="genai_keywords"?{genai_keywords:"1"}:{category:t.key})});
          return `<a class="btn small wr-screen" href="${esc(link)}">${esc(name(t.key))} · ${num(t.ids.length)} 篇 →</a><span class="brief-print-only">${esc(name(t.key))} · ${num(t.ids.length)} 篇</span>`;
        }).join("")}</div>
        ${w.papers.map(r=>`<section class="wr-paper" data-evidence="${esc(r.paper_id)}">
          <div><b>${esc(r.paper_id)}</b><small>${r.date}</small></div>
          <div><h3><a href="${esc(arxiv(r.paper_id))}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a></h3>
          ${reasons(r).map(s=>`<div class="wr-ref">${esc(s)}</div>`).join("")}
          <div class="wr-ref wr-screen"><a href="${esc(PS.router.buildHash("discovery",{detail:r.paper_id}))}">站内研读 →</a>
          ${PS.reading.start(r.paper_id)}</div></div></section>`).join("") || "<p>本周没有命中所选主题的论文。可调整主题或时间。</p>"}
      </section>`).join("")}
      <section class="wr-methods"><h2>数据与方法</h2><p>${esc(d.methods[1])}</p><p>${esc(d.methods[2])}</p>
      <p class="wr-hash">${esc(d.tokenizer)} · SHA-256 ${d.sha256}</p></section></article>`;
  }

  function bindBibtex(main,token,d,file) {
    const button=main.querySelector("#brief-bib"), status=main.querySelector("#brief-bib-status");
    const groups=d.topics.map(t=>t.key).join(",");
    const controller=new AbortController(), {signal}=controller;
    const current=()=>!signal.aborted && !PS.router.stale(token);
    const invalidate=()=>{
      controller.abort();
      status.textContent="";
    };
    PS.router.onCleanup(invalidate);
    button.onclick=async()=>{
      if (!current() || !d.hits || button.disabled) return;
      button.disabled=true;
      try {
        // compile 已验证跨周唯一性，每周 matched_ids 按索引顺序只收一次多主题命中。
        const blocks=[];
        let count=0;
        for (const period of d.periods) {
          if (!period.hits) continue;
          status.textContent=`正在核对引用，已完成 ${num(count)} / ${num(d.hits)} 条…`;
          const entries=await PS.briefingCitations(period,groups,d.sha256,signal);
          if (!current()) return;
          blocks.push(entries.join("\n\n"));
          count+=entries.length;
        }
        requireData(count===d.hits);
        PS.briefing.download(file+".bib",blocks.join("\n\n")+"\n","application/x-bibtex");
        status.textContent=`已生成 ${num(count)} 条引用，已请求下载。`;
      } catch (err) {
        if (!current()) return;
        status.textContent=err.status===409 || err.code
          ? "论文快照无法核验，未下载。请刷新页面后重试。"
          : "未能取得完整引用，未下载。请再次点击导出重试。";
      } finally {
        if (current()) button.disabled=false;
      }
    };
    return invalidate;
  }

  async function render(main,token,doc,p) {
    const back=`<a class="btn" href="${esc(PS.router.buildHash("reports",{week:p.until}))}">返回单周周报</a>`;
    let d;
    try {
      if (p.snap!==doc.sha256) throw Error("定制条件与当前快照不一致。");
      const index=await PS.api("/api/analysis/briefings?index=1");
      if (PS.router.stale(token)) return;
      d=compile(doc,index,p);
    } catch (err) {
      if (PS.router.stale(token)) return;
      main.innerHTML=`${back}<p class="note warn" role="alert">无法生成定制简报。${esc(err.message)}</p><button class="btn">重试</button>`;
      main.querySelector("button").onclick=()=>PS.router.refresh();
      return;
    }
    main.innerHTML=form(doc,p)+`<div class="wr-tools brief-export">${back}<div>
      <button class="btn" id="brief-json">下载编号 JSON</button>
      <button class="btn" id="brief-md">导出 Markdown</button>
      <button class="btn" id="brief-bib" ${d.hits?"":"disabled"}>导出 BibTeX（${num(d.hits)} 条）</button>
      <button class="btn primary" id="brief-print">打印 / 保存 PDF</button></div>
      <span role="status" id="brief-bib-status">${d.hits?"":"没有命中论文，无法导出引用。"}</span></div>`+article(d);
    const file=["PaperScope-brief",p.week,d.end,p.groups.replaceAll(",","-"),d.sha256.slice(0,12)].join("-");
    bind(main,doc,bindBibtex(main,token,d,file));
    PS.reading.bind(main);
    main.querySelector("#brief-md").onclick=()=>PS.briefing.download(file+".md",markdown(d));
    main.querySelector("#brief-json").onclick=()=>PS.briefing.download(file+".json",JSON.stringify(d),"application/json");
    main.querySelector("#brief-print").onclick=()=>window.print();
  }
  PS.customBriefing={form,bind,compile,render,markdown};
})();
