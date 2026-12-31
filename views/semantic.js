/* Phase 6A · 动静态共用本地投影、余弦排序和抽取式摘要。 */
(function () {
  "use strict";
  const PS = window.PS;
  const {esc, fmtNum} = PS;
  const hash = params => PS.router.buildHash("semantic", params);
  const examples = ["multilingual speech recognition", "robot navigation", "知识蒸馏"];
  // 手工术语对照，只作查询扩展，页面展示实际入模的英文词。
  const glossary = {
    "大语言模型":"llms language", "大模型":"llm", "多模态":"multimodal", "生成式":"generative",
    "强化学习":"reinforcement rl", "知识蒸馏":"knowledge distillation", "扩散模型":"diffusion",
    "图像":"image", "视频":"video", "生成":"generation", "多语言":"multilingual",
    "语音识别":"speech recognition", "机器翻译":"translation", "医学":"medical",
    "分割":"segmentation", "目标检测":"object detection", "智能体":"agents",
    "机器人":"robot", "导航":"navigation", "图神经网络":"graph neural networks",
    "检索增强":"retrieval augmented", "推理":"reasoning", "幻觉":"hallucination",
    "科学研究":"scientific research", "对齐":"alignment", "推荐系统":"recommendation"
  };

  function decode(encoded, size) {
    const raw = atob(encoded);
    if (raw.length !== size) throw new Error("语义向量长度异常，请重建索引。");
    const data = new Int8Array(size);
    for (let i = 0; i < size; i++) data[i] = raw.charCodeAt(i);
    return data;
  }

  function prepare(model, sha, count) {
    const {dimension:d, papers, words, scales, clusters} = model;
    if (!sha || model.sha256 !== sha || model.version !== "lsa-v1" || papers.length !== count ||
        !Number.isInteger(d) || d < 2 || d > 512 || !clusters.length || scales.length !== words.length ||
        papers.some(p => !Number.isInteger(p.cluster) || p.cluster < -1 || p.cluster >= clusters.length))
      throw new Error("语义索引与当前论文数据或算法版本不一致，请重新构建。");
    const terms = decode(model.terms, words.length * d);
    const docs = decode(model.vectors, papers.length * d);
    const vocab = new Map(words.map((word,i) => [word, i]));
    const byId = new Map(papers.map((p,i) => [p.id, i]));
    if (byId.size !== count) throw new Error("语义索引包含重复论文编号。");
    const norm = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      let sum = 0;
      for (let j = i*d; j < (i+1)*d; j++) sum += docs[j] ** 2;
      norm[i] = Math.sqrt(sum);
    }
    const counts = clusters.map(()=>0);
    papers.forEach((p,i)=>{
      if ((p.cluster>=0) !== Boolean(norm[i])) throw Error("语义向量与簇归属不一致。");
      if (p.cluster>=0) counts[p.cluster]++;
    });
    if (clusters.some((c,i)=>c.count!==counts[i])) throw Error("语义簇计数不一致。");
    return {d, papers, clusters, terms, docs, scales, vocab, byId, norm, evaluation:model.evaluation};
  }

  function evaluationPanel(data) {
    if (!data) return "";
    const {rows, macro, k, total, sample, seed, cosine, clusters} = data;
    const dec = n => n.toFixed(3);
    const wins = rows.filter(r => r.semantic.ndcg > r.keyword.ndcg).length;
    const losses = rows.filter(r => r.semantic.ndcg < r.keyword.ndcg).length;
    const values = (title, row) => `<tr><th scope="row">${title}</th>
      <td>${dec(row.ndcg)}</td><td>${dec(row.precision)}</td><td>${dec(row.recall)}</td></tr>`;
    return `<details class="ai-eval">
      <summary>检索与聚类评估 · ${rows.length} 条查询 · 轮廓系数 ${dec(cosine)}</summary>
      <div class="ai-metrics">
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>宏平均</th><th>nDCG@${k}</th><th>P@${k}</th><th>R@${k}</th></tr></thead>
          <tbody>${values("短语",macro.keyword)}${values("LSA",macro.semantic)}</tbody></table></div>
        <p>从已分簇论文中固定种子 ${seed} 抽取 ${fmtNum(sample)} 篇，覆盖 ${clusters} 簇。用网页量化向量计算余弦轮廓系数，范围 −1 到 1。接近 0 表示簇间分隔较弱。</p>
      </div>
      <p>用标题正则匹配作代理标签，未经人工判定。短语在标题和摘要中连续匹配，LSA 按余弦相似度排序。每题取前 ${k} 篇，不足补零。nDCG 对靠前的命中赋更高权重，P 为命中比例，R 为召回率。共 ${total} 题，有正例的 ${rows.length} 题等权平均。标题规则会漏掉同义表述。</p>
      <details><summary>逐题比较 nDCG · LSA 领先 ${wins} 题，持平 ${rows.length-wins-losses} 题，落后 ${losses} 题</summary>
        <p>点击查询查看语义结果。右侧列出判定正例的英文标题规则，匹配时忽略大小写。</p>
        <div class="table-wrap"><table class="data-table"><thead><tr><th>查询</th><th>正例</th><th>短语</th><th>LSA</th><th>标题正则表达式</th></tr></thead>
        <tbody>${rows.map(r=>`<tr><th scope="row"><a href="${esc(hash({q:r.q}))}">${esc(r.q)}</a></th>
          <td>${fmtNum(r.relevant)}</td><td>${dec(r.keyword.ndcg)}</td><td>${dec(r.semantic.ndcg)}</td><td><code>${esc(r.pattern)}</code></td></tr>`).join("")}</tbody>
        </table></div>
      </details></details>`;
  }

  let pending, cacheKey;
  async function load() {
    const meta = await PS.loadMeta();
    const ds = meta.dataset || {};
    const key = [ds.sha256, PS.identity.epoch, PS.identity.role, PS.identity.user].join("/");
    if (!pending || cacheKey !== key) {
      cacheKey = key;
      pending = PS.api("/api/analysis/semantic").then(m => prepare(m, ds.sha256, ds.record_count))
        .catch(error => { if (key === cacheKey) pending = null; throw error; });
    }
    return pending;
  }

  function project(index, text) {
    const {vocab, scales, terms, d} = index;
    const tf = new Map();
    for (const word of text.toLowerCase().match(/[a-z][a-z0-9]+/g) || []) {
      if (vocab.has(word)) tf.set(word, (tf.get(word) || 0) + 1);
    }
    const vector = new Float64Array(d);
    for (const [word, freq] of tf) {
      const i = vocab.get(word), weight = (1 + Math.log(freq)) * scales[i];
      for (let j = 0; j < d; j++) vector[j] += weight * terms[i*d + j];
    }
    return {vector, words:[...tf.keys()], tf};
  }

  function similarity(index, unit, i) {
    let dot = 0;
    for (let j = 0; j < index.d; j++) dot += unit[j] * index.docs[i*index.d + j];
    return index.norm[i] ? Math.min(1, dot / index.norm[i]) : 0;
  }

  function normalize(vector) {
    const norm = Math.hypot(...vector);
    return norm ? Float64Array.from(vector, x => x / norm) : null;
  }

  function rank(index, {q, paper_id, cluster}) {
    const {papers, d, docs, byId} = index;
    const selected = cluster ? Number(cluster) - 1 : null;
    if (cluster && !index.clusters[selected]) return {error:"找不到指定主题簇，请清除筛选。"};
    if (q && paper_id) return {error:"请选择文本检索或以文找文，不能同时使用。"};
    let unit, words = [], seed, query;
    if (paper_id) {
      const i = byId.get(paper_id);
      if (i === undefined || !index.norm[i]) return {error:"找不到起始论文或该论文缺少有效向量。"};
      seed = papers[i];
      unit = normalize(docs.subarray(i*d, (i+1)*d));
    } else if (q) {
      let text = q;
      for (const [zh,en] of Object.entries(glossary)) text = text.replaceAll(zh," "+en+" ");
      query = project(index, text);
      words = query.words;
      unit = normalize(query.vector);
      if (!unit) return {error:"没有可用的查询词。请改用英文研究术语，或试试下方示例。"};
    }
    const hits = [];
    papers.forEach((paper,i) => {
      if (paper.cluster < 0 || paper === seed || (selected !== null && paper.cluster !== selected)) return;
      const score = unit ? similarity(index, unit, i) : paper.centrality;
      if (!unit || score > 0) hits.push({paper, score});
    });
    hits.sort((a,b) => b.score - a.score);
    // 首页每簇给出一篇最接近簇中心的论文，按簇规模排列。
    if (!unit && selected === null) {
      const first = new Map();
      for (const hit of hits) if (!first.has(hit.paper.cluster)) first.set(hit.paper.cluster, hit);
      return {hits:[...first.values()].sort((a,b) =>
        index.clusters[b.paper.cluster].count - index.clusters[a.paper.cluster].count), words};
    }
    const top = unit ? hits.slice(0,50) : hits;
    // 点积按查询词拆分，余弦分母对同一篇论文相同。正贡献最大者不要求字面命中。
    if (query) for (const hit of top) {
      let best = 0;
      const offset = byId.get(hit.paper.id)*d;
      for (const [word,freq] of query.tf) {
        const i = index.vocab.get(word);
        let dot = 0;
        for (let j=0; j<d; j++) dot += index.terms[i*d+j] * docs[offset+j];
        const contribution = dot * index.scales[i] * (1+Math.log(freq));
        if (contribution > best) { best = contribution; hit.lead = word; }
      }
    }
    return {hits:top, words, seed};
  }

  const roles = [
    ["研究方法", /\b(we (?:propose|present|introduce|develop|design|construct|use|employ|implement|train|evaluate|combine|adopt|analy[sz]e)|our (?:approach|method|framework)|this (?:paper|work) (?:presents|introduces|proposes))\b|^using\b.+,\s*we\b/i],
    ["主要贡献", /\b(outperforms?|achieves?|demonstrates? that|results (?:show|reveal|suggest|indicate)|we (?:find|prove|show|establish|observe)|our contributions?|experiments show)\b/i],
    ["研究问题", /\b(challenges?|difficult|problem|limitations?|struggles?|remains?|lacks?|suffers?|unclear|bottleneck|fails?|poor performance|performs? (?:less well|poorly|worse)|underexplored|unresolved|we (?:study|investigate|address|explore))\b|\?$/i],
    ["应用场景", /\b(applications? (?:in|to|include)|deployed in|real[- ](?:world|life)|applied to|use cases?|practical applications?|deployment in|clinical practice)\b/i],
  ];
  const roleLabels = [roles[2], roles[0], roles[1], roles[3]].map(([label])=>label);
  // 在原串上记录 UTF-16 半开区间。排序、首尾空白和重复句都不改变位置。
  function splitAbstract(abstract) {
    const boundary = /(?<!\be\.g\.|\bi\.e\.|\bet al\.)(?<=[.!?])\s+(?=[A-Z0-9"“(])/g;
    const sentences = [];
    let start = abstract.length - abstract.trimStart().length;
    function add(end) {
      if (end > start) sentences.push({text:abstract.slice(start,end), n:sentences.length+1, start, end});
    }
    for (const match of abstract.matchAll(boundary)) {
      add(match.index);
      start = match.index + match[0].length;
    }
    add(abstract.trimEnd().length);
    return sentences;
  }

  function extract(index, id, abstract) {
    const i = index.byId.get(id);
    if (i === undefined || !index.norm[i] || !abstract?.trim()) return [];
    const sentences = splitAbstract(abstract)
      .map(s => {
        const unit = normalize(project(index, s.text).vector);
        return {...s, score:unit ? similarity(index,unit,i) : 0};
      }).sort((a,b) => b.score-a.score);
    const used = new Set();
    const picked = roles.map(([label,pattern]) => {
      const sentence = sentences.find(s => !used.has(s.text) && pattern.test(s.text));
      if (sentence) used.add(sentence.text);
      return {label, sentence};
    });
    if (!used.size) return [{label:"主题代表句", sentence:sentences[0]}];
    return [picked[2],picked[0],picked[1],picked[3]];
  }

  const explanation = "原句取自作者摘要，按英文关键词规则和语义相似度选取。自动分句和角色可能误判，“摘要未提及”表示规则未匹配到原句。";

  function quote(label, s) {
    return `<div class="quote-head"><strong>${esc(label)}</strong>${s ?
      `<button type="button" class="locate" data-sentence="${s.n}">定位第 ${s.n} 句</button>` : ""}</div>
      ${s ? `<span class="quote-text">${esc(s.text)}</span>` : '<span class="muted">摘要未提及</span>'}`;
  }

  function locate(source, text, s) {
    if (!s || text.slice(s.start,s.end) !== s.text) throw Error("原句位置与摘要不一致。");
    const mark = document.createElement("mark");
    mark.tabIndex = -1;
    mark.textContent = s.text;
    mark.dataset.sentence = s.n;
    source.replaceChildren(text.slice(0,s.start), mark, text.slice(s.end));
    mark.focus({preventScroll:true});
    mark.scrollIntoView({block:"center"});
  }

  function bindSummary(root, paper) {
    const id = paper.paper_id;
    root.innerHTML = `<details><summary>抽取式摘要 · 查看原句</summary>
      <div aria-live="polite"></div></details>`;
    const details = root.querySelector("details"), body = details.querySelector("div");
    let loaded = false;
    details.ontoggle = async () => {
      if (!details.open || loaded) return;
      loaded = true;
      body.textContent = "正在匹配原摘要…";
      try {
        const index = await load();
        const summary = extract(index, id, paper.abstract);
        if (!summary.length) {
          body.textContent = "缺少原摘要或有效向量，无法抽取。";
          return;
        }
        body.innerHTML = `<p class="muted">${explanation}</p>
          ${summary.map(({label,sentence}) => `<div class="quote-row">${quote(label,sentence)}</div>`).join("")}
          <a href="${esc(hash({paper_id:id}))}">以这篇论文查找相似研究 →</a>`;
        const source = root.parentElement.querySelector(".abstract");
        body.querySelectorAll("[data-sentence]").forEach(button => {
          const {sentence} = summary.find(row=>row.sentence?.n === Number(button.dataset.sentence));
          button.onclick = () => locate(source, paper.abstract, sentence);
        });
      } catch (err) { body.textContent = err.message; loaded = false; }
    };
    if (PS.router.currentName() === "semantic") details.open = true;
  }

  PS.semantic = {prepare, rank, extract, bindSummary, load, splitAbstract, roleLabels, explanation, quote, locate};
  PS.views = PS.views || {};

  PS.views.semantic = async function renderSemantic(main, token) {
    const {params:p, issues} = PS.router.currentRoute();
    const searching = p.q || p.paper_id;
    const page = Number(p.page || 1), size = searching || p.cluster ? 10 : 16, offset = (page-1)*size;
    let result;
    try {
      if (issues.length || (p.q && p.paper_id)) throw Error("链接包含无效或冲突的检索条件。");
      if (p.q) {
        const index = await load();
        const ranked = rank(index,p);
        result = {...ranked, index, total:ranked.hits?.length || 0, current:ranked.hits?.slice(offset,offset+size) || []};
      } else {
        if (!PS.neighbors) throw Error("簇导航脚本未加载，请刷新。");
        result = await PS.neighbors.browse(p,offset,size);
      }
    } catch(err) {
      if (PS.router.stale(token)) return;
      main.innerHTML = PS.ui.pageHeader({eyebrow:"AI Assistant", title:"AI 研读"}) +
        `<div class="card ai-work"><p role="alert" class="note warn">${esc(err.message)}</p>
        <div class="actions"><button class="btn" id="retry-near">重试</button>
        <a class="btn primary" href="#/discovery">普通论文检索</a>
        <a href="#/semantic">浏览全部主题</a></div>
        <form class="ai-retry-search"><input type="search" aria-label="研究问题或术语" placeholder="输入英文研究术语" maxlength="200" required>
        <button class="btn">语义检索</button></form></div>`;
      main.querySelector("form").onsubmit=e=>{
        e.preventDefault();
        location.hash=hash({q:e.currentTarget.querySelector("input").value.trim()});
      };
      main.querySelector("#retry-near").onclick=PS.router.refresh;
      PS.neighbors?.bind(main);
      return;
    }
    if (PS.router.stale(token)) return;
    const {index,current,total} = result;
    const {clusters,byId} = index;
    const unassigned=byId.size-clusters.reduce((s,c)=>s+c.count,0);
    const sorted = clusters.map((c,i) => ({...c,id:String(i+1)})).sort((a,b) => b.count-a.count);
    const link = options => esc(hash({...p, page:null, browse:null, ...options}));
    const clusterList = sorted.map(c => `<a class="ai-cluster" href="${link({cluster:c.id})}"
        ${p.cluster === c.id ? 'aria-current="true"' : ""}>
        <span>${esc(c.terms.slice(0,3).join(" · "))}</span><b>${fmtNum(c.count)}</b>
        <i style="width:${100*c.count/sorted[0].count}%"></i></a>`).join("");
    const selected = clusters[Number(p.cluster)-1];
    const title = searching ? "相似论文" : selected ? "簇内论文" : "各簇代表论文";
    const error = result.error || (!total ? (p.paper_id ? "全库前十近邻中没有符合条件的论文，请清除簇筛选。" : "没有正相似度的结果，请调整检索词或主题簇。")
      : !current.length ? "页码超出结果范围，请返回首页。" : "");
    const heading = PS.ui.pageHeader({eyebrow:"AI Assistant", title:"AI 研读",
      subtitle:`共 ${fmtNum(byId.size)} 篇，已分簇 ${fmtNum(byId.size-unassigned)} 篇，未分簇 ${fmtNum(unassigned)} 篇。簇用于浏览主题，找相似论文时按全库 ${index.d} 维向量的余弦值排序。`});
    main.innerHTML = heading + `<div class="ai-work">
      <section class="card ai-form">
        <form><input aria-label="研究问题或术语" name="q" type="search" maxlength="200"
          placeholder="输入英文研究问题或术语" value="${esc(p.q || "")}">
          <button class="btn primary">${PS.icon("search",16)} 语义检索</button>
          <a class="btn" href="#/semantic">重置</a></form>
        <div class="ai-examples"><span>试试</span>${examples.map(q =>
          `<a href="${esc(hash({q}))}">${esc(q)}</a>`).join("")}
          <details><summary>检索与聚类方法</summary>
            <p>E6 主题按 arXiv 分类和预设短语标注。K-means 另按文本相似性聚类。标题计两次，摘要计一次。用 TF-IDF 和 ${index.d} 维 LSA 学习词语共现关系。文本查询最多显示 50 篇正分论文。以文找文使用原索引的 int8 向量，排除自身和零向量，按余弦降序取全库前十，并列按论文编号升序。簇筛选只过滤这十篇。分数不代表正确概率。贡献最大的查询词对该篇论文的相似度影响最大，原文可能没有这个词。</p>
            <p>K-means 在全库向量上分簇，柱长相对最大簇。标签取簇内平均权重超过全库均值最多的词。未分簇 ${fmtNum(unassigned)} 篇。簇编号仅在当前索引有效。</p>
            <p>主要支持英文。中文按以下词表替换，未识别内容、停用词和词表外词不参与排序。${Object.keys(glossary).join("、")}。</p>
          </details></div>
        ${p.q ? evaluationPanel(index.evaluation) : '<div class="ai-eval"><button class="btn small" id="load-eval">查看检索与聚类评估（加载语义索引）</button></div>'}
      </section>
      <div class="ai-columns">
        <details class="card ai-groups" ${p.browse || window.innerWidth > 760 ? "open" : ""}>
          <summary>主题簇 · ${clusters.length}</summary>
          <p class="muted">按篇数排序，条长以最大簇为准。主题间可能重叠，建议结合摘要和 arXiv 分类判断。</p>
          <a class="ai-all" href="${link({cluster:null})}">全部主题</a>${clusterList}</details>
        <section class="card ai-results">
          <div class="card-title-row"><h2 tabindex="-1">${title}${error ? "" : " · "+fmtNum(total)}</h2>
          <span class="muted">${p.paper_id ? "全库前十 · 余弦相似度" : p.q ? "查询相似度" : "与簇中心的相似度"}</span></div>
          ${selected ? `<p><a href="${link({cluster:null})}">${esc(selected.terms.join(" · "))} × 清除</a></p>` : ""}
          ${result.seed ? `<div class="ai-seed"><b>起始论文 · ${esc(result.seed.id)}</b>
            <p>${esc(result.seed.title)}</p>
            <div class="actions"><button class="btn small" data-pick="${esc(result.seed.id)}">加入对比</button>
              <button class="btn small" data-seed>查看摘要</button></div>
            <p>已排除自身。可跨簇匹配，筛选仅作用于前十篇。分数衡量标题和摘要的文本相似度，不能据此判断引用关系或论文质量。</p></div>` : ""}
          ${result.words?.length ? `<p class="ai-used">参与排序的词 · ${esc(result.words.join(" / "))}</p>` : ""}
          ${error ? `<p role="alert" class="note warn">${esc(error)} <a href="#/semantic">重新开始</a></p>` : ""}
          ${current.map(({paper, score, lead}, i) => `<article data-result="${esc(paper.id)}">
            ${!searching && !selected ? `<a class="ai-topic" href="${link({cluster:paper.cluster+1})}">${esc(clusters[paper.cluster].terms.slice(0,3).join(" · "))} · ${fmtNum(clusters[paper.cluster].count)} 篇 →</a>` : ""}
            <div class="ai-hit"><a href="${esc(PS.router.buildHash("discovery",{detail:paper.id}))}">${esc(paper.title)}</a>
            <strong>${score.toFixed(3)}</strong></div>
            <p>${esc(paper.id)}${lead ? `　贡献最大 · <b>${esc(lead)}</b>` : ""}${searching || selected ? "　簇代表词 · "+esc(clusters[paper.cluster].terms.join(" / ")) : ""}</p>
            <div class="actions"><button class="btn small" data-reading="${i}">抽取式摘要与原文</button>
              ${PS.neighbors?.actions(paper.id) || ""}</div>
            </article>`).join("")}
          ${total > size && !error ? `<nav class="actions" aria-label="结果分页">
            ${page>1 ? `<a class="btn small" href="${link({page:page-1})}">上一页</a>` : ""}
            ${page} / ${Math.ceil(total/size)}
            ${offset+size<total ? `<a class="btn small" href="${link({page:page+1})}">下一页</a>` : ""}</nav>` : ""}
        </section>
      </div></div>`;
    const evaluation=main.querySelector("#load-eval");
    if (evaluation) evaluation.onclick=async()=>{
      evaluation.disabled=true;
      try {
        const model=await load();
        if (PS.router.stale(token)) return;
        evaluation.parentElement.outerHTML=evaluationPanel(model.evaluation) || '<p>当前索引没有评估记录。</p>';
        const details=main.querySelector("details.ai-eval");
        if (details) { details.open=true; details.querySelector("summary").focus(); }
      } catch(err) { evaluation.disabled=false; PS.toast(err.message,"err"); }
    };
    if (result.seed) {
      const btn=main.querySelector("[data-seed]");
      btn.onclick=()=>PS.ui.openDetail(result.seed.id,btn);
    }
    if (p.browse && !searching && !selected) {
      const summary = main.querySelector(".ai-groups summary");
      summary.scrollIntoView({block:"center"});
      summary.focus({preventScroll:true});
    }
    if (p.cluster || searching || p.page) {
      const region=main.querySelector(".ai-results");
      region.querySelector("h2").focus({preventScroll:true});
      region.scrollIntoView({block:"start"});
    }
    PS.neighbors?.bind(main);
    const form = main.querySelector(".ai-form form");
    form.onsubmit = e => {
      e.preventDefault();
      location.hash = hash({q:form.elements.q.value.trim(), cluster:p.cluster});
    };
    main.querySelectorAll("[data-reading]").forEach(button => {
      button.onclick = () => PS.ui.openDetail(current[Number(button.dataset.reading)].paper.id, button);
    });
  };
})();
