/* 词元详情内的共现分析。每次打开仅请求一次，两月切换、排序和分页使用同一份证据。 */
(function () {
  "use strict";
  const PS = window.PS;
  const KW = PS.keywordChange;
  const {esc, fmtNum} = PS;
  const PAGE_SIZE = 10;
  const pct = value => value == null ? "无分母" : (value * 100).toFixed(1) + "%";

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
      fail("当前榜单没有其他候选词，请调整月份、范围或阈值。");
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
        <button type="button" class="btn small" id="pair-csv">导出全部词对 CSV</button>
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
      <p class="hint">条形图按所选指标展示最多七项。各月使用同一候选词表，每篇论文只计一次。定向采集、分页截断及词形拆分会影响结果，共现不能说明因果关系或全领域热度。</p>`;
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
