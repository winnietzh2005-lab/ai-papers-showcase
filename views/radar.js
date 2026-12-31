/* 首页只读取 overview_summary.radar。点击示例后才分页核对精确词元集合。 */
(function () {
  "use strict";
  const PS = window.PS;
  const {esc, fmtNum, keywordChange: KW} = PS;
  const tabs = {rising:"上升", falling:"下降", new:"前月零命中"};
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const error = "预览与当前快照不一致，请刷新页面后重试。";

  function validate(data, meta) {
    if (!data) return "当前快照没有热点预览，可使用论文检索或查看下方总览。";
    if (data.version !== 1 || !data.dataset_sha256 || data.dataset_sha256 !== meta.dataset?.sha256 ||
        data.tokenizer_version !== KW.TOKENIZER_VERSION || !meta.capabilities?.keyword_change ||
        !Array.isArray(data.months) || data.threshold !== 50 || !count(data.low_base)) return error;
    if (!data.months.length) return data.note || "没有可比较的相邻完整月，暂不计算变化。";
    const [a,b] = data.months;
    if (data.months.length !== 2 || data.months.some(m => !m || !PS.linkage.monthBounds(m.month) ||
        !count(m.total) || !m.total)) return "月份或全月分母缺失，暂不计算变化。";
    const next = new Date(a.month + "-01T00:00:00Z");
    next.setUTCMonth(next.getUTCMonth() + 1);
    const cutoff = new Date(data.generated_at);
    if (next.toISOString().slice(0,7) !== b.month || !Number.isFinite(+cutoff) ||
        b.month >= cutoff.toISOString().slice(0,7)) return error;
    for (const m of data.months) {
      if (![m.common,m.multimodal,m.reasoning].every(n => count(n) && n <= m.total) ||
          m.common > Math.min(m.multimodal,m.reasoning)) return error;
    }
    const seen = new Set();
    for (const key of Object.keys(tabs)) {
      const rows = data.boards?.[key];
      if (!Array.isArray(rows)) return error;
      for (const r of rows) {
        if (!r?.term || KW.normalizeTerm(r.term) !== r.term || seen.has(r.term) ||
            !count(r.prev_df) || !count(r.curr_df) || r.prev_df > a.total || r.curr_df > b.total ||
            r.prev_df + r.curr_df < data.threshold) return error;
        const row = KW.pairRow(r.term,r.prev_df,r.curr_df,a.total,b.total);
        if (!row.delta || (row.prev_zero ? "new" : row.delta > 0 ? "rising" : "falling") !== key) return error;
        seen.add(r.term);
      }
    }
    return null;
  }

  // 按实际的标题精确筛选取回分母，复核去重、月份和交集。失败时不展示部分结果。
  async function jointPapers(m, active) {
    const bounds = PS.linkage.monthBounds(m.month);
    const params = new URLSearchParams({term:"multimodal", kw_field:"title",
      date_from:bounds.from, date_to:bounds.to, page_size:"200", sort:"published_desc"});
    const seen = new Set(), common = [];
    for (let page = 1; seen.size < m.multimodal; page++) {
      if (!active()) return null;
      params.set("page", String(page));
      const data = await PS.api("/api/papers?" + params);
      if (data.total !== m.multimodal || !data.items?.length || data.page !== page) throw new Error(error);
      for (const paper of data.items) {
        const terms = KW.tokenizeText(paper.title);
        if (!paper.paper_id || seen.has(paper.paper_id) || !terms.includes("multimodal") ||
            paper.published_at?.slice(0,7) !== m.month) throw new Error(error);
        seen.add(paper.paper_id);
        if (terms.includes("reasoning")) common.push(paper);
      }
    }
    if (seen.size !== m.multimodal || common.length !== m.common) throw new Error(error);
    return common;
  }

  function mount(host, data, meta, route) {
    const state = PS.state.overview;
    const issue = validate(data, meta);
    host.innerHTML = `<form id="home-search" role="search">
        ${PS.icon("search",21)}
        <input type="search" name="q" aria-label="检索论文" maxlength="200" required pattern=".*\\S.*"
          placeholder="关键词、作者或编号">
        <button type="submit" class="btn primary">搜索</button>
      </form>
      ${issue ? `<p class="note neutral">${esc(issue)} <a href="#/analytics?view=keywords">关键词分析</a></p>` : ""}`;
    const form = host.querySelector("form");
    const input = form.elements.q;
    input.value = state.query || "";
    form.onsubmit = event => {
      event.preventDefault();
      const q = input.value.trim();
      if (!q) return input.focus();
      state.query = q;
      location.hash = PS.router.buildHash("discovery", {q, sort:"relevance"});
    };
    if (issue) return;

    const [a,b] = data.months;
    const range = a.month + ".." + b.month;
    const snapshot = {dataset_sha256:data.dataset_sha256, e6_run_dir:meta.provenance?.e6?.run_dir};
    const analysis = options => esc(PS.router.buildHash("analytics", {
      view:"keywords", kw_scope:"all", kw_field:"title", threshold:data.threshold, range, ...options,
    }));
    const pairLink = data.pair_available && snapshot.e6_run_dir
      ? analysis({term:"multimodal", neighbor:"reasoning", month:b.month, ...PS.linkage.snapshotParams(snapshot)})
      : null;
    const papers = (term,m,expect,radar) => esc(PS.router.buildHash("discovery", {
      ...KW.keywordDiscoveryParams({month:m.month, term, field:"title", threshold:data.threshold, range, expect, snapshot}), radar,
    }));
    const share = m => m.multimodal ? 100 * m.common / m.multimodal : null;
    const change = share(a) == null || share(b) == null ? "缺少 Multimodal 分母，无法比较占比。"
      : `共同命中篇数变化 ${KW.signedInt(b.common-a.common)} 篇，占比变化 ${KW.signedRate(share(b)-share(a))} 个百分点。`;
    const sample = m => `<div>
      <strong>${esc(m.month)}</strong>
      <span>${fmtNum(m.common)} / ${fmtNum(m.multimodal)}</span>
      <b>${share(m) == null ? "无分母" : KW.fmtRate(share(m))+"%"}</b>
      ${m.multimodal ? `<a href="${papers("multimodal",m,m.multimodal,"example")}" aria-label="${m.month} 标题含 Multimodal 的论文">查看分母</a>` : "<span>无命中</span>"}
      <button class="btn small" data-joint="${m.month}" ${!m.common ? "disabled" : ""}
        aria-controls="joint-list" aria-expanded="false">共同论文（${fmtNum(m.common)}）</button>
    </div>`;
    let tab = route.radar && route.radar !== "example" ? route.radar : "rising";
    host.insertAdjacentHTML("beforeend", `
      <details id="home-example" ${route.radar === "example" ? "open" : ""}>
        <summary><span>示例</span>标题含 Multimodal 的论文中，同时出现 Reasoning 的比例上升了吗？</summary>
        <div class="example-months">${sample(a)}${sample(b)}</div>
        <p>${change} 分母为当月标题含 Multimodal 的论文数。
          ${pairLink ? `<a id="home-pair" href="${pairLink}">核对双词共现与选题线索</a>` : ""}</p>
        <div id="joint-list" hidden></div>
      </details>
      <section class="card radar" aria-labelledby="radar-title">
        <div class="radar-head">
          <h2 id="radar-title">科研热点雷达</h2>
          <div class="segment" role="group" aria-label="变化方向">
            ${Object.entries(tabs).map(([key,label]) => `<button type="button" data-board="${key}">${label}</button>`).join("")}
          </div>
        </div>
        <p class="radar-intro">${a.month}（${fmtNum(a.total)} 篇）与 ${b.month}（${fmtNum(b.total)} 篇）按 UTC 发表月比较。
          仅统计标题，两月合计命中至少 ${data.threshold} 篇。</p>
        <div id="radar-rows" aria-live="polite"></div>
        <div class="radar-foot">
          <details><summary>统计方法</summary>
            <p>按快照生成时间与采样时间窗选最近两个连续完整月，排除已知缺口。每千篇命中数 = 当月命中篇数 ÷ 当月全部样本篇数 × 1,000。按后月减前月的未舍入差值排序，各方向最多显示 5 项。条长表示差值绝对值，相对本榜最大值。</p>
            <p>按论文编号去重，标题分词忽略大小写，重复词只计一次。${esc(data.tokenizer_version)} 保留连字符，例如 Reasoning-Augmented 不命中 Reasoning。上方示例独立计算，不参与选榜。</p>
            <p>前月命中 1 至 ${data.low_base-1} 篇标为低基数，零命中单列。门槛仅用于展示。定向样本受查询和截断影响，不能推断全领域热度或词语首次出现。</p>
          </details>
          <a href="${analysis()}">查看完整关键词分析</a>
        </div>
      </section>`);

    const example = host.querySelector("#home-example");
    const board = host.querySelector("#radar-rows");
    function draw() {
      host.querySelectorAll("[data-board]").forEach(btn => btn.setAttribute("aria-pressed", String(btn.dataset.board === tab)));
      const rows = data.boards[tab].map(r => KW.pairRow(r.term,r.prev_df,r.curr_df,a.total,b.total));
      const note = tab === "new" ? "<p>仅表示前月在样本中未命中，不能推断首次出现。</p>" : "";
      if (!rows.length) {
        board.innerHTML = note + `<p class="note neutral">两月合计达到 ${data.threshold} 篇的词中，没有符合“${tabs[tab]}”条件的词。</p>`;
        return;
      }
      const cell = (term,m,df,rate) => `<a href="${papers(term,m,df,tab)}"
        aria-label="${esc(term)} ${m.month} 每千篇 ${KW.fmtRate(rate)}，查看 ${df} 篇论文">
        <span>${KW.fmtRate(rate)}</span><small>${fmtNum(df)} 篇</small></a>`;
      board.innerHTML = note + `<div class="radar-line radar-labels">
        <span>标题词</span><span>${a.month}</span><span>${b.month}</span><span>每千篇变化</span></div>
        ${rows.map(r => `<div class="radar-line">
          <strong>${esc(r.term)}${r.prev_df > 0 && r.prev_df < data.low_base ? "<small>低基数</small>" : ""}</strong>
          ${cell(r.term,a,r.prev_df,r.prev_rate)}${cell(r.term,b,r.curr_df,r.curr_rate)}
          <div class="radar-delta"><i aria-hidden="true" style="width:${100*Math.abs(r.delta/rows[0].delta)}%"></i>
            <b>${KW.signedRate(r.delta)}</b></div>
        </div>`).join("")}
        <p class="radar-caption">蓝色数字为每千篇命中数，点击可查看对应论文。变化仅描述本样本。</p>`;
      board.dataset.direction = tab;
    }
    draw();
    function remember(key) {
      const {topic, metric, month} = PS.router.parseHash(location.hash).params;
      PS.router.setHash(PS.router.buildHash("overview", {topic, metric, month, radar:key}), {replace:true});
    }
    host.querySelectorAll("[data-board]").forEach(btn => {
      btn.onclick = () => {
        tab = btn.dataset.board;
        remember(tab);
        draw();
      };
    });
    host.addEventListener("click", event => {
      const link = event.target.closest("a");
      if (!link || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const key = example.contains(link) ? "example" : tab;
      state.radarBack = {key, href:link.hash, scroll:window.scrollY, tab, open:example.open,
        joint:link.hasAttribute("data-near") ? {...list.dataset} : null};
      remember(key);
    });
    const back = state.radarBack;
    state.radarBack = null;
    if (route.radar && back?.key === route.radar) {
      example.open = back.open;
      tab = back.tab;
      draw();
      const link = [...host.querySelectorAll("a")].find(el => el.hash === back.href);
      if (link) {
        window.scrollTo(0,back.scroll);
        link.focus({preventScroll:true});
      }
    }

    const list = host.querySelector("#joint-list");
    const buttons = [...example.querySelectorAll("[data-joint]")];
    let sequence = 0;
    buttons.forEach(button => {
      button.onclick = async (event, restore=null) => {
        const current = ++sequence;
        const active = () => current === sequence && host.isConnected;
        const hide = button.getAttribute("aria-expanded") === "true";
        buttons.forEach(btn => btn.setAttribute("aria-expanded", String(!hide && btn === button)));
        list.hidden = hide;
        if (hide) return;
        const m = data.months.find(item => item.month === button.dataset.joint);
        list.innerHTML = '<p role="status">正在核对论文编号和标题…</p>';
        try {
          const results = await jointPapers(m,active);
          if (!active()) return;
          const size = 5;
          function page(start) {
            list.dataset.month=m.month;
            list.dataset.start=String(start);
            list.innerHTML = `<h3 tabindex="-1">${m.month} 共同论文 · ${start+1}–${Math.min(start+size,results.length)} / ${results.length}</h3>
              ${results.slice(start,start+size).map(p => `<button class="joint-paper" data-paper="${esc(p.paper_id)}">
                <span>${esc(p.paper_id)}</span> ${esc(p.title)}</button>
                <div class="actions">${PS.neighbors?.actions(p.paper_id) || ""}</div>`).join("")}
              <div class="actions">
                <button class="btn small" data-step="-1" ${start === 0 ? "disabled" : ""}>上一页</button>
                <button class="btn small" data-step="1" ${start+size >= results.length ? "disabled" : ""}>下一页</button>
              </div>`;
            list.querySelectorAll("[data-paper]").forEach(btn => {
              btn.onclick = () => PS.ui.openDetail(btn.dataset.paper,btn);
            });
            list.querySelectorAll("[data-step]").forEach(btn => {
              btn.onclick = () => page(start + size * Number(btn.dataset.step));
            });
            list.querySelector("h3").focus();
            PS.neighbors?.bind(list);
          }
          const start = Number(restore?.joint?.start);
          page(start > 0 && start < results.length ? start : 0);
          if (restore) {
            const link = [...list.querySelectorAll("[data-near]")].find(el=>el.hash===restore.href);
            if (link) { link.focus({preventScroll:true}); window.scrollTo(0,restore.scroll); }
          }
        } catch (err) {
          if (!active()) return;
          button.setAttribute("aria-expanded","false");
          list.innerHTML = `<p role="alert">未能核对共同论文。${esc(err.message)} 可再次点击共同论文重试。</p>`;
        }
      };
    });
    if (route.radar === "example" && back?.joint) {
      const button=buttons.find(b=>b.dataset.joint===back.joint.month);
      if (button) button.onclick(null,back);
    }
  }
  PS.radar = {mount, validate, jointPapers};
})();
