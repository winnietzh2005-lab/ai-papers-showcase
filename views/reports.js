/* 科研周报。屏幕、打印和 Markdown 使用同一期统计与相同的解读。 */
(function () {
  "use strict";
  const PS = window.PS;
  const {esc, fmtNum:num} = PS;
  const labels = {"cs.LG":"机器学习", "cs.AI":"人工智能", "cs.CL":"计算语言学",
    "cs.CV":"计算机视觉", genai_keywords:"生成式 AI 短语"};
  const name = key => labels[key] || key;
  const reportHash = week => PS.router.buildHash("reports",{week});
  const share = (n, total) => (100*n/total).toFixed(2)+"%";
  const diff = value => value==null ? "—" : (value>0?"+":"")+value.toFixed(2);
  const day = (start, delta) => new Date(Date.parse(start+"T00:00:00Z")+delta*86400000).toISOString().slice(0,10);
  const range = w => w.start+" 至 "+w.end;
  const arxiv = id => "https://arxiv.org/abs/"+encodeURIComponent(id).replace("%2F","/").replaceAll("(","%28").replaceAll(")","%29");
  const fileName = (doc,w) => "PaperScope-weekly-"+w.week+"-"+doc.sha256.slice(0,12);
  const termsHeading = w => w.before ? "占比上升的标题词" : "高频标题词";
  const noTerms = w => w.withheld ? "旧周报只保留了按增幅筛选的词，覆盖未核实，暂不展示。" : "没有符合本期条件的标题词。";
  // 旧快照可能保留未审计的环比值和按增幅筛选的词。不能把这些词重新标为高频词。
  function audited(w) {
    if (!w.before || w.coverage_complete===true) return w;
    return {...w,before:null,withheld:true,terms:[],topics:w.topics.map(t=>({...t,before:null,delta_pp:null}))};
  }
  const caveat = "样本受定向采集、分页截断、版本记录与 OAI 修订日期影响。日期沿用 clean 中的 published_at，覆盖与日期口径见覆盖审计；结果只描述当前样本。";
  const scope = w => {
    const base = w.days===7 ? "七天均有记录" : `部分周 · 仅 ${w.days} 天有记录`;
    if (w.coverage_complete === true) return `${base} · 覆盖已核验`;
    if (w.coverage_complete === false) return `${base} · 覆盖不完整`;
    return `${base} · 覆盖未核实`;
  };
  const basis = paper => paper.basis==="id" ? "无可用特征词，按编号选取"
    : (paper.basis==="frequency"?"主题高频词":"主题特征词")+" · "+paper.terms.join(" / ");

  function comparison(w) {
    if (w.coverage_complete === false) return `该周所在时段${w.coverage || "覆盖不完整"}，暂停环比，仅描述本周样本。`;
    if (w.coverage_complete !== true) return "覆盖未核实（未附覆盖审计清单），暂停环比，仅描述本周样本。";
    if (!w.before) return w.days<7 ? "本周不足七个有记录日，暂停环比。" : "缺少相邻七天均有记录且覆盖完整的前一周，暂停环比。";
    const change = w.total-w.before;
    const movement = change ? `${change>0?"增加":"减少"} ${num(Math.abs(change))} 篇（${share(Math.abs(change),w.before)}）` : "篇数持平";
    return `前一周（${day(w.week,-7)} 至 ${day(w.week,-1)}）共 ${num(w.before)} 篇，本周${movement}。`;
  }

  function observations(w) {
    const findings=[];
    const major = [...w.topics].sort((a,b)=>b.count-a.count)[0];
    if (major?.count) findings.push(`${name(major.key)}命中 ${num(major.count)} 篇，占本周样本的 ${share(major.count,w.total)}，在所列主题中篇数最多。`);
    if (w.before) {
      const ordered = [...w.topics].sort((a,b)=>Math.abs(b.delta_pp)-Math.abs(a.delta_pp));
      const contrast = ordered.find(r=>r.delta_pp*(r.count-r.before)<0);
      const row = contrast || ordered[0];
      if (row?.delta_pp) findings.push(`${name(row.key)}从 ${num(row.before)} 篇变为 ${num(row.count)} 篇，样本占比${row.delta_pp>0?"上升":"下降"} ${Math.abs(row.delta_pp).toFixed(2)} 个百分点。`);
    }
    const top = w.terms[0];
    if (top) findings.push(`标题词“${top.key}”出现在 ${num(top.count)} 篇论文中${w.before ? `，占比较前一周上升 ${top.delta_pp.toFixed(2)} 个百分点` : ""}。`);
    return findings;
  }

  function methods(doc,w) {
    const rule = doc.rule;
    return [
      `以 UTC 周一至周日为一期，按论文编号计篇。无记录日显示“—”。主题可重叠，占比分母为本期 ${num(w.total)} 篇。变动单位为百分点，按两周各自的未舍入占比计算。`,
      `主题规则来自 ${rule.source==="e6" ? "E6 "+rule.run_dir : "项目默认配置"}。分类匹配任一分类号，生成式 AI 组匹配标题或摘要中的任一短语（${rule.keyword_phrases.join(" / ")}）。`,
      `标题按 ${doc.tokenizer} 分词，每篇同词只计一次。本周至少 ${doc.minimum} 篇，${w.before ? "只列占比上升的词，按增幅" : "按本期篇数"}降序取前 ${doc.term_limit} 个。`,
      `按主题表顺序各选至多一篇，排除已选论文。按标题中最多 ${doc.evidence} 个词在主题内相对全周的正占比差之和排序，无正差时用主题内词频，并列取较小编号。选文只反映词语特征。`,
      `输入为 arXiv clean 快照，共 ${num(doc.record_count)} 篇，其中 ${num(doc.skipped)} 篇缺有效发表时间，未计入周报。${caveat}`,
      doc.coverage && doc.coverage.verified
        ? `覆盖审计：${doc.coverage.note || "已核验渠道覆盖、自然月完整与日期口径。"} 只有一周七天都处于全渠道完整覆盖且为 API 首次发表日期口径时才展示环比；否则仅描述本周样本。`
        : "覆盖未核实：该周报未附覆盖审计清单，环比已停用。",
    ];
  }

  // 只允许模板产生 Markdown 结构，防止原始标题插入 HTML、图片或链接。
  function md(text) {
    return String(text).replace(/\s+/g," ").replaceAll("&","&amp;").replaceAll("<","&lt;")
      .replaceAll(">","&gt;").replace(/([\\\x60*_[\]{}|!~#])/g,"\\$1");
  }
  function markdown(doc,w) {
    w=audited(w);
    const out = ["# PaperScope 科研周报", "", range(w)+"（UTC） · "+scope(w),"",
      "## 周度概览","",`本周样本共 ${num(w.total)} 篇。${comparison(w)}`,"",
      "| 周一 | 周二 | 周三 | 周四 | 周五 | 周六 | 周日 |",
      "| ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| "+w.daily.map(n=>n==null?"—":num(n)).join(" | ")+" |","",
      "## 本周观察","",...observations(w).map(t=>"- "+md(t)),""];
    for (const [title,rows,isTopic] of [["主题分布",w.topics,true],[termsHeading(w),w.terms,false]]) {
      out.push("## "+title,"");
      if (!rows.length) { out.push(noTerms(w),""); continue; }
      out.push("| 名称 | 前周篇数 | 本周篇数 | 本周占比 | 变化（百分点） |","| --- | ---: | ---: | ---: | ---: |");
      for (const r of rows) {
        const label=isTopic && r.key!=="genai_keywords" ? name(r.key)+" · "+r.key : isTopic ? name(r.key) : r.key;
        out.push(`| ${md(label)} | ${r.before==null?"—":num(r.before)} | ${num(r.count)} | ${share(r.count,w.total)} | ${diff(r.delta_pp)} |`);
      }
      out.push("");
    }
    out.push("## 代表论文","");
    if (!w.papers.length) out.push("本期没有命中所列主题的论文。","");
    for (const p of w.papers) out.push(`### ${md(name(p.topic))} · ${p.date}`,"",
      `[${md(p.title)}](${arxiv(p.paper_id)})`,"",`arXiv ${md(p.paper_id)} · ${md(basis(p))}`,"");
    out.push("## 数据与方法","",...methods(doc,w).map(s=>"- "+md(s)),"","SHA-256 · "+doc.sha256,"");
    return out.join("\n");
  }

  function table(w, rows, topic) {
    const caption = topic?"主题分布":termsHeading(w);
    return `<section class="wr-table"><h2>${caption}</h2>
      ${rows.length ? `<table aria-label="${caption}"><thead><tr>
        <th>${topic?"主题":"标题词"}</th><th>前周</th><th>本周</th><th>占比</th><th>变化<small>（百分点）</small></th></tr></thead>
        <tbody>${rows.map(r=>{
          const label=topic?name(r.key):r.key;
          const link=topic?PS.router.buildHash("discovery",{date_from:w.start,date_to:w.end,
            ...(r.key==="genai_keywords"?{genai_keywords:1}:{category:r.key})}):null;
          const code=topic && r.key!==label && r.key!=="genai_keywords"?`<small>${esc(r.key)}</small>`:"";
          return `<tr><th scope="row">${link?`<a href="${esc(link)}">${esc(label)}</a>`:esc(label)}${code}</th>
            <td>${r.before==null?"—":num(r.before)}</td><td><b>${num(r.count)}</b></td>
            <td>${share(r.count,w.total)}</td><td class="${r.delta_pp>0?"wr-up":r.delta_pp<0?"wr-down":""}">${diff(r.delta_pp)}</td></tr>`;
        }).join("")}</tbody></table>` : `<p>${noTerms(w)}</p>`}</section>`;
  }

  function article(doc,w) {
    w=audited(w);
    const peak = Math.max(...w.daily);
    const bars = w.daily.map((n,i)=>`<div>
      <b>${n==null?"—":num(n)}</b>
      <i class="${peak===n?"wr-peak":""}" style="height:${n?100*n/peak:0}%"></i>
      <span>周${"一二三四五六日"[i]}</span></div>`).join("");
    const notes = observations(w);
    return `<article class="wr-report" data-week="${esc(w.week)}">
      <div class="wr-page">
        <header class="wr-mast"><div><div class="wr-brand">PaperScope　/　RESEARCH WEEKLY</div>
        <h1>科研周报</h1></div><div class="wr-date">${esc(range(w))}<small>UTC · ${esc(scope(w))}</small></div></header>
        <div class="wr-overview">
          <div><h2>本周样本</h2><strong>${num(w.total)}</strong> 篇
            <p>${esc(comparison(w))}</p></div>
          <figure><figcaption>每日发表篇数</figcaption><div class="wr-bars">${bars}</div></figure>
        </div>
        ${notes.length?`<section class="wr-notes"><h2>本周观察</h2><ul>${notes.map(t=>`<li>${esc(t)}</li>`).join("")}</ul></section>`:""}
        <div class="wr-tables">${table(w,w.topics,true)}${table(w,w.terms,false)}</div>
        <p class="wr-caption">主题可重叠，标题词按篇去重。${w.coverage ? esc(w.coverage) + "。" : ""}${w.before?"变化按各周占比之差计算。":"没有可比前周，仅列本周数据。"}${caveat}</p>
      </div>
      <div class="wr-page">
        <div class="wr-folio">PaperScope　/　科研周报　 ·　 ${esc(range(w))}</div>
        <h2>代表论文</h2>
        <p class="wr-caption">按主题内的标题用词选取，每篇只列一次。选文不代表论文质量或影响力排名。</p>
        ${w.papers.map(p=>`<section class="wr-paper">
          <div><b>${esc(name(p.topic))}</b><small>${esc(p.date)}</small></div>
          <div><h3><a href="${esc(arxiv(p.paper_id))}" target="_blank" rel="noopener noreferrer">${esc(p.title)}</a></h3>
          <div class="wr-ref"><span>arXiv ${esc(p.paper_id)}</span><span>${esc(basis(p))}</span>
            <a class="wr-screen" href="${esc(PS.router.buildHash("discovery",{detail:p.paper_id}))}">站内研读 →</a></div></div>
          </section>`).join("") || "<p>本期没有命中所列主题的论文。</p>"}
        <section class="wr-methods"><h2>数据与方法</h2>
          ${methods(doc,w).map(s=>`<p>${esc(s)}</p>`).join("")}
          <p class="wr-hash">SHA-256 · ${esc(doc.sha256)}</p>
        </section>
      </div>
    </article>`;
  }

  function download(filename,text,type="text/markdown") {
    const url=URL.createObjectURL(new Blob([text],{type:type+";charset=utf-8"}));
    const a=document.createElement("a");
    a.href=url;
    a.download=filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  PS.briefing = {markdown,fileName,download,arxiv,day,name,share,basis,md};
  PS.views = PS.views || {};
  PS.views.reports = async function renderReports(main,token) {
    const route=PS.router.currentRoute();
    const [doc,meta]=await Promise.all([PS.api("/api/analysis/briefings"),PS.loadMeta()]);
    if (PS.router.stale(token)) return;
    if (doc.version!==1 || !meta.dataset?.sha256 || doc.sha256!==meta.dataset.sha256 ||
        doc.record_count!==meta.dataset.record_count || doc.tokenizer!==PS.keywordChange.TOKENIZER_VERSION ||
        doc.weeks.reduce((s,w)=>s+w.total,doc.skipped)!==doc.record_count) {
      throw new Error("科研周报与当前数据快照不一致，请刷新或重新构建。");
    }
    if (!doc.weeks.length) {
      main.innerHTML='<div class="note neutral">没有包含有效发表时间的论文，暂时无法生成周报。</div>';
      return;
    }
    const w=doc.weeks.find(row=>row.week===(route.params.week||doc.default_week));
    if (!w || route.issues.length) {
      main.innerHTML='<div class="note warn" role="alert">所选周次无效或没有记录。<a href="#/reports">查看默认周报</a></div>';
      return;
    }
    if (route.params.groups) return PS.customBriefing.render(main,token,doc,route.params);
    main.innerHTML=`<div class="wr-tools">
      <label>报告周期<select id="wr-week">${doc.weeks.map(row=>
        `<option value="${esc(row.week)}" ${w===row?"selected":""}>${esc(range(row))}${row.days===7?"":" · 部分周"}${row.coverage_complete===false?" · 覆盖不完整":(row.coverage_complete==null?" · 覆盖未核实":"")}</option>`
      ).join("")}</select></label>
      <div><button class="btn" id="wr-custom" aria-expanded="false" aria-controls="brief-form">定制简报</button>
      <button class="btn" id="wr-md">${PS.icon("download",16)} 导出 Markdown</button>
      <button class="btn primary" id="wr-pdf">${PS.icon("doc",16)} 打印 / 保存 PDF</button></div>
      </div>${PS.customBriefing.form(doc,{week:w.week,until:w.week,groups:""},true)}${article(doc,w)}`;
    PS.customBriefing.bind(main,doc);
    main.querySelector("#wr-week").onchange=e=>{location.hash=reportHash(e.target.value);};
    main.querySelector("#wr-md").onclick=()=>download(fileName(doc,w)+".md",markdown(doc,w));
    main.querySelector("#wr-pdf").onclick=()=>window.print();
  };
})();
