/* 词元详情内的共现分析。每次打开仅请求一次，两月切换、排序和分页使用同一份证据。 */
(function () {
  "use strict";
  const PS = window.PS;
  const KW = PS.keywordChange;
  const {esc, fmtNum} = PS;
  const PAGE_SIZE = 10;
  const pct = value => value == null ? "无分母" : (value * 100).toFixed(1) + "%";

  // 查询交集决定起点。全库近邻仅供扩读，不把它们加入交集。
  const questions = [
    ["研究任务", (a,b) => `在涉及 ${a} 的研究中，作者如何定义 ${b}？相似论文研究的是同一任务吗？`],
    ["方法对照", (a,b) => `研究 ${a} 与 ${b} 时，起点论文与相似论文中的方法各依赖哪些输入？能否固定输入再比较？`],
    ["评价指标", (a,b) => `比较 ${a} 与 ${b} 相关结果时，各篇使用的数据集、基线和指标是否可比？`],
  ];

  function mountLead(root, base, month, pair) {
    const {query:q, dataset, snapshot} = base;
    const broaden = '请扩大检索，换一个月份或候选词，或前往<a href="#/discovery">论文探索</a>查单个词。';
    if (!pair.common) {
      root.innerHTML = `<h3>选题线索</h3><p>没有共同论文可作证据。${broaden}</p>`;
      return;
    }
    const ids = [...pair.ids].sort();
    const query = [month+" UTC", KW.scopeLabel(base,q.scope), KW.fieldLabel(q.field),
      pair.center+" × "+pair.neighbor, fmtNum(pair.common)+" 篇共同命中"].join(" · ");
    root.innerHTML = `<h3>选题线索</h3>
      <p>${esc(query)}</p>
      <div class="pair-tools">
        <label class="control">起点论文（编号升序）<select id="lead-seed">${ids.map(id=>
          `<option>${esc(id)}</option>`).join("")}</select></label>
        <label class="control">问题模板<select id="lead-angle">${questions.map(([label])=>
          `<option>${label}</option>`).join("")}</select></label>
        <button class="btn primary" type="button" id="lead-start">生成阅读起点</button>
      </div>
      <div id="lead-result"></div>`;
    const seed = root.querySelector("#lead-seed"), angle = root.querySelector("#lead-angle");
    const result = root.querySelector("#lead-result"), start = root.querySelector("#lead-start");
    const question = () => questions[angle.selectedIndex][1](pair.center,pair.neighbor);
    const paperRow = (paper, label) => `<article><b>${esc(label)}</b>
      <button class="joint-paper" type="button" data-lead-id="${esc(paper.id)}"><span>${esc(paper.id)}</span>${esc(paper.title)}</button>
      <div class="actions">${PS.neighbors.actions(paper.id)}</div></article>`;
    let sequence = 0;
    async function generate(focus) {
      const id = seed.value, request = ++sequence;
      const active = () => request === sequence && root.isConnected;
      result.innerHTML = '<p role="status">正在核对起点论文与相似论文…</p>';
      try {
        if (dataset.sha256 !== PS.meta?.dataset?.sha256 || snapshot.tokenizer_version !== KW.TOKENIZER_VERSION)
          throw Error("快照或分词版本有变化，请刷新榜单。");
        const {seed:paper, current} = await PS.neighbors.browse({paper_id:id},0,2);
        if (!active()) return;
        if (paper.id !== id || !ids.includes(id)) throw Error("论文编号与交集不符。");
        if (!current.length) {
          result.innerHTML = `<p role="status">没有相似论文可对照。${broaden}</p>`;
          return;
        }
        result.innerHTML = `<div class="lead-question" tabindex="-1"><b>待验证问题</b><p aria-live="polite"></p></div>
          ${paperRow(paper,"证据论文 · 双词命中")}
          ${current.map(({paper:p,score},i)=>paperRow(p,
            `相似论文 ${i+1} · 余弦 ${score.toFixed(4)} · ${ids.includes(p.id)?"也在交集内":"交集外扩读"}`)).join("")}
          <p class="hint">关键词按 ${esc(snapshot.tokenizer_version)} 匹配，保留连字符，每篇计一次。相似论文选自全快照 128 维 LSA 余弦近邻前两篇，不限月份。问题来自固定模板，共现和相似度不能证明研究空白。点击标题核对作者摘要，或加入对比定位原句。</p>
          <a class="link" href="#/pipeline">查看历史合并与 E4 对照 →</a>`;
        result.querySelector(".lead-question p").textContent = question();
        result.querySelectorAll("[data-lead-id]").forEach(btn=>{
          btn.onclick = () => PS.ui.openDetail(btn.dataset.leadId,btn);
        });
        PS.neighbors.bind(result);
        if (focus) result.querySelector(".lead-question").focus();
      } catch (err) {
        if (!active()) return;
        result.innerHTML = `<p role="alert">无法核对相似论文，未生成问题。${esc(err.message)} 可重新生成或换一篇起点论文。${broaden}</p>`;
      }
    }
    start.onclick = () => generate(true);
    seed.onchange = () => { if (sequence) generate(false); };
    angle.onchange = () => {
      const prompt = result.querySelector(".lead-question p");
      if (prompt) prompt.textContent = question();
    };
    root.addEventListener("click",event=>{
      if (event.target.closest("a") && result.querySelector(".lead-question")) history.replaceState({...history.state,
        lead:{hash:location.hash, id:seed.value, angle:angle.selectedIndex}}, "");
    });
    const back = history.state?.lead;
    if (back?.hash === location.hash && ids.includes(back.id) && questions[back.angle]) {
      seed.value = back.id;
      angle.selectedIndex = back.angle;
      generate(false);
    }
  }

  PS.openCooccurrence = async function (host, base, url, source) {
    const q = base.query;
    const snap = base.snapshot.snap;
    const run = base.snapshot.e6_run_dir || "";
    const center = q.term;
    let month = source?.month || q.curr;
    let sort = source?.pair_sort || "common";
    let neighbor = source?.neighbor;
    let page = 0;
    let evidence;
    const candidates = KW.pairCandidates(base).map(row => row.term);
    const fail = reason => {
      host.innerHTML = `<p class="note warn" role="alert">${esc(reason)}</p>
        <button type="button" class="btn small" id="pair-load">按当前榜单重新分析</button>`;
    };
    if (source && (source.snap !== snap || (source.run || "") !== run || !source.month ||
        ![q.prev, q.curr].includes(month) || !candidates.includes(neighbor) || neighbor === center)) {
      fail("链接中的快照、月份或候选词与当前榜单不一致，未加载历史词对。");
      host.scrollIntoView({block: "center"});
      return;
    }
    if (!candidates.some(t => t !== center)) {
      fail("当前榜单没有其他候选词，请扩大检索，调整月份、范围或阈值。");
      return;
    }
    host.innerHTML = '<p role="status">正在核对各词元命中的论文编号…</p>';
    if (source) host.scrollIntoView({block: "center"});
    try {
      const data = await PS.api(url + "&cooccurrence=true");
      if (!host.isConnected) return;
      evidence = KW.pairEvidence(base, data);
    } catch (err) {
      if (host.isConnected) fail(err.message);
      return;
    }

    function link(a, b) {
      return PS.router.buildHash("analytics", {
        view: "keywords", term: a, neighbor: b, kw_scope: q.scope, kw_field: q.field,
        threshold: q.threshold, range: q.range, month, snap, run, pair_sort: sort,
      });
    }
    function render(focusId) {
      const rows = KW.pairRanking(evidence.get(month), center, sort);
      const pair = rows.find(row => row.neighbor === neighbor) || rows[0];
      neighbor = pair.neighbor;
      PS.router.setHash(link(center, neighbor), {replace: true});
      const maximum = rows[0][sort] || 1;
      const metric = r => sort === "common" ? fmtNum(r.common) : pct(r.jaccard);
      const bars = rows.filter(r => r.common > 0).slice(0, 7).map(r =>
        `<button type="button" class="pair-bar" aria-pressed="${neighbor === r.neighbor}" data-pair="${esc(r.neighbor)}">
          <span>${esc(r.neighbor)}</span><span class="pair-track" aria-hidden="true"><i style="width:${100 * r[sort] / maximum}%"></i></span>
          <strong>${metric(r)}</strong></button>`).join("");
      const other = [...evidence.keys()].find(m => m !== month);
      const compare = other && KW.cooccurrencePair(evidence.get(other), center, neighbor);
      const first = page * PAGE_SIZE;
      const pages = Math.ceil(pair.common / PAGE_SIZE);
      const ids = pair.ids.slice(first, first + PAGE_SIZE).map(id =>
        `<button type="button" class="btn small" data-pair-paper="${esc(id)}" aria-label="论文详情 ${esc(id)}">${esc(id)}</button>`).join("");
      const options = rows.map(r =>
        `<option value="${esc(r.neighbor)}" ${neighbor === r.neighbor ? "selected" : ""}>${esc(r.neighbor)} · ${metric(r)}</option>`).join("");
      const stat = (label, value) => `<div><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
      host.innerHTML = `<div class="pair-head">
        <div><h3>与 ${esc(center)} 共同出现的词</h3>
          <p class="muted">${esc(KW.scopeLabel(base, q.scope))} · ${esc(KW.fieldLabel(q.field))} · 当前榜单内 ${rows.length} 个其他词</p></div>
        <div class="pair-tools"><button type="button" class="btn small" id="lead-jump">查看选题线索 ↓</button>
          <button type="button" class="btn small" id="pair-csv">导出全部词对 CSV</button></div>
      </div>
      <div class="pair-columns">
        <div>
          <div class="pair-tools">
            <label class="control">发布月<select id="pair-month">${[...evidence.keys()].map(m =>
              `<option value="${esc(m)}" ${month === m ? "selected" : ""}>${esc(KW.monthLabel(m))}</option>`).join("")}</select></label>
            <label class="control">排序<select id="pair-sort">
              <option value="common">共同篇数</option><option value="jaccard" ${sort === "jaccard" ? "selected" : ""}>Jaccard 相似度</option>
            </select></label>
          </div>
          <div class="pair-bars" role="group" aria-label="有共现的前七项">${bars || '<p class="muted">当月没有共同命中的论文。</p>'}</div>
          <label class="control">全部候选词（含零共现）<select id="pair-neighbor">${options}</select></label>
        </div>
        <div class="pair-info">
          <div class="pair-head"><strong>${esc(center)} × ${esc(neighbor)}</strong>
            ${candidates.includes(center) ? `<a class="btn small" href="${esc(link(neighbor, center))}">交换中心词</a>` : ""}
          </div>
          <div aria-live="polite">
            <dl class="pair-stats">
              ${stat("共同命中", fmtNum(pair.common) + " 篇")}
              ${stat("去重并集", fmtNum(pair.union) + " 篇")}
              ${stat(center + " 中的占比", pct(pair.centerShare))}
              ${stat(neighbor + " 中的占比", pct(pair.neighborShare))}
            </dl>
            <p>${esc(center)} 命中 ${fmtNum(pair.centerCount)} 篇，${esc(neighbor)} 命中 ${fmtNum(pair.neighborCount)} 篇。
              Jaccard（交集 ÷ 并集）为 ${pct(pair.jaccard)}。</p>
            ${compare ? `<p class="muted">对照月 ${esc(other)} 共同 ${fmtNum(compare.common)} 篇，去重 ${fmtNum(compare.union)} 篇，Jaccard ${pct(compare.jaccard)}。</p>` : ""}
          </div>
          ${pair.common ? `<details id="pair-list"><summary>查看共同论文（${fmtNum(pair.common)} 篇）</summary>
            <div class="pair-ids">${ids}</div>
            ${pages > 1 ? `<div class="pair-head"><button class="btn small" type="button" id="pair-prev" ${page === 0 ? "disabled" : ""}>上一页</button>
              <span role="status">第 ${page + 1} / ${pages} 页</span>
              <button class="btn small" type="button" id="pair-next" ${page + 1 === pages ? "disabled" : ""}>下一页</button></div>` : ""}
          </details>` : '<p class="muted">这两个词当月共同命中 0 篇。</p>'}
        </div>
      </div>
      <p class="hint">条形图按所选指标展示最多七项。各月使用同一候选词表，每篇论文只计一次。定向采集、分页截断及词形拆分会影响结果，共现不能说明因果关系或全领域热度。</p>
      <section id="pair-lead" aria-label="选题线索" tabindex="-1"></section>`;
      mountLead(host.querySelector("#pair-lead"), base, month, pair);
      if (focusId) host.querySelector(focusId)?.focus({preventScroll: true});
    }

    host.onchange = event => {
      const input = event.target;
      if (input.id === "pair-month") month = input.value;
      else if (input.id === "pair-sort") sort = input.value;
      else if (input.id === "pair-neighbor") neighbor = input.value;
      else return;
      page = 0;
      render("#" + input.id);
    };
    host.onclick = event => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.dataset.pair) {
        neighbor = button.dataset.pair;
        page = 0;
        render('[data-pair="' + neighbor + '"]');
      } else if (button.dataset.pairPaper) {
        PS.ui.openDetail(button.dataset.pairPaper, button);
      } else if (button.id === "pair-prev" || button.id === "pair-next") {
        page += button.id === "pair-prev" ? -1 : 1;
        render();
        const list = host.querySelector("#pair-list");
        list.open = true;
        const nextFocus = list.querySelector("#" + button.id + ":enabled") || list.querySelector("summary");
        nextFocus.focus({preventScroll: true});
      } else if (button.id === "lead-jump") {
        const section = host.querySelector("#pair-lead");
        section.focus({preventScroll:true});
        section.scrollIntoView({block:"start"});
      } else if (button.id === "pair-csv") {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([KW.pairCsv(base, evidence, sort)], {type: "text/csv;charset=utf-8"}));
        a.download = "PaperScope-cooccurrence-" + center + ".csv";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }
    };
    render();
  };
})();
