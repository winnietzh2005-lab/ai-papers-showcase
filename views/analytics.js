/* PaperScope · Analytics 科研分析（Phase 1.1 + Phase 2B-1 + Phase 2B-2）。
 * 页内导航（URL view 参数，保留前进/后退与状态恢复）：
 * - view=cross（默认）：主题构成与交叉分析（Phase 2B-1，原功能与入口保持不变）；
 * - view=keywords：关键词变化（Phase 2B-2：月份 / 范围 / 字段 / 阈值、关键词文档频次 DF、
 *   每千篇标准化、升降榜、手动查词、E6 短语追踪、查看命中论文联动与 UTF-8 BOM CSV）；
 * - view=stats：原有统计（E6 主题分布 / 时间趋势 / 关键词 Top-k）。
 * 长口径说明移入「数据与方法」折叠区；快照状态、异常与样本限制保持可见。
 * 全部数据来自真实接口 / 静态构建产物；所有数字来自接口，不硬编码验收样例数字。
 */
(function () {
  "use strict";
  const PS = window.PS;
  const { esc, fmtNum, shortDate, parseCount } = PS;
  const {
    parseSeries, cell, computePartialPeriods, isMultiYear, periodAxisLabel, periodFullLabel,
  } = PS.caliber;

  // 知识河流「光之河」离线渲染（scripts/knowledge_river，Blender 出图）。
  // 仅作为绘图不可用时的候选。必须另行核对绑定的快照和六组计数。
  const RIVER_ART_MONTHS = new Set(["2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
  const RIVER_ART_WIDTHS = [800, 1600];

  const DEFAULT_LIMITS = [
    "样本为定向检索采集的 arXiv 论文（按 UTC 发布月统计，每篇论文每月只计一次）；受检索式与截断影响，不能推断全领域热度变化。",
    "每千篇命中数 = 1000 × DF ÷ 当月该范围内去重论文总数；分母随范围（全样本 / 分类 / 关键词组）改变。",
    "比较范围默认最近两个连续、非边界（非部分月）且分母有效的发布月；缺少有效相邻月时显示单月统计。",
    "阈值（两月合计 DF ≥ 阈值）仅作展示门槛，不是统计显著性标准。",
  ];

  PS.views = PS.views || {};
  PS.views.analytics = async function renderAnalytics(main, token) {
    const meta = await PS.loadMeta();
    const route = PS.router.currentRoute ? PS.router.currentRoute() : { params: {}, issues: [] };
    const rp = (route && route.params) || {};
    const routeIssues = (route && Array.isArray(route.issues)) ? route.issues : [];
    const view = rp.view === "time" ? "time" : rp.view === "keywords" ? "keywords" : (rp.view === "stats" ? "stats" : "cross");

    let e6 = null;
    let cross = null;
    let crossError = null;
    let kwRes = null;
    const e6Promise = (view === "keywords")
      ? Promise.resolve(null)
      : PS.api("/api/analysis/e6").catch((err) => {
        if (err && err.status === 404) return null;
        throw err;
      });
    const crossPromise = (view === "cross" || view === "time")
      ? PS.api("/api/analysis/topic-cross")
        .then((data) => ({ ok: true, data }))
        .catch((err) => ({ ok: false, error: err }))
      : Promise.resolve(null);
    const kwPromise = (view === "keywords" || view === "time")
      ? PS.api(keywordApiUrl(view === "time" ? {} : rp))
        .then((data) => ({ ok: true, data }))
        .catch((err) => ({ ok: false, error: err }))
      : Promise.resolve(null);
    const results = await Promise.all([e6Promise, crossPromise, kwPromise]);
    if (PS.router.stale(token)) return;
    e6 = results[0];
    if (results[1]) { cross = results[1].ok ? results[1].data : null; crossError = results[1].ok ? null : results[1].error; }
    kwRes = results[2];
    const kwPayload = kwRes && kwRes.ok ? kwRes.data : null;

    if (view !== "time" && view !== "keywords" && !e6 && !cross) {
      main.innerHTML = `${PS.ui.pageHeader({
        eyebrow: "研究工作台 · ANALYTICS",
        title: "科研分析",
        subtitle: "基于 E6 真实运行输出的主题分布、时间趋势与关键词分析，不在前端重算实验指标。",
        chips: [PS.ui.snapshotChip(), PS.ui.chip("E6 运行：不可用")],
        caliber: "口径：E6 主题为多标签独立计数，占比分母为 E6 记录总数；趋势仅覆盖数据实际发布时间窗口。",
      })}
      <div class="note neutral">E6 尚未运行、最新运行未成功或缺少产物文件，暂无可展示的分析结果。可前往 <a href="#/experiments">实验中心</a> 查看已有实验记录，或在项目本机运行 <code>python -m ai_papers experiments e6</code>。</div>`;
      return;
    }

    /* 共享解析：E6 主题分布 / 趋势（view=stats 与 cross 的来源说明使用） */
    const dist = e6 ? (e6.topic_distribution || {}) : {};
    const total = e6 ? parseCount(dist.record_count) : null;
    const entries = e6 ? Object.entries(dist.topics || {})
      .map(([k, v]) => ({ key: k, count: v ? parseCount(v.count) : null }))
      .filter((e) => e.count != null && e.count > 0)
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)) : [];
    const m = e6 ? (dist.multiplicity || {}) : {};
    const prov = e6 ? (e6.provenance || (meta && meta.provenance && meta.provenance.e6) || null) : null;
    const provState = e6 ? ((prov && prov.state) || "unverified") : "unavailable";
    const e6TopK = e6 ? (Number(e6.keywords && e6.keywords.top_k) || 20) : 20;
    const topKOptions = [10, 20, 30, 50].filter((k) => k <= e6TopK);
    if (!topKOptions.length) topKOptions.push(e6TopK);
    if (!topKOptions.includes(PS.state.keywords.top_k)) {
      PS.state.keywords.top_k = topKOptions[topKOptions.length - 1] || e6TopK;
    }
    const win = e6 ? (dist.data_window || {}) : {};
    const provNote = !e6
      ? (view === "cross" ? `<div class="note neutral"><strong>E6 运行产物不可用：</strong>主题分布、时间趋势与关键词分析暂不可用；以下主题构成与交叉分析按当前数据集与主题规则计算。</div>` : "")
      : provState === "mismatch"
        ? `<div class="note warn"><strong>历史快照：</strong>E6 运行于数据集摘要 <code>${esc(String(prov.e6_clean_file_sha256 || "").slice(0, 12))}…</code>，与当前数据集不一致；以下主题分布/趋势/关键词仅代表该 E6 历史快照。</div>`
        : provState === "unverified"
          ? `<div class="note neutral"><strong>来源未核验：</strong>E6 metadata 未提供可与当前数据集比对的数据摘要，以下结果按未核验快照展示。</div>`
          : "";

    /* 页头 chips：跟随当前视图的数据来源 */
    let headerChips;
    if (view === "keywords" && kwPayload) {
      const snap = kwPayload.snapshot || {};
      const kp = kwPayload.e6 || {};
      headerChips = [
        PS.ui.snapshotChip(),
        PS.ui.chip(`E6 运行：<code>${esc(snap.e6_run_dir || kp.run_dir || "不可用")}</code>`),
        PS.ui.provenanceBadge(kp),
      ];
    } else if (e6) {
      headerChips = [PS.ui.snapshotChip(), PS.ui.chip(`E6 运行：<code>${esc(e6.run_dir)}</code>`), PS.ui.provenanceBadge(prov || { state: provState })];
    } else {
      headerChips = [PS.ui.snapshotChip(), PS.ui.chip("E6 运行：不可用")];
    }

    const monthly = parseSeries(e6 ? (e6.monthly_trends || []) : [], "month");
    const yearly = parseSeries(e6 ? (e6.yearly_trends || []) : [], "year");
    const monthlyPartial = computePartialPeriods(monthly.periods, win, "month", (meta && meta.coverage) || null);
    const yearlyPartial = computePartialPeriods(yearly.periods, win, "year");

    function heatTable() {
      const topics = monthly.topics.filter(t => t !== "all");
      const periods = monthly.periods.filter(p => /^\d{4}-(0[1-9]|1[0-2])$/.test(p));
      if (!topics.length || !periods.length) return '<p class="muted">暂无可用的 E6 月度主题数据。</p>';
      const rows = topics.map(topic => {
        const cells = periods.map(month => {
          const {count, share, growth, reason} = PS.caliber.monthlyHeat(monthly, monthlyPartial, month, topic);
          const text = growth == null ? reason : (growth > 0 ? "+" : "") + (growth * 100).toFixed(1) + "%";
          const shade = share == null ? "" : `style="background-color:color-mix(in srgb, var(--analytics) ${4 + 28 * share}%, var(--surface))"`;
          return `<td ${shade} data-month="${esc(month)}">
            <strong>${share == null ? "—" : (share * 100).toFixed(1) + "%"}</strong>
            <span>${count == null ? "缺数" : fmtNum(count) + " 篇"}</span>
            <span>${growth == null ? "环比 — · " : "环比 "}${esc(text)}</span></td>`;
        }).join("");
        return `<tr data-topic="${esc(topic)}"><th scope="row">${esc(PS.topicLabel(topic))}<small>${esc(topic)}</small></th>${cells}</tr>`;
      }).join("");
      return `<div class="table-wrap" tabindex="0" aria-label="月度主题热力图，可横向滚动">
        <table class="monthly-heat"><thead><tr><th scope="col">主题</th>
          ${periods.map(m => `<th scope="col">${esc(m)}${monthlyPartial.partial[m] ? " *" : ""}</th>`).join("")}
        </tr></thead><tbody>${rows}</tbody></table></div>`;
    }

    const statsHtml = `
      <div class="grid cols-2">
        <section class="card chart-card" aria-labelledby="an-topics-title">
          <div class="card-title-row"><div><h2 id="an-topics-title">主题分布</h2><p class="card-sub">多主题独立计数，计数与占比使用同一分母（E6 记录总数${total != null ? ` ${fmtNum(total)} 条` : ""}）</p></div></div>
          <div id="an-topics" class="chart" role="img" aria-label="E6 主题分布横向条形图"></div>
        </section>
        <section class="card" aria-labelledby="an-rules-title">
          <div class="card-title-row"><div><h2 id="an-rules-title">主题归属口径</h2><p class="card-sub">arXiv 分类与生成式 AI 关键词组是两类不同口径</p></div></div>
          <div class="table-wrap"><table class="facts">
            <tbody>
              <tr><th scope="row">记录总数</th><td>${fmtNum(total)}</td></tr>
              <tr><th scope="row">单主题论文</th><td>${fmtNum(parseCount(m.single_topic_records))}</td></tr>
              <tr><th scope="row">多主题论文（≥2）</th><td>${fmtNum(parseCount(m.multi_topic_records))}</td></tr>
              <tr><th scope="row">未命中任何主题</th><td>${fmtNum(parseCount(m.no_topic_records))}（分类号在四类之外，属预期）</td></tr>
              <tr><th scope="row">数据时间窗口</th><td>${esc(shortDate(win.min_published_at))} – ${esc(shortDate(win.max_published_at))}</td></tr>
            </tbody>
          </table></div>
          <p class="hint">分类主题按 <code>categories</code> 命中分类号（cs.LG / cs.CL / cs.AI / cs.CV）；<code>genai_keywords</code> 按标题 / 摘要命中 “generative AI / large language model / diffusion model”（大小写无关）。趋势结论仅对该时间窗口有效；采集窗口与发布时间分布混在一起时已在报告中区分。</p>
        </section>
      </div>
      <section class="card chart-card" style="margin-top:18px" aria-labelledby="an-trend-title">
        <div class="card-title-row">
          <div><h2 id="an-trend-title">时间趋势</h2><p class="card-sub">主题记录数按实际发布月 / 年；缺失值处折线断开、真零保留；首尾部分期以 * 标注，悬停查看覆盖范围</p></div>
          <div class="trend-controls">
            <div class="segment" role="group" aria-label="时间粒度">
              <button type="button" data-gran="monthly" aria-pressed="${PS.state.trend.granularity === "monthly"}">月度</button>
              <button type="button" data-gran="yearly" aria-pressed="${PS.state.trend.granularity === "yearly"}">年度</button>
            </div>
            <label class="check"><input type="checkbox" id="an-all" ${PS.state.trend.include_all ? "checked" : ""}> 含全量柱（all，右轴）</label>
          </div>
        </div>
        <div id="an-trend-note" class="note neutral" hidden></div>
        <div id="an-trend" class="chart" role="img" aria-label="E6 主题时间趋势图"></div>
        <p class="chart-foot" id="an-trend-foot"></p>
      </section>
      <section class="card chart-card" id="an-heat" aria-labelledby="an-heat-title">
        <div class="card-title-row"><div><h2 id="an-heat-title">月度主题热力图与篇数环比</h2>
          <p class="card-sub">紫色越浓，主题篇数占当月样本的比例越高。主题可重叠，各行占比无需相加。</p></div></div>
        ${view === "stats" ? heatTable() : ""}
        <p class="chart-foot">环比 =（当月篇数 − 上月篇数）÷ 上月篇数。只比较相邻完整月，* 标注部分月或覆盖未知的边界月。数据来自 E6 月度表，仅反映定向样本。</p>
      </section>
      <section class="card chart-card" style="margin-top:18px" aria-labelledby="an-kw-title">
        <div class="card-title-row">
          <div><h2 id="an-kw-title">关键词 Top-k（两口径对照）</h2><p class="card-sub">切换口径或 Top-k 只重绘图表</p></div>
          <div class="trend-controls">
            <label class="control control-inline">口径
              <select id="an-kw-scope">
                <option value="title_plus_abstract" ${PS.state.keywords.scope === "title_plus_abstract" ? "selected" : ""}>标题+摘要</option>
                <option value="title" ${PS.state.keywords.scope === "title" ? "selected" : ""}>仅标题</option>
              </select>
            </label>
            <label class="control control-inline">Top-k
              <select id="an-kw-topk">${topKOptions.map((k) => `<option value="${k}" ${PS.state.keywords.top_k === k ? "selected" : ""}>${k}</option>`).join("")}</select>
            </label>
          </div>
        </div>
        <div id="an-keywords" class="chart" role="img" aria-label="E6 关键词 Top-k 横向条形图"></div>
        <p class="chart-foot">数据来自 E6 运行输出（Top-${esc(e6TopK)}）：自实现“非字母数字切分 + 停用词表”分词（不做词干化）；同一篇论文中重复出现的词会重复计数；两口径并列仅作方法对照。来源：<code>keywords_topk.json</code>。</p>
      </section>`;

    const tabBtn = (key, label) => `<button type="button" role="tab" id="an-tab-${key}" data-an-view="${key}" aria-controls="an-panel-${key}" aria-selected="${view === key ? "true" : "false"}" tabindex="${view === key ? "0" : "-1"}">${label}</button>`;

    main.innerHTML = `
      ${PS.ui.pageHeader({
        eyebrow: "研究工作台 · ANALYTICS",
        title: "科研分析",
        subtitle: view === "time" ? "拖动月份滑块，选择主题或连线，查看共同命中的论文。" : "围绕定向采集样本的研究主题与关键词变化：主题构成与交叉、关键词升降与命中论文追溯、原有 E6 统计。",
        chips: headerChips,
        caliber: view === "time" ? "按 UTC 发布月统计。主题可重叠，每个主题内按论文编号去重。覆盖不完整的月份只供单月查看。" : "口径：知识河流每篇一次 · 交叉矩阵按主题多标签独立计数（占比之和可超过 100%）· 时间按 <code>published_at</code> 的 UTC 发布月 · 缺失值不补 0、真零保留 · 关键词升降按文档频次 DF 与每千篇标准化（完整口径与样本限制见页面底部「数据与方法」）",
      })}
      <nav class="an-tabs" role="tablist" aria-label="科研分析页内导航">
        ${tabBtn("cross", "主题交叉")}
        ${tabBtn("time", "科研时光机")}
        ${tabBtn("stats", "原有统计")}
        ${tabBtn("keywords", "关键词变化")}
      </nav>
      <div class="an-panels">
        <section id="an-panel-cross" role="tabpanel" aria-labelledby="an-tab-cross" ${view !== "cross" ? "hidden" : ""}>
          ${view === "cross" ? `${provNote}<section class="card tx-section" id="tx-section" aria-label="主题构成与交叉分析"></section>` : ""}
        </section>
        <section id="an-panel-time" role="tabpanel" aria-labelledby="an-tab-time" ${view !== "time" ? "hidden" : ""}></section>
        <section id="an-panel-stats" role="tabpanel" aria-labelledby="an-tab-stats" ${view !== "stats" ? "hidden" : ""}>
          ${view === "stats" ? `${provNote}${e6 ? statsHtml : `<div class="note neutral">E6 运行产物不可用，原有统计暂不可用。</div>`}` : ""}
        </section>
        <section id="an-panel-keywords" role="tabpanel" aria-labelledby="an-tab-keywords" class="an-keywords-panel" ${view !== "keywords" ? "hidden" : ""}>
          ${view === "keywords" ? `<div id="kw-root"></div>` : ""}
        </section>
      </div>
      <details class="fold an-method" id="an-method">
        <summary>数据与方法（口径、来源与样本限制）</summary>
        <div class="fold-body">${methodHtml({ meta, e6, cross, kwPayload, prov, provState, win, rp, view })}</div>
      </details>`;

    /* ---------- 页内导航：点击 / 方向键切换页签（pushState + 原地重渲染，保留前进后退） ---------- */
    function switchView(nextView) {
      if (!["cross", "time", "stats", "keywords"].includes(nextView) || nextView === view) return;
      const st = PS.state.analytics || (PS.state.analytics = {});
      st.pendingTab = nextView;
      const hash = nextView === "cross" ? "#/analytics" : `#/analytics?view=${nextView}`;
      PS.router.setHash(hash, { replace: false });
      PS.router.refresh();
    }
    if (PS.state.analytics && PS.state.analytics.pendingTab === view) {
      PS.state.analytics.pendingTab = null;
      const btn = main.querySelector(`[data-an-view="${view}"]`);
      if (btn) { try { btn.focus({ preventScroll: true }); } catch (_) { btn.focus(); } }
    }
    const tablist = main.querySelector(".an-tabs");
    if (tablist) {
      const order = ["cross", "time", "stats", "keywords"];
      tablist.addEventListener("click", (event) => {
        const btn = event.target && event.target.closest ? event.target.closest("[data-an-view]") : null;
        if (btn) switchView(btn.dataset.anView);
      });
      tablist.addEventListener("keydown", (event) => {
        const btn = event.target && event.target.closest ? event.target.closest("[data-an-view]") : null;
        if (!btn) return;
        const idx = order.indexOf(btn.dataset.anView);
        let next = idx;
        if (event.key === "ArrowRight") next = (idx + 1) % order.length;
        else if (event.key === "ArrowLeft") next = (idx - 1 + order.length) % order.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = order.length - 1;
        else return;
        event.preventDefault();
        switchView(order[next]);
      });
    }

    /* =====================================================================
     * view=cross：主题构成与交叉分析（Phase 2B-1，保持不变）
     * ===================================================================== */
    function renderTopicCross(payload) {
      const txSection = document.getElementById("tx-section");
      if (!txSection) return;
      // 渲染图加载失败（资源缺失/断网）时还原占位色条，图框不空着；事件不冒泡，用捕获阶段。
      if (!txSection.dataset.riverArtBound) {
        txSection.dataset.riverArtBound = "1";
        txSection.addEventListener("error", (event) => {
          const img = event.target;
          if (!(img instanceof HTMLImageElement) || !img.classList.contains("river-art-img")) return;
          const fig = img.closest("figure.river-art");
          const bar = fig && fig.nextElementSibling;
          if (fig && bar && bar.classList.contains("river-bar-fallback")) {
            fig.hidden = true;
            bar.hidden = false;
          }
        }, true);
      }
      if (!payload) {
        const oldPkg = crossError && crossError.status === 404;
        txSection.innerHTML = `<div class="card-title-row"><div><h2 id="tx-title">主题构成与交叉分析</h2><p class="card-sub">主题构成、交叉矩阵与 Jaccard 交并比</p></div></div>
          <div class="note neutral">${oldPkg
            ? "当前静态快照为旧版构建包，不含主题构成与交叉分析数据（缺 topic_cross 能力）；主题分布、时间趋势与关键词分析仍按 E6 输出展示，组合筛选不可用，不会放宽为更大的未筛选集合。"
            : `主题构成与交叉分析数据加载失败：${esc((crossError && crossError.message) || "接口不可用")}。主题分布、时间趋势与关键词分析仍按 E6 输出展示。`}</div>`;
        return;
      }
      const TC = PS.topicCross;
      const groupKeys = (Array.isArray(payload.groups) && payload.groups.length) ? payload.groups.slice() : TC.DEFAULT_GROUPS;
      const state = TC.comparisonState(payload);
      const defaultTopicKey = TC.defaultTopic(payload, groupKeys);
      let urlNote = "";
      let topic = defaultTopicKey;
      if (rp.topic) {
        if (groupKeys.includes(rp.topic)) topic = rp.topic;
        else urlNote = `主题「${rp.topic}」不在当前主题组中，已使用默认主题。`;
      }
      const rangeRes = TC.resolveRange(state, rp.range);
      if (rangeRes.fallback) urlNote += ` 指定的比较范围不可用，已使用默认范围${rangeRes.value ? `（${rangeRes.value}）` : ""}。`;
      let matrix = rp.matrix === "jaccard" ? "jaccard" : "count";
      let cellSel = TC.parseCellParam(rp.cell, groupKeys);
      if (!cellSel) cellSel = TC.defaultCell(topic, groupKeys);
      const issueNotes = routeIssues.map((i) => PS.router.issueText ? PS.router.issueText(i) : `参数 ${i.param || ""} 无效，已忽略。`);
      if (issueNotes.length) urlNote += ` ${issueNotes.join(" ")}`;

      const tx = {
        topic, matrix, cellKey: cellSel.key, cellA: cellSel.a, cellB: cellSel.b,
        rangeValue: rangeRes.value, prev: rangeRes.prev, curr: rangeRes.curr, single: rangeRes.single,
        routeFrom: rp.from === "discovery",
      };
      let currEntry = tx.curr ? state.byMonth.get(tx.curr) || null : null;
      let prevEntry = tx.prev ? state.byMonth.get(tx.prev) || null : null;
      const multiYear = isMultiYear(state.months);
      const snap = payload.snapshot || {};
      const rule = payload.rule || {};
      const e6State = (payload.e6 && payload.e6.state) || snap.e6_state || "unavailable";

      if (!state.entries.length || !tx.curr) {
        txSection.innerHTML = `<div class="card-title-row"><div><h2 id="tx-title">主题构成与交叉分析</h2><p class="card-sub">主题构成、交叉矩阵与 Jaccard 交并比</p></div></div>
          <div class="note neutral">${esc(state.singleNote || "暂无可用的主题交叉数据。")}</div>`;
        return;
      }

      const river = TC.river(payload);
      let riverMonth = tx.curr;
      const colors = (river.labels || []).map((_, i) => `var(--river-${i + 1})`);

      // 各月独立归一化。只连接同一合格窗口内的月截面，不推断论文迁移。
      function riverWindow(run) {
        const height = 140, step = 96, width = (run.length - 1) * step;
        const base = run.map(() => height);
        const bands = colors.map((color, i) => {
          const lower = base.map((y, j) => `${j * step},${y}`);
          const upper = run.map((r, j) => {
            base[j] -= height * r.counts[i] / r.all;
            return `${j * step},${base[j]}`;
          });
          return `<polygon fill="${color}" points="${lower.concat(upper.reverse()).join(" ")}"/>`;
        });
        return `<div class="table-wrap" tabindex="0" aria-label="连续月构成，可横向滚动">
          <svg role="img" aria-label="各月分类占比，分组顺序与下方明细从下向上对应" width="100%" style="min-width:${width + 84}px" viewBox="-42 0 ${width + 84} 168">
          ${bands.join("")}${run.map((r,j) => `<text x="${j * step}" y="160" font-size="13" text-anchor="middle" fill="currentColor">${esc(r.month)}</text>`).join("")}</svg>
          <table><caption>逐月篇数 · 各月总高度为 100%</caption><thead><tr><th>分组</th>${run.map(r => `<th>${esc(r.month)}</th>`).join("")}</tr></thead>
          <tbody>${[...river.labels,"合计"].map((label,i) => `<tr><th>${esc(label)}</th>${run.map(r => `<td>${fmtNum(r.counts[i] ?? r.all)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
      }

      async function riverArt(row) {
        if (!RIVER_ART_MONTHS.has(row.month)) return "";
        const response = await fetch("assets/river/binding.json", {cache:"no-cache"});
        if (!response.ok) return "";
        const binding = await response.json();
        const counts = binding.counts?.[row.month];
        if (!snap.dataset_sha256 || binding.dataset !== snap.dataset_sha256 ||
            !Array.isArray(counts) || counts.length !== 6 || !counts.every((n,i) => n === row.counts[i])) return "";
        const srcset = theme => RIVER_ART_WIDTHS.map(w => `assets/river/river-${row.month}-${theme}-${w}.webp ${w}w`).join(", ");
        const lanes = row.counts.filter(Boolean).length === 5 ? "五股" : "六股";
        const alt = `知识河流 · ${row.month}，${lanes}主题水流并流，每股宽度与下方图例的占比对应。`;
        const img = (theme, cls) => `<img class="river-art-img ${cls}" src="assets/river/river-${row.month}-${theme}-1600.webp" srcset="${srcset(theme)}" sizes="(max-width: 900px) 100vw, 1100px" width="1600" height="720" alt="${esc(alt)}" decoding="async">`;
        return `<figure class="river-art">${img("light", "river-art-light")}${img("dark", "river-art-dark")}
          <figcaption>光之河 · ${lanes}并流，宽度表示该月占比。每 25 篇约 1 片纸页，光点和等高线为装饰，流向不代表时间或论文迁移。</figcaption></figure>`;
      }

      let disposeRiver;
      PS.router.onCleanup(() => disposeRiver?.());
      function drawRiver() {
        disposeRiver?.();
        const host = txSection.querySelector("#river-detail");
        const row = river.rows.find(r => r.month === riverMonth);
        if (host && row?.counts) disposeRiver = PS.mountRiver(host, row, river.labels, snap.dataset_sha256, riverArt);
      }
      function riverDetail() {
        const row = river.rows.find(r => r.month === riverMonth);
        if (!row?.counts) return '<p class="note warn">组合计数或月总量未通过核对，该月不绘图。</p>';
        const shares = row.counts.map(n => 100 * n / row.all);
        return `<div class="river-meta"><strong>${esc(row.month)} · 去重 ${fmtNum(row.all)} 篇</strong>
          <details><summary>${esc(row.coverage?.includes("渠道覆盖不完整") ? "渠道覆盖不完整" : "覆盖与日期口径")} · 查看详情</summary>
          <p>${esc(row.coverage || "覆盖未核实")}</p></details></div>
          <div class="river-bar" aria-hidden="true">${shares.map((v,i) => `<span style="width:${v}%;background:${colors[i]}"></span>`).join("")}</div>
          <div class="river-field"><div class="river-canvas" hidden><canvas role="img"></canvas></div>
          <ul class="river-key"></ul></div>
          <div class="river-actions"></div><div class="river-results" aria-live="polite"></div>`;
      }

      function riverHtml() {
        if (river.error) return `<p class="note warn">${esc(river.error)}</p>`;
        return `<article class="card tx-river" aria-labelledby="river-title">
          <div class="card-title-row"><h3 id="river-title">知识河流 · 分类构成</h3>
          <label class="control control-inline">单月核对<select id="river-month">${river.rows.map(r => `<option ${r.month === riverMonth ? "selected" : ""}>${esc(r.month)}</option>`).join("")}</select></label></div>
          <div id="river-detail">${riverDetail()}</div>
          <p class="hint">每篇只计一次。仅看机器学习（LG）、计算语言学（CL）、人工智能（AI）、计算机视觉（CV）。命中至少两类归入多分类，未命中归入四类之外。关键词不参与分组。下方矩阵允许重叠。</p>
          <p class="card-sub">${river.windows.length} 个可比窗口 · 需连续至少三个月覆盖完整且相邻月获准比较。${river.windows.length ? "色带表示各月样本占比，不能据此推断论文迁移。" : "仅展示单月样本，不判断跨月变化。"}</p>
          ${river.windows.map(riverWindow).join("")}</article>`;
      }

      function bindingHtml() {
        const cats = (rule.categories || []).join("、");
        const phrases = (rule.keyword_phrases || []).join(" / ");
        const sourceLabel = rule.source === "e6" ? "E6 运行规则" : "默认回退规则（无可用 E6 规则）";
        let note;
        if (e6State === "mismatch") {
          note = `<div class="note warn" id="tx-prov"><strong>E6 当前为历史快照：</strong>${esc((payload.e6 && payload.e6.label) || "E6 运行于另一数据集摘要")}。本页主题构成与交叉分析按当前数据集（<code>${esc(String(snap.dataset_sha256 || "").slice(0, 12))}…</code>）与当前主题规则重新计算，不引用历史快照计数；进入论文探索的链接在列表页按当前证据核对。</div>`;
        } else if (e6State === "unverified") {
          note = `<div class="note neutral" id="tx-prov"><strong>E6 来源未核验：</strong>${esc((payload.e6 && payload.e6.label) || "E6 metadata 缺少可比对的数据集摘要")}。本页按当前数据集与同一主题规则计算；进入论文探索的链接在列表页按当前证据核对。</div>`;
        } else if (e6State === "unavailable") {
          note = `<div class="note neutral" id="tx-prov"><strong>E6 运行产物不可用：</strong>本页按当前数据集与${rule.source === "e6" ? "最近成功 E6 的" : "默认"}主题规则计算；进入论文探索的链接在列表页按当前证据核对。</div>`;
        } else {
          note = `<div class="note neutral" id="tx-prov"><span class="badge ok">来源已核验</span> 主题规则与当前 E6 运行（<code>${esc(snap.e6_run_dir || "—")}</code>）同口径。</div>`;
        }
        return `${note}<p class="tx-source muted">结果绑定：数据集 <code>${esc(snap.snap || "")}…</code>（<code>${esc(String(snap.dataset_sha256 || "").slice(0, 16))}…</code>，${fmtNum(payload.dataset && payload.dataset.record_count)} 条）· E6 运行 <code>${esc(snap.e6_run_dir || "—")}</code> · 主题规则 ${esc(sourceLabel)}（运行 <code>${esc(rule.run_dir || "—")}</code>）· 分类 ${esc(cats)} · 关键词 ${esc(phrases)} · 匹配字段 ${esc(rule.keyword_match_field || "标题 + 摘要")}</p>`;
      }

      function rangeOptionsHtml() {
        if (state.options.length) {
          return state.options.map((o) => `<option value="${esc(o.value)}" ${o.value === tx.rangeValue ? "selected" : ""}>${esc(TC.monthLabel(o.prev))} → ${esc(TC.monthLabel(o.curr))}</option>`).join("");
        }
        return tx.curr ? `<option value="${esc(tx.curr)}" selected>${esc(TC.monthLabel(tx.curr))}（单月）</option>` : "";
      }
      function topicTabsHtml() {
        return groupKeys.map((key) => {
          const on = key === tx.topic;
          return `<button type="button" data-tx-topic="${esc(key)}" aria-pressed="${on ? "true" : "false"}" title="${esc(TC.fullName(key))}">${esc(TC.labelOf(key))}（${esc(TC.abbrOf(key))}）</button>`;
        }).join("");
      }
      function linkFor(scope, expectCount, cellOverride) {
        if (expectCount == null) return null;
        const params = PS.linkage.analyticsDiscoveryParams({
          month: tx.curr, scope, cell: cellOverride || tcCell(tx.cellA, tx.cellB),
          returnCell: tx.cellKey,
          topic: tx.topic, range: tx.single ? tx.curr : tx.rangeValue, matrix: tx.matrix,
          expect: expectCount, partial: !!(state.partialInfo.partial[tx.curr]),
          snapshot: { dataset_sha256: snap.dataset_sha256, e6_run_dir: snap.e6_run_dir },
        });
        return params ? PS.router.buildHash("discovery", params) : null;
      }
      function tcCell(a, b) { return TC.cellKey(a, b, groupKeys); }
      function linkAnchor(scope, href, text, title, attrs) {
        if (!href) return `<span class="btn small" aria-disabled="true" title="暂无可跳转计数">${esc(text)}</span>`;
        return `<a class="btn small" data-tx-link="${esc(scope)}" href="${esc(href)}" title="${esc(title)}" aria-label="${esc(title)}"${attrs || ""}>${esc(text)}</a>`;
      }

      function barsHtml(comp) {
        const items = [];
        if (comp.hasPrev) items.push({ month: comp.prevMonth, side: comp.prev });
        items.push({ month: comp.currMonth, side: comp.curr });
        const maxTotal = Math.max(
          comp.hasPrev && comp.prev.total != null ? comp.prev.total : 0,
          comp.curr.total != null ? comp.curr.total : 0
        );
        const scale = maxTotal > 0 ? maxTotal : 1;
        return items.map(({ month, side }) => {
          const label = multiYear ? month : TC.monthShort(month);
          const total = side.total;
          const only = side.only;
          const multi = side.multi;
          let barHtml;
          let aria;
          if (total == null || total <= 0 || only == null || multi == null) {
            barHtml = `<div class="tx-bar-empty">暂无数据</div>`;
            aria = `${TC.monthLabel(month)} ${comp.label} 暂无命中`;
          } else {
            const wTotal = (total / scale * 100).toFixed(2);
            const wOnly = (only / total * 100).toFixed(2);
            const wMulti = (multi / total * 100).toFixed(2);
            aria = `${TC.monthLabel(month)} ${comp.label} 命中 ${fmtNum(total)} 篇：仅命中该组 ${fmtNum(only)} 篇，同时命中其他组 ${fmtNum(multi)} 篇`;
            barHtml = `<div class="tx-bar" style="width:${wTotal}%" role="img" aria-label="${esc(aria)}"><span class="tx-bar-single" style="width:${wOnly}%"></span><span class="tx-bar-multi" style="width:${wMulti}%"></span></div>`;
          }
          return `<div class="tx-line"><span class="tx-line-label">${esc(label)}</span><div class="tx-line-track">${barHtml}</div><span class="tx-line-num">${total == null ? "暂无数据" : fmtNum(total)}</span></div>`;
        }).join("");
      }
      function composeTableHtml(comp) {
        const hasPrev = comp.hasPrev;
        const pLabel = hasPrev ? periodAxisLabel(comp.prevMonth, "month", state.partialInfo.partial[comp.prevMonth], multiYear) : "";
        const cLabel = periodAxisLabel(comp.currMonth, "month", state.partialInfo.partial[comp.currMonth], multiYear);
        const row = (name, prevVal, currVal, diff, basis, prevRatio, currRatio, ppText, ppTitle) => {
          const cellsHtml = [];
          cellsHtml.push(`<th scope="row">${esc(name)}</th>`);
          if (hasPrev) cellsHtml.push(`<td>${prevVal == null ? "暂无数据" : fmtNum(prevVal)}</td>`);
          cellsHtml.push(`<td>${currVal == null ? "暂无数据" : fmtNum(currVal)}</td>`);
          if (hasPrev) cellsHtml.push(`<td class="tx-diff ${diff > 0 ? "up" : diff < 0 ? "down" : ""}">${diff == null ? "—" : TC.signed(diff)}</td>`);
          cellsHtml.push(`<td class="tx-basis">${esc(basis)}</td>`);
          if (hasPrev) cellsHtml.push(`<td>${esc(prevRatio)}</td>`);
          cellsHtml.push(`<td>${esc(currRatio)}</td>`);
          if (hasPrev) cellsHtml.push(`<td>${esc(ppText)}${ppTitle ? ` <span class="muted tx-pp-note">${esc(ppTitle)}</span>` : ""}</td>`);
          return `<tr>${cellsHtml.join("")}</tr>`;
        };
        const pct = (n, d) => TC.pctText(n, d, 1);
        const pp = (v) => (v == null ? "暂无数据" : TC.signedPP(v));
        const rows = [
          row("仅命中该组", hasPrev ? comp.prev.only : null, comp.curr.only, hasPrev ? comp.diffs.only : null, "占该组",
            pct(comp.prev.only, comp.prev.total), pct(comp.curr.only, comp.curr.total), pp(comp.pp.onlyShare), ""),
          row("同时命中其他组", hasPrev ? comp.prev.multi : null, comp.curr.multi, hasPrev ? comp.diffs.multi : null, "占该组",
            pct(comp.prev.multi, comp.prev.total), pct(comp.curr.multi, comp.curr.total), pp(comp.pp.multiShare), ""),
          row("该组合计", hasPrev ? comp.prev.total : null, comp.curr.total, hasPrev ? comp.diffs.total : null, "占当月样本",
            pct(comp.prev.total, comp.prev.all), pct(comp.curr.total, comp.curr.all), pp(comp.pp.sampleShare), ""),
          row("全部样本", hasPrev ? comp.prev.all : null, comp.curr.all, hasPrev && comp.prev.all != null && comp.curr.all != null ? comp.curr.all - comp.prev.all : null, "占当月样本",
            comp.prev.all != null && comp.prev.all > 0 ? "100.0%" : "暂无数据",
            comp.curr.all != null && comp.curr.all > 0 ? "100.0%" : "暂无数据",
            hasPrev ? "—" : "", ""),
        ].join("");
        const heads = [
          `<th scope="col">分组</th>`,
          hasPrev ? `<th scope="col">${esc(pLabel)}</th>` : "",
          `<th scope="col">${esc(cLabel)}</th>`,
          hasPrev ? `<th scope="col">篇数差</th>` : "",
          `<th scope="col">比例口径</th>`,
          hasPrev ? `<th scope="col">${esc(pLabel)} 比例</th>` : "",
          `<th scope="col">${esc(cLabel)} 比例</th>`,
          hasPrev ? `<th scope="col">百分点差</th>` : "",
        ].join("");
        return `<div class="table-wrap kw-scroll-wrap" tabindex="0" aria-label="主题构成明细表，可横向滚动"><table class="tx-compose-table" id="tx-compose-table">
          <caption class="sr-only">主题构成两期数值、篇数差、比例与百分点差；占比按未舍入值计算差值。</caption>
          <thead><tr>${heads}</tr></thead><tbody>${rows}</tbody></table></div><p class="kw-scroll-hint">表格可横向滚动；首列固定。</p>`;
      }

      function composeHtml(comp) {
        const hasPrev = comp.hasPrev;
        const shareLine = hasPrev
          ? `占当月样本 ${TC.pctText(comp.prev.total, comp.prev.all)} → ${TC.pctText(comp.curr.total, comp.curr.all)}`
          : `占当月样本 ${TC.pctText(comp.curr.total, comp.curr.all)}`;
        const story = TC.insightText(comp);
        const diagCell = tcCell(tx.topic, tx.topic);
        const groupLinks = [
          linkAnchor("group", linkFor("group", comp.curr.total, diagCell), `查看该组全部（${comp.curr.total == null ? "暂无数据" : fmtNum(comp.curr.total) + " 篇"}）`,
            `${TC.monthLabel(tx.curr)} ${TC.fullName(tx.topic)} 全部命中 ${comp.curr.total == null ? "暂无数据" : fmtNum(comp.curr.total) + " 篇"} — 进入论文探索`),
          linkAnchor("only", linkFor("only", comp.curr.only, diagCell), `仅命中该组（${comp.curr.only == null ? "暂无数据" : fmtNum(comp.curr.only) + " 篇"}）`,
            `${TC.monthLabel(tx.curr)} 仅命中 ${TC.fullName(tx.topic)}（五组内）${comp.curr.only == null ? "暂无数据" : fmtNum(comp.curr.only) + " 篇"} — 进入论文探索`),
          linkAnchor("multi", linkFor("multi", comp.curr.multi, diagCell), `该组且至少命中其他一组（${comp.curr.multi == null ? "暂无数据" : fmtNum(comp.curr.multi) + " 篇"}）`,
            `${TC.monthLabel(tx.curr)} ${TC.fullName(tx.topic)} 且至少命中其他一组（五组内）${comp.curr.multi == null ? "暂无数据" : fmtNum(comp.curr.multi) + " 篇"} — 进入论文探索`),
        ].join("");
        return `<article class="card tx-compose" aria-labelledby="tx-compose-title">
          <div class="card-title-row">
            <div><h3 id="tx-compose-title">${esc(TC.labelOf(tx.topic))} · 命中构成</h3><p class="card-sub">“只命中该组”仅限这里的五组；同一篇可命中多组</p></div>
            <span class="muted" id="tx-share">${esc(shareLine)}</span>
          </div>
          <div class="tx-compose-grid">
            <div class="tx-bars-wrap">
              <div class="legend tx-legend"><span><i class="tx-swatch-single"></i>只命中该组</span><span><i class="tx-swatch-multi"></i>同时命中其他组</span></div>
              <div id="tx-bars" class="tx-bars">${barsHtml(comp)}</div>
              <p class="hint">两条堆叠条使用同一尺度（两个月该组合计的最大值），便于直接比较长度；条内两段分别为仅命中该组与同时命中其他组。</p>
            </div>
            ${composeTableHtml(comp)}
          </div>
          <div id="tx-story" aria-live="polite" class="call tx-story">${esc(story)}</div>
          <div class="tx-actions" id="tx-compose-links" aria-label="查看对应论文（${esc(TC.monthLabel(tx.curr))}）">${groupLinks}</div>
        </article>`;
      }

      function pairPanelHtml() {
        const d = TC.pairDetail(prevEntry, currEntry, tx.cellA, tx.cellB, groupKeys, tx.prev, tx.curr);
        const title = d.isDiagonal ? TC.fullName(d.a) : `${TC.fullName(d.a)} × ${TC.fullName(d.b)}`;
        const big = d.both == null ? "暂无数据" : `${fmtNum(d.both)} 篇`;
        let line = "";
        if (d.both == null) line = "暂无数值。";
        else if (tx.prev == null || d.prevBoth == null) line = tx.single ? "单月视图：无上月对比。" : "上月对比暂无数据。";
        else line = `${TC.monthShort(tx.prev)} ${fmtNum(d.prevBoth)} 篇 → ${TC.monthShort(tx.curr)} ${fmtNum(d.both)} 篇（${TC.signed(d.diff)}）`;
        const unionText = d.union == null ? "暂无数据" : `${fmtNum(d.union)} 篇`;
        const prevUnionText = tx.prev == null || d.prevUnion == null ? "—" : `${fmtNum(d.prevUnion)} 篇`;
        const shareAText = d.shareA == null || d.aTotal == null ? "暂无数据" : `${TC.pctText(d.both, d.aTotal)}（前月 ${TC.pctText(d.prevBoth, d.prevATotal)}）`;
        const shareBText = d.shareB == null || d.bTotal == null ? "暂无数据" : `${TC.pctText(d.both, d.bTotal)}（前月 ${TC.pctText(d.prevBoth, d.prevBTotal)}）`;
        const jacText = TC.jaccardText(d.pairCurr);
        const prevJacText = tx.prev == null ? "—" : TC.jaccardText(d.pairPrev);
        const scaleText = d.isDiagonal
          ? `${fmtNum(d.aTotal)} 篇`
          : `${fmtNum(d.aTotal)} 篇 · ${fmtNum(d.bTotal)} 篇`;
        const desc = d.isDiagonal
          ? `对角线显示该组全部命中篇数（本月 ${fmtNum(d.aTotal)} 篇，占当月样本 ${TC.pctText(d.aTotal, currEntry ? currEntry.all : null)}）。选择非对角线方格比较两组。`
          : `占${TC.labelOf(d.a)}的 <b>${TC.pctText(d.both, d.aTotal)}</b>，占${TC.labelOf(d.b)}的 <b>${TC.pctText(d.both, d.bTotal)}</b>。两组共涉及 ${unionText}不同论文（并集），交并比为 ${jacText}${tx.prev == null ? "" : `，上月为 ${prevJacText}`}。`;
        let link = null;
        if (d.isDiagonal) {
          link = linkAnchor("pair", linkFor("group", d.both, tcCell(d.a, d.a)), `查看该组论文（本月 ${d.both == null ? "暂无数据" : fmtNum(d.both) + " 篇"}）`,
            `${TC.monthLabel(tx.curr)} ${TC.fullName(d.a)} 全部命中 ${d.both == null ? "暂无数据" : fmtNum(d.both) + " 篇"} — 进入论文探索`);
        } else {
          link = linkAnchor("pair", linkFor("pair", d.both, tcCell(d.a, d.b)), `查看交集论文（本月 ${d.both == null ? "暂无数据" : fmtNum(d.both) + " 篇"}）`,
            `${TC.monthLabel(tx.curr)} ${TC.fullName(d.a)} 与 ${TC.fullName(d.b)} 同时命中 ${d.both == null ? "暂无数据" : fmtNum(d.both) + " 篇"} — 进入论文探索`);
        }
        return `<div class="tx-pair-title">${esc(title)}</div>
          <div class="tx-pair-big">${esc(big)}</div>
          <div class="tx-pair-line">${esc(line)}</div>
          <div class="tx-sep"></div>
          <dl class="tx-pair-list">
            <div><dt>本月（${esc(TC.monthShort(tx.curr))}）</dt><dd>${d.both == null ? "暂无数据" : fmtNum(d.both) + " 篇"}</dd></div>
            <div><dt>前月${tx.prev ? `（${esc(TC.monthShort(tx.prev))}）` : ""}</dt><dd>${tx.prev == null || d.prevBoth == null ? "—" : fmtNum(d.prevBoth) + " 篇"}</dd></div>
            <div><dt>两组规模（本月）</dt><dd>${esc(scaleText)}</dd></div>
            <div><dt>交集</dt><dd>${d.both == null ? "暂无数据" : fmtNum(d.both) + " 篇"}</dd></div>
            <div><dt>并集</dt><dd>${esc(unionText)}（前月 ${esc(prevUnionText)}）</dd></div>
            <div><dt>占各组比例</dt><dd>${d.isDiagonal ? `占当月样本 ${esc(TC.pctText(d.aTotal, currEntry ? currEntry.all : null))}` : `占 ${esc(TC.labelOf(d.a))} ${esc(shareAText)}；占 ${esc(TC.labelOf(d.b))} ${esc(shareBText)}`}</dd></div>
            <div><dt>交并比 Jaccard</dt><dd>${esc(jacText)}（前月 ${esc(prevJacText)}）</dd></div>
          </dl>
          <p class="tx-pair-desc">${desc}</p>
          <div class="tx-pair-actions">${link}</div>`;
      }

      function matrixHtml(model) {
        const selI = groupKeys.indexOf(tx.cellA);
        const selJ = groupKeys.indexOf(tx.cellB);
        const heads = model.groups.map((key) => `<th scope="col" title="${esc(TC.fullName(key))}"><span class="tx-abbr">${esc(TC.abbrOf(key))}</span><span class="sr-only">${esc(TC.fullName(key))}</span></th>`).join("");
        const body = model.groups.map((rowKey, i) => {
          const cells = model.groups.map((colKey, j) => {
            const c = model.cells[i * model.groups.length + j];
            const pair = TC.pairFor(currEntry, rowKey, colKey, groupKeys);
            const aria = i === j
              ? `${TC.fullName(rowKey)}：${TC.monthLabel(tx.curr)} 命中 ${c.both == null ? "暂无数据" : fmtNum(c.both) + " 篇"}，交并比 ${TC.jaccardText(pair)}（对角线，该组自身）`
              : `${TC.fullName(rowKey)} 与 ${TC.fullName(colKey)}：${TC.monthLabel(tx.curr)} 共同命中 ${c.both == null ? "暂无数据" : fmtNum(c.both) + " 篇"}，并集 ${c.union == null ? "暂无数据" : fmtNum(c.union) + " 篇"}，交并比 ${TC.jaccardText(pair)}`;
            const pressed = i === selI && j === selJ;
            return `<td><button type="button" class="tx-cell" data-tx-cell="${i}:${j}" data-a="${esc(rowKey)}" data-b="${esc(colKey)}" aria-pressed="${pressed ? "true" : "false"}" aria-label="${esc(aria)}" title="${esc(aria)}" style="--intensity:${(100 * c.q).toFixed(1)}%">${esc(c.valueText)}</button></td>`;
          }).join("");
          const kindTag = TC.kindOf(rowKey) === "keywords" ? `<span class="tx-kind">关键词组</span>` : "";
          return `<tr><th scope="row" class="tx-row-head"><span class="tx-row-name">${esc(TC.labelOf(rowKey))}</span><span class="tx-row-code">${esc(rowKey)}</span>${kindTag}</th>${cells}</tr>`;
        }).join("");
        const keyLine = model.groups.map((k) => `${TC.abbrOf(k)}=${TC.fullName(k)}`).join(" · ");
        const swatches = [0, 25, 50, 75, 100].map((l) => `<span class="tx-swatch" style="--intensity:${l}%" aria-hidden="true"></span>`).join("");
        const scaleText = model.metric === "jaccard"
          ? "蓝色越浓，交集占并集的比例越高（0% → 100%，空并集为未知）"
          : `蓝色越浓，共同命中的篇数越多（0 → 最大 ${fmtNum(model.maxBoth)} 篇）`;
        return `<div class="tx-grid">
            <div class="tx-matrix-wrap">
              <table class="tx-matrix" id="tx-matrix" role="grid" aria-label="${esc(TC.monthLabel(tx.curr))} 主题交叉矩阵（5 组）">
                <thead><tr><th scope="col" class="tx-corner"><span class="sr-only">行 / 列主题组</span></th>${heads}</tr></thead>
                <tbody>${body}</tbody>
              </table>
              <p class="tx-key muted" id="tx-key">列简称：${esc(keyLine)}（Gen 为 E6 生成式 AI 关键词组，不是 arXiv 分类）。</p>
              <div class="tx-color-legend" id="tx-color-legend"><span class="tx-color-label">色阶：低</span>${swatches}<span class="tx-color-label">高</span><span class="tx-color-text">${esc(scaleText)}；格内数字为精确值，颜色仅作辅助。</span></div>
            </div>
            <aside class="box tx-pair" id="tx-pair" aria-live="polite">${pairPanelHtml()}</aside>
          </div>`;
      }

      // 与交叉矩阵复用同一月份的并集与交集。只绘制非零交集，保留零值与未知状态的区别。
      function networkPairs() {
        return groupKeys.flatMap((a,i)=>groupKeys.slice(i+1).map(b=>
          TC.pairDetail(prevEntry,currEntry,a,b,groupKeys,tx.prev,tx.curr)))
          .filter(d=>d.both>0).sort((a,b)=>b.both-a.both);
      }
      function networkHtml() {
        const pairs=networkPairs();
        const active=pairs.find(d=>TC.cellKey(d.a,d.b,groupKeys)===tx.cellKey);
        const d=active || TC.pairDetail(prevEntry,currEntry,tx.cellA,tx.cellB,groupKeys,tx.prev,tx.curr);
        const labels=d.isDiagonal?TC.labelOf(d.a):TC.labelOf(d.a)+" × "+TC.labelOf(d.b);
        const path=linkFor(d.isDiagonal?"group":"pair",d.both,tcCell(d.a,d.b));
        return `<article class="card net-card">
          <div class="card-title-row"><div><h3>${esc(TC.monthLabel(tx.curr))} · 主题关联网络</h3>
          <p class="card-sub">节点大小表示主题篇数，连线粗细表示共同命中篇数。位置固定，不表示相似度。选择节点或连线查看论文。</p></div></div>
          <div class="net-layout"><div id="tx-network" role="img" aria-label="五组主题及其交集。右侧列表可用键盘选择关系。"></div>
          <div class="net-side"><div class="net-current"><small>已选 · ${esc(labels)}</small>
          <strong>${d.both==null?"未知":fmtNum(d.both)+" 篇"}</strong>
          ${d.isDiagonal?"":`<span>交并比 ${esc(TC.jaccardText(d.pairCurr))}</span>`}
          <div>${linkAnchor("network",path,"查看对应论文","按当前选择进入论文探索")}</div></div>
          <div class="net-list">${pairs.map(row=>`<button type="button" data-net-a="${esc(row.a)}" data-net-b="${esc(row.b)}"
             aria-pressed="${row===active}" title="${esc(TC.fullName(row.a)+" × "+TC.fullName(row.b))}">
             ${esc(TC.abbrOf(row.a))} × ${esc(TC.abbrOf(row.b))}<b>${fmtNum(row.both)}</b></button>`).join("") || "当月没有可展示的非零交集。"}</div>
          <small>Gen 为生成式 AI 短语组。共同命中不代表论文互相引用。</small></div></div></article>`;
      }
      function drawNetwork() {
        const instance=PS.charts.chart("tx-network", drawNetwork);
        if (!instance) return;
        const totals=groupKeys.map(k=>TC.pairDetail(null,currEntry,k,k,groupKeys,null,tx.curr).both);
        const max=Math.max(1,...totals);
        const pairs=networkPairs();
        const nodes=groupKeys.map((key,i)=>{
          const angle=-Math.PI/2+2*Math.PI*i/groupKeys.length;
          const selected=key===tx.cellA || key===tx.cellB;
          return {id:key,name:TC.abbrOf(key),value:totals[i],x:Math.round(100*Math.cos(angle)),y:Math.round(100*Math.sin(angle)),
            symbolSize:30+28*Math.sqrt((totals[i]||0)/max),
            itemStyle:{color:PS.topicColor(key),borderColor:selected?PS.PALETTE.text:PS.PALETTE.paper,borderWidth:selected?5:2}};
        });
        const links=pairs.map(d=>{
          const selected=TC.cellKey(d.a,d.b,groupKeys)===tx.cellKey;
          return {source:d.a,target:d.b,value:d.both,lineStyle:{
            color:selected?PS.PALETTE.blue:PS.PALETTE.edge,opacity:selected?1:0.58,width:1+7*d.both/pairs[0].both}};
        });
        const edgeTitle=r=>TC.labelOf(r.source)+" × "+TC.labelOf(r.target);
        instance.setOption({animation:false,tooltip:{...PS.charts.baseOption().tooltip,trigger:"item",renderMode:"richText",
          formatter:p=>(p.dataType==="edge"?edgeTitle(p.data):TC.labelOf(p.data.id))+" · "+(p.data.value==null?"未知":fmtNum(p.data.value)+" 篇")},
          series:[{type:"graph",layout:"none",left:36,right:36,top:44,bottom:44,roam:false,
            data:nodes,links,label:{show:true,color:PS.PALETTE.onFill,fontWeight:700},
            emphasis:{focus:"adjacency",lineStyle:{opacity:1,color:PS.PALETTE.blue}}}]});
        instance.off("click");
        instance.on("click",p=>{
          const {source,target,id}=p.data;
          selectCell(source||id,target||id,false);
        });
      }
      function innerHtml() {
        const comp = TC.compositionStats(prevEntry, currEntry, tx.topic, tx.curr, tx.prev);
        const model = TC.matrixModel(currEntry, tx.matrix, groupKeys);
        return `
          <div class="card-title-row">
            <div><h2 id="tx-title">主题构成与交叉分析</h2><p class="card-sub">${esc(TC.monthLabel(tx.curr))}${tx.prev ? ` ← ${esc(TC.monthLabel(tx.prev))}` : " · 单月"} · 五组主题（4 个 arXiv 分类 + E6 生成式 AI 关键词组）· 按 UTC 发布月</p></div>
            <label class="control control-inline">比较范围
              <select id="tx-range" aria-label="比较月份">${rangeOptionsHtml()}</select>
            </label>
          </div>
          <p class="tx-range-note muted" id="tx-range-note">${esc(`共 ${fmtNum(payload.dataset && payload.dataset.record_count)} 篇定向采集的 arXiv 论文 · 按 UTC 发布月统计。${state.verified ? "覆盖已核验（渠道覆盖 + 日期口径审计）。" : "覆盖未核实（未附覆盖审计清单，仅按首尾时间窗口判断）。"}${state.coverageNote}${state.singleNote ? " " + state.singleNote : ""} 时间窗口完整仍不代表全量采集。`)}</p>
          ${urlNote ? `<div class="note warn" id="tx-url-note" role="alert">${esc(urlNote.trim())}</div>` : `<div class="note warn" id="tx-url-note" role="alert" hidden></div>`}
          ${bindingHtml()}
          ${riverHtml()}
          <div id="tx-topics" class="tx-topics" role="group" aria-label="分析主题">${topicTabsHtml()}</div>
          ${networkHtml()}
          ${composeHtml(comp)}
          <article class="card tx-matrix-card" aria-labelledby="tx-matrix-title">
            <div class="card-title-row">
              <div><h3 id="tx-matrix-title">${esc(TC.monthLabel(tx.curr))} · 主题交叉矩阵</h3><p class="card-sub">选择方格查看两组重叠，合格月对可与上月比较；对角线为该组自身篇数</p></div>
              <div class="tx-matrix-controls">
                <div class="segment" role="group" aria-label="矩阵指标">
                  <button type="button" data-tx-metric="count" aria-pressed="${tx.matrix === "count" ? "true" : "false"}">共同命中篇数</button>
                  <button type="button" data-tx-metric="jaccard" aria-pressed="${tx.matrix === "jaccard" ? "true" : "false"}">交并比 Jaccard</button>
                </div>
                <button type="button" class="btn small" id="tx-csv">${PS.icon("download", 16)} 导出交叉分析 CSV</button>
              </div>
            </div>
            ${matrixHtml(model)}
          </article>`;
      }

      function syncCrossUrl() {
        if (!PS.router || !PS.router.setHash) return;
        const params = {};
        if (tx.topic && tx.topic !== defaultTopicKey) params.topic = tx.topic;
        const defaultRange = state.options.length ? state.defaultRange.value : (state.singleMonth || "");
        if (tx.rangeValue && tx.rangeValue !== defaultRange) params.range = tx.rangeValue;
        if (tx.matrix === "jaccard") params.matrix = "jaccard";
        const defaultCellKey = TC.defaultCell(tx.topic, groupKeys).key;
        if (tx.cellKey && tx.cellKey !== defaultCellKey) params.cell = tx.cellKey;
        PS.router.setHash(PS.router.buildHash("analytics", params), { replace: true });
      }
      function saveAnalyticsState() {
        const st = PS.state.analytics || (PS.state.analytics = {});
        st.topic = tx.topic;
        st.range = tx.rangeValue;
        st.matrix = tx.matrix;
        st.cell = tx.cellKey;
        st.scrollY = typeof window.scrollY === "number" ? window.scrollY : 0;
        st.scrollX = typeof window.scrollX === "number" ? window.scrollX : 0;
        st.pendingReturn = true;
      }
      function rerender(focusSelector) {
        const y = typeof window.scrollY === "number" ? window.scrollY : 0;
        txSection.innerHTML = innerHtml();
        drawRiver();
        drawNetwork();
        if (focusSelector) {
          const target = txSection.querySelector(focusSelector);
          if (target && typeof target.focus === "function") {
            try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
          }
        }
        window.scrollTo(0, y);
      }
      function selectTopic(nextTopic, focus) {
        if (!groupKeys.includes(nextTopic)) return;
        tx.topic = nextTopic;
        const def = TC.defaultCell(nextTopic, groupKeys);
        tx.cellA = def.a; tx.cellB = def.b; tx.cellKey = def.key;
        syncCrossUrl();
        rerender(focus ? `[data-tx-topic="${nextTopic}"]` : null);
      }
      function selectCell(a, b, focus) {
        if (!groupKeys.includes(a) || !groupKeys.includes(b)) return;
        const key = TC.cellKey(a, b, groupKeys);
        const parsed = TC.parseCellParam(key, groupKeys);
        if (!parsed) return;
        tx.cellA = parsed.a; tx.cellB = parsed.b; tx.cellKey = parsed.key;
        syncCrossUrl();
        rerender(focus ? `[data-tx-cell="${groupKeys.indexOf(parsed.a)}:${groupKeys.indexOf(parsed.b)}"]` : null);
      }
      function applyRange(value) {
        const res = TC.resolveRange(state, value);
        tx.prev = res.prev; tx.curr = res.curr; tx.single = res.single; tx.rangeValue = res.value;
        prevEntry = tx.prev ? state.byMonth.get(tx.prev) || null : null;
        currEntry = tx.curr ? state.byMonth.get(tx.curr) || null : null;
        syncCrossUrl();
        rerender(null);
      }
      function exportCsv() {
        const csv = TC.buildCsv(payload);
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "PaperScope-topic-cross.csv";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        PS.toast("已导出 PaperScope-topic-cross.csv（UTF-8 BOM，含全部月份 × 15 个组对、覆盖说明与来源标识）", "ok");
      }

      txSection.addEventListener("click", (event) => {
        const closest = (sel) => (event.target && event.target.closest ? event.target.closest(sel) : null);
        const edge=closest("[data-net-a]");
        if (edge) {
          const {netA:a,netB:b}=edge.dataset;
          selectCell(a,b,false);
          txSection.querySelector(`[data-net-a="${a}"][data-net-b="${b}"]`)?.focus({preventScroll:true});
          return;
        }
        const topicBtn = closest("[data-tx-topic]");
        if (topicBtn) { selectTopic(topicBtn.dataset.txTopic, true); return; }
        const cellBtn = closest("[data-tx-cell]");
        if (cellBtn) { selectCell(cellBtn.dataset.a, cellBtn.dataset.b, true); return; }
        const metricBtn = closest("[data-tx-metric]");
        if (metricBtn) {
          const next = metricBtn.dataset.txMetric === "jaccard" ? "jaccard" : "count";
          if (next !== tx.matrix) {
            tx.matrix = next;
            syncCrossUrl();
            rerender(`[data-tx-metric="${next}"]`);
          }
          return;
        }
        if (closest("#tx-csv")) { exportCsv(); return; }
        const link = closest("a[data-tx-link]");
        if (link) saveAnalyticsState();
      });
      txSection.addEventListener("change", (event) => {
        if (event.target.id === "river-month") {
          riverMonth = event.target.value;
          txSection.querySelector("#river-detail").innerHTML = riverDetail();
          drawRiver();
        }
        if (event.target && event.target.id === "tx-range") applyRange(event.target.value);
      });
      txSection.addEventListener("keydown", (event) => {
        const topicBtn = event.target && event.target.closest ? event.target.closest("[data-tx-topic]") : null;
        if (topicBtn && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
          const idx = groupKeys.indexOf(tx.topic);
          let next = idx;
          if (event.key === "ArrowLeft") next = Math.max(0, idx - 1);
          else if (event.key === "ArrowRight") next = Math.min(groupKeys.length - 1, idx + 1);
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = groupKeys.length - 1;
          if (next !== idx) { event.preventDefault(); selectTopic(groupKeys[next], true); }
          return;
        }
        const cellBtn = event.target && event.target.closest ? event.target.closest("[data-tx-cell]") : null;
        if (cellBtn && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const i = groupKeys.indexOf(tx.cellA);
          const j = groupKeys.indexOf(tx.cellB);
          let ni = i; let nj = j;
          if (event.key === "ArrowLeft") nj = Math.max(0, j - 1);
          else if (event.key === "ArrowRight") nj = Math.min(groupKeys.length - 1, j + 1);
          else if (event.key === "ArrowUp") ni = Math.max(0, i - 1);
          else if (event.key === "ArrowDown") ni = Math.min(groupKeys.length - 1, i + 1);
          else if (event.key === "Home") nj = 0;
          else if (event.key === "End") nj = groupKeys.length - 1;
          if (ni !== i || nj !== j) selectCell(groupKeys[ni], groupKeys[nj], true);
        }
      });

      txSection.innerHTML = innerHtml();
      drawRiver();
      drawNetwork();

      if (tx.routeFrom) {
        const st = PS.state.analytics || {};
        const matches = st.topic === tx.topic && st.range === tx.rangeValue && st.matrix === tx.matrix && st.cell === tx.cellKey;
        if (matches && typeof st.scrollY === "number") {
          window.scrollTo(st.scrollX || 0, st.scrollY);
        } else {
          const y = txSection.getBoundingClientRect().top + (window.scrollY || 0) - 70;
          window.scrollTo(0, Math.max(0, y));
        }
        if (PS.state.analytics) PS.state.analytics.pendingReturn = false;
      }
    }

    /* =====================================================================
     * view=keywords：关键词变化（Phase 2B-2）
     * ===================================================================== */
    function renderKeywordLab() {
      const panel = document.getElementById("an-panel-keywords");
      const root = document.getElementById("kw-root");
      if (!panel || !root) return;
      const KW = PS.keywordChange;
      if (!kwRes.ok || !kwRes.data) {
        const oldPkg = kwRes.error && kwRes.error.status === 404;
        root.innerHTML = `<section class="card kw-card" id="kw-panel"><div class="card-title-row"><div><h2 id="kw-title">关键词变化</h2><p class="card-sub">关键词文档频次、每千篇标准化与升降榜</p></div></div>
          <div class="note neutral">${oldPkg
            ? "当前静态快照为旧版构建包，不含关键词升降分析数据（缺 keyword_change 能力）；请重新构建静态站或使用完整版。主题交叉与原有统计仍可使用。"
            : `关键词变化数据加载失败：${esc(String((kwRes.error && kwRes.error.message) || "接口不可用").replace(/。$/, ""))}。`}</div></section>`;
        return;
      }
      let kw = kwRes.data;
      let querySequence = 0;
      const routeNotes = routeIssues.map((i) => PS.router.issueText ? PS.router.issueText(i) : `参数 ${i.param || ""} 无效，已忽略。`);
      let actionError = "";

      function apiUrl(q) {
        const qp = new URLSearchParams();
        if (q.scope) qp.set("scope", q.scope);
        if (q.field) qp.set("field", q.field);
        if (q.threshold && Number(q.threshold) !== 10) qp.set("threshold", String(q.threshold));
        if (q.range) qp.set("range", q.range);
        if (q.term) qp.set("term", q.term);
        else if (q.phrase) qp.set("phrase", q.phrase);
        const s = qp.toString();
        return "/api/analysis/keyword-change" + (s ? "?" + s : "");
      }
      function hashParams(q) {
        const p = { view: "keywords" };
        if (q.scope && q.scope !== "all") p.kw_scope = q.scope;
        if (q.field && q.field !== "title_plus_abstract") p.kw_field = q.field;
        if (q.threshold && Number(q.threshold) !== 10) p.threshold = String(q.threshold);
        const defRange = kw.defaults && kw.defaults.range;
        if (q.range && q.range !== defRange) p.range = q.range;
        if (q.term) p.term = q.term;
        else if (q.phrase) p.phrase = q.phrase;
        return p;
      }
      function syncUrl() {
        if (!PS.router || !PS.router.setHash || !kw) return;
        PS.router.setHash(PS.router.buildHash("analytics", hashParams(kw.query)), { replace: true });
      }
      function periodMonth(month) {
        const list = (kw.periods && kw.periods.months) || [];
        return list.find((m) => m.month === month) || null;
      }
      function seriesItem(series, month) {
        return (series || []).find((item) => item && item.month === month) || null;
      }
      function linkForLookup(month, expect) {
        if (!kw || expect == null) return null;
        const q = kw.query;
        const isPhrase = !!q.phrase;
        const pm = periodMonth(month);
        const params = PS.linkage.keywordDiscoveryParams({
          month, scope: q.scope, field: q.field,
          term: isPhrase ? null : q.term, phrase: isPhrase ? q.phrase : null,
          range: q.range, threshold: q.threshold, expect,
          partial: !!(pm && pm.partial),
          snapshot: { dataset_sha256: kw.dataset && kw.dataset.sha256, e6_run_dir: kw.snapshot && kw.snapshot.e6_run_dir },
        });
        return params ? PS.router.buildHash("discovery", params) : null;
      }
      function rangeOptionsHtml() {
        const q = kw.query;
        const pairs = (kw.periods && kw.periods.pairs) || [];
        if (pairs.length) {
          return pairs.map((p) => `<option value="${esc(p.value)}" ${p.value === q.range ? "selected" : ""}>${esc(KW.monthLabel(p.prev))} → ${esc(KW.monthLabel(p.curr))}</option>`).join("");
        }
        if (kw.periods && kw.periods.single_month) {
          return `<option value="${esc(kw.periods.single_month)}" selected>${esc(KW.monthLabel(kw.periods.single_month))}（单月）</option>`;
        }
        return "";
      }
      function scopeOptionsHtml() {
        const q = kw.query;
        return ((kw.scopes) || []).map((s) => `<option value="${esc(s.key)}" ${s.key === q.scope ? "selected" : ""}>${esc(s.label || s.key)}</option>`).join("");
      }
      function fieldOptionsHtml() {
        const q = kw.query;
        return ((kw.fields) || []).map((f) => `<option value="${esc(f.key)}" ${f.key === q.field ? "selected" : ""}>${esc(f.label || f.key)}</option>`).join("");
      }
      function thresholdOptionsHtml() {
        const q = kw.query;
        const opts = (kw.threshold && kw.threshold.options) || KW.THRESHOLD_OPTIONS;
        return opts.map((t) => `<option value="${t}" ${Number(t) === Number(q.threshold) ? "selected" : ""}>${t}</option>`).join("");
      }
      function prevZeroTag(row) {
        return row && row.prev_zero ? ` <span class="tag tag-neutral kw-prevzero-tag" title="上月 DF 为 0 且当月有命中（不称首次出现或无限增长）">上月未出现</span>` : "";
      }
      function rankingRowsHtml(rows, kind) {
        const q = kw.query;
        const selectedTerm = q.term || "";
        return rows.map((r, i) => {
          const on = r.term === selectedTerm;
          const dirClass = r.delta > 0 ? "kw-pos" : (r.delta < 0 ? "kw-neg" : "");
          return `<tr class="${on ? "kw-row-sel" : ""}">
            <td class="kw-rank">${i + 1}</td>
            <th scope="row" class="kw-term-cell"><button type="button" class="kw-term" data-kw-term="${esc(r.term)}" data-kw-kind="${kind}" aria-pressed="${on ? "true" : "false"}" title="查看「${esc(r.term)}」两月对比并进入论文探索">${esc(r.term)}</button>${prevZeroTag(r)}</th>
            <td>${fmtNum(r.prev_df)}</td>
            <td>${fmtNum(r.curr_df)}</td>
            <td class="${dirClass}">${KW.signedRate(r.delta)}</td>
          </tr>`;
        }).join("");
      }
      function boardHtml(kind, rows, cmp) {
        const q = kw.query;
        const isRising = kind === "rising";
        const titleId = isRising ? "kw-up-title" : "kw-down-title";
        const tableId = isRising ? "kw-up-table" : "kw-down-table";
        const label = isRising ? "上升项" : "下降项";
        const orderTxt = isRising ? "按每千篇差值降序" : "按每千篇差值升序（降幅最大在前）";
        const prevLbl = KW.monthShort(q.prev);
        const currLbl = KW.monthShort(q.curr);
        let body;
        if (!rows.length) {
          body = `<div class="kw-empty muted" role="status">${isRising
            ? `没有上升项（当前阈值 ${esc(String(q.threshold))} 与范围内没有正的每千篇差值，不生成虚假上升项）`
            : `没有下降项（当前阈值 ${esc(String(q.threshold))} 与范围内没有负的每千篇差值）`}</div>`;
        } else {
          body = `<div class="table-wrap kw-scroll-wrap" tabindex="0" aria-label="${label}表格，可横向滚动">
            <table class="kw-table" id="${tableId}">
              <caption class="sr-only">${label}：${esc(KW.monthLabel(q.prev))} → ${esc(KW.monthLabel(q.curr))}，${esc(KW.scopeLabel(kw, q.scope))}，${esc(KW.fieldLabel(q.field))}；每千篇差值 = 本月 − 上月</caption>
              <thead><tr><th scope="col">排名</th><th scope="col">词项</th><th scope="col">${esc(prevLbl)} DF</th><th scope="col">${esc(currLbl)} DF</th><th scope="col">每千篇差值</th></tr></thead>
              <tbody>${rankingRowsHtml(rows, kind)}</tbody>
            </table>
          </div><p class="kw-scroll-hint">表格可横向滚动；首列与词项列保持可见。</p>`;
        }
        return `<section class="kw-board" aria-labelledby="${titleId}">
          <div class="kw-board-head"><h3 id="${titleId}">${label} <span class="kw-count">共 ${fmtNum(isRising ? cmp.rising_count : cmp.falling_count)} 项 · 显示前 ${rows.length}</span></h3><span class="muted">${orderTxt}</span></div>
          ${body}
        </section>`;
      }
      function singleBoardHtml(cmp) {
        const q = kw.query;
        const rows = cmp.single_ranking || [];
        let body;
        if (!rows.length) {
          body = `<div class="kw-empty muted" role="status">单月统计没有达到阈值 ${esc(String(q.threshold))} 的词项。</div>`;
        } else {
          const selectedTerm = q.term || "";
          const trs = rows.map((r, i) => {
            const on = r.term === selectedTerm;
            return `<tr class="${on ? "kw-row-sel" : ""}"><td class="kw-rank">${i + 1}</td><th scope="row" class="kw-term-cell"><button type="button" class="kw-term" data-kw-term="${esc(r.term)}" data-kw-kind="single" aria-pressed="${on ? "true" : "false"}">${esc(r.term)}</button></th><td>${fmtNum(r.df)}</td><td>${KW.fmtRate(r.rate)}</td></tr>`;
          }).join("");
          body = `<div class="table-wrap kw-scroll-wrap" tabindex="0" aria-label="单月关键词统计表格，可横向滚动">
            <table class="kw-table" id="kw-single-table">
              <caption class="sr-only">单月关键词统计：${esc(KW.monthLabel(q.curr))}，${esc(KW.scopeLabel(kw, q.scope))}，${esc(KW.fieldLabel(q.field))}；按当月 DF 降序</caption>
              <thead><tr><th scope="col">排名</th><th scope="col">词项</th><th scope="col">${esc(KW.monthShort(q.curr))} DF</th><th scope="col">每千篇</th></tr></thead>
              <tbody>${trs}</tbody>
            </table>
          </div><p class="kw-scroll-hint">表格可横向滚动；词项列保持可见。</p>`;
        }
        return `<section class="kw-board kw-single" aria-labelledby="kw-single-title">
          <div class="kw-board-head"><h3 id="kw-single-title">单月统计 <span class="kw-count">共 ${fmtNum(cmp.candidate_terms)} 项 · 显示前 ${rows.length}</span></h3><span class="muted">按当月 DF 降序（无上月对比）</span></div>
          ${body}
        </section>`;
      }
      function cardsHtml(cmp) {
        const q = kw.query;
        const scopeName = KW.scopeLabel(kw, q.scope);
        const fmtDen = (v) => (v == null ? "—" : fmtNum(v));
        const currCard = `<div class="kw-stat"><small>本月范围内去重论文（分母）</small><b>${fmtDen(cmp.curr_total)}</b><small>${esc(KW.monthLabel(q.curr))} · ${esc(scopeName)}</small></div>`;
        const prevCard = `<div class="kw-stat"><small>上月范围内去重论文（分母）</small><b>${cmp.single ? "—" : fmtDen(cmp.prev_total)}</b><small>${cmp.single ? "单月模式无上月对比" : `${esc(KW.monthLabel(q.prev))} · ${esc(scopeName)}`}</small></div>`;
        const candCard = `<div class="kw-stat"><small>入选候选词</small><b>${fmtNum(cmp.candidate_terms)}</b><small>${cmp.single ? `当月 DF ≥ ${esc(String(q.threshold))}` : `两月合计 DF ≥ ${esc(String(q.threshold))}`} · 仅展示阈值</small></div>`;
        return currCard + prevCard + candCard;
      }
      function evolutionHtml(lk) {
        const result = KW.evolution(kw.periods, lk.series, lk.scope);
        if (result.error) return `<p class="note warn">${esc(result.error)}</p>`;
        const summary = result.windows.map(run => {
          const first = run[0], end = run.at(-1);
          return `<p>${esc(first.month)} 至 ${esc(end.month)} · 连续 ${run.length} 个月 · 每千篇命中数首尾差
            <strong>${KW.signedRate(end.rate - first.rate)}</strong>（末月减首月，仅描述样本）</p>`;
        }).join("") || '<p class="hint">没有连续三个可比月。仅核对各月样本，不计算跨月变化。</p>';
        const rows = result.rows.map(r => {
          const url = r.df > 0 && linkForLookup(r.month, r.df);
          const hits = url ? `<a href="${esc(url)}" aria-label="查看 ${esc(r.month)} 命中的 ${r.df} 篇论文">${fmtNum(r.df)} 篇 ↗</a>`
            : r.df == null ? "—" : fmtNum(r.df);
          return `<tr><th scope="row">${esc(r.month)}</th><td>${hits}</td>
            <td>${r.df == null ? "—" : fmtNum(r.den)}</td><td>${r.rate == null ? "—" : KW.fmtRate(r.rate)}</td>
            <td class="kw-audit">${r.gap ? "前有缺月 · " : ""}${esc(r.reason)}</td></tr>`;
        }).join("");
        return `<section id="kw-evolution" aria-labelledby="kw-evolution-title">
          <h4 id="kw-evolution-title">长周期演化 · ${result.windows.length} 个可比窗口</h4>
          ${summary}
          <details><summary>逐月核对覆盖与命中论文（${result.rows.length} 个月）</summary>
            <p class="hint">固定当前范围和匹配规则，按 UTC 发布月统计。仅连接覆盖已核验、日期口径一致且分母有效的相邻月。点击命中数查看论文。</p>
            <div class="table-wrap" tabindex="0" role="region" aria-label="逐月样本，可横向滚动">
              <table class="kw-table"><thead><tr><th>发布月</th><th>命中</th><th>范围内论文</th><th>每千篇</th><th class="kw-audit">覆盖依据</th></tr></thead>
              <tbody>${rows}</tbody></table>
            </div>
          </details></section>`;
      }
      function lookupDetailHtml() {
        const lk = kw.lookup;
        const q = kw.query;
        if (!lk) {
          return `<div class="kw-placeholder muted">选择榜单中的词项（或下方手动查词）查看两月对比、公式、样本限制与查看命中论文入口。</div>`;
        }
        const kindWord = lk.kind === "word";
        const itemName = kindWord ? lk.term : lk.phrase;
        if (!lk.supported) {
          return `<div class="note warn" id="kw-lookup-unsupported"><strong>${kindWord ? "词元" : "短语"}「${esc(itemName)}」在当前静态构建包中未收录：</strong>${esc(lk.reason || "无法精确查询")}</div>`;
        }
        const scopeName = KW.scopeLabel(kw, lk.scope);
        const fieldName = KW.fieldLabel(lk.field);
        const title = kindWord
          ? `词元「${esc(lk.term)}」 · ${esc(scopeName)} · 字段 ${esc(fieldName)}`
          : `短语「${esc(lk.phrase)}」 · ${esc(scopeName)} · E6 匹配（标题+空格+摘要大小写无关子串，与字段无关）`;
        const prevItem = seriesItem(lk.series, lk.prev);
        const currItem = seriesItem(lk.series, lk.curr);
        let formula = "";
        if (!lk.single && lk.prev_df != null && lk.curr_df != null && prevItem && currItem && prevItem.denominator > 0 && currItem.denominator > 0) {
          formula = `每千篇 = 1000 × DF ÷ 当月份母：上月 1000 × ${fmtNum(lk.prev_df)} ÷ ${fmtNum(prevItem.denominator)} = ${KW.fmtRate(lk.prev_rate)}；本月 1000 × ${fmtNum(lk.curr_df)} ÷ ${fmtNum(currItem.denominator)} = ${KW.fmtRate(lk.curr_rate)}；每千篇差值 = ${KW.signedRate(lk.delta)}`;
        } else if (currItem && currItem.denominator > 0) {
          formula = `每千篇 = 1000 × DF ÷ 当月份母：1000 × ${fmtNum(lk.curr_df)} ÷ ${fmtNum(currItem.denominator)} = ${KW.fmtRate(lk.curr_rate)}（单月视图不计算差值）`;
        }
        const deltaTxt = lk.single ? "单月视图" : (lk.delta == null ? "暂无数据" : `${KW.signedRate(lk.delta)} 篇/千篇`);
        const zeroNote = lk.prev_zero
          ? `<div class="note info" id="kw-prev-zero"><strong>上月未出现：</strong>上月（${esc(KW.monthLabel(lk.prev))}）该${kindWord ? "词元" : "短语"}在范围内 DF 为 0，本月（${esc(KW.monthLabel(lk.curr))}）DF 为 ${fmtNum(lk.curr_df)}；不称「首次出现」或「无限增长」。</div>`
          : "";
        const prevLink = (!lk.single && lk.prev != null && lk.prev_df != null)
          ? `<a class="btn small" data-kw-link="prev" href="${esc(linkForLookup(lk.prev, lk.prev_df) || "#")}" title="${esc(`${KW.monthLabel(lk.prev)} 命中 ${fmtNum(lk.prev_df)} 篇 — 进入论文探索`)}">查看上月命中论文（${fmtNum(lk.prev_df)} 篇）</a>` : "";
        const currLink = lk.curr_df != null
          ? `<a class="btn small primary" data-kw-link="curr" href="${esc(linkForLookup(lk.curr, lk.curr_df) || "#")}" title="${esc(`${KW.monthLabel(lk.curr)} 命中 ${fmtNum(lk.curr_df)} 篇 — 进入论文探索`)}">查看本月命中论文（${fmtNum(lk.curr_df)} 篇）</a>` : "";
        const inRankTxt = lk.in_ranking
          ? `达到展示阈值（${lk.single ? "当月" : "两月合计"} DF ≥ ${esc(String(q.threshold))}）`
          : `低于展示阈值（${lk.single ? "当月" : "两月合计"} DF &lt; ${esc(String(q.threshold))}，阈值以下手动查词）`;
        return `<div class="kw-detail-head"><h3 id="kw-detail-title">${title}</h3><span class="badge ${lk.in_ranking ? "blue" : "neutral"}">${inRankTxt}</span></div>
          <div class="kw-detail-grid" id="kw-detail-grid">
            <div class="kw-stat"><small>上月 DF${lk.prev ? `（${esc(KW.monthShort(lk.prev))}）` : ""}</small><b>${lk.single || lk.prev_df == null ? "—" : fmtNum(lk.prev_df)}</b><small>${lk.single ? "单月模式" : `每千篇 ${KW.fmtRate(lk.prev_rate)}`}</small></div>
            <div class="kw-stat"><small>本月 DF（${esc(KW.monthShort(lk.curr))}）</small><b>${lk.curr_df == null ? "—" : fmtNum(lk.curr_df)}</b><small>每千篇 ${KW.fmtRate(lk.curr_rate)}</small></div>
            <div class="kw-stat"><small>每千篇差值（本月 − 上月）</small><b>${esc(deltaTxt)}</b><small>${lk.single ? "缺少有效相邻月" : "单位：篇/千篇"}</small></div>
          </div>
          <p class="kw-formula" id="kw-formula">${esc(formula || "分母不可用（为 0 或缺月），每千篇指标未知。")}</p>
          ${zeroNote}
          <p class="hint kw-limit">样本限制：定向采集样本，受检索式与截断影响；DF 为不同 paper_id 数（每篇每月只计一次），与 E6 词频 TF 口径不同；${kindWord ? "单词按完整词元相等匹配（标题与摘要分别分词后取并集，不拼接字段）" : "短语按 E6 原匹配函数（标题 + 空格 + 摘要合并后大小写无关子串）"}；变化仅描述该样本。</p>
          <div class="kw-detail-actions" id="kw-detail-actions">${currLink}${prevLink}</div>
          ${evolutionHtml(lk)}`;
      }
      function manualResultHtml() {
        return "";
      }
      function phraseTableHtml() {
        const ph = kw.phrases || { tracked: [], union: null };
        const q = kw.query;
        const lk = kw.lookup;
        const rows = (ph.tracked || []).map((row) => {
          const norm = KW.normalizePhrase(String(row.phrase || ""));
          const on = lk && lk.kind === "phrase" && lk.phrase === norm;
          return `<tr class="${on ? "kw-row-sel" : ""}">
            <th scope="row" class="kw-term-cell"><button type="button" class="kw-term kw-phrase-btn" data-kw-phrase="${esc(norm)}" aria-pressed="${on ? "true" : "false"}" title="查看短语「${esc(row.phrase)}」两月对比">${esc(row.phrase)}</button>${prevZeroTag(row)}</th>
            <td>${row.prev_df == null ? "—" : fmtNum(row.prev_df)}</td>
            <td>${row.curr_df == null ? "—" : fmtNum(row.curr_df)}</td>
            <td>${KW.fmtRate(row.prev_rate)}</td>
            <td>${KW.fmtRate(row.curr_rate)}</td>
            <td class="${row.delta > 0 ? "kw-pos" : row.delta < 0 ? "kw-neg" : ""}">${row.delta == null ? "—" : KW.signedRate(row.delta)}</td>
          </tr>`;
        }).join("");
        const u = ph.union || {};
        const unionRow = `<tr class="kw-union-row">
            <th scope="row">${esc(u.label || "关键词组合计（并集）")}</th>
            <td>${u.prev_df == null ? "—" : fmtNum(u.prev_df)}</td>
            <td>${u.curr_df == null ? "—" : fmtNum(u.curr_df)}</td>
            <td>${KW.fmtRate(u.prev_rate)}</td>
            <td>${KW.fmtRate(u.curr_rate)}</td>
            <td class="${u.delta > 0 ? "kw-pos" : u.delta < 0 ? "kw-neg" : ""}">${u.delta == null ? "—" : KW.signedRate(u.delta)}</td>
          </tr>`;
        const prevLbl = q.single ? "—" : KW.monthShort(q.prev);
        const currLbl = KW.monthShort(q.curr);
        return `<div class="card-title-row"><div><h3 id="kw-phrases-title">跟踪短语（E6 预设短语 · 与单词榜口径不同）</h3><p class="card-sub">范围：${esc(KW.scopeLabel(kw, q.scope))}${q.single ? " · 单月" : ` · ${esc(KW.monthLabel(q.prev))} → ${esc(KW.monthLabel(q.curr))}`}；点击短语查看两月对比与命中论文入口</p></div></div>
          <div class="table-wrap kw-scroll-wrap" tabindex="0" aria-label="跟踪短语表格，可横向滚动">
            <table class="kw-table kw-phrase-table" id="kw-phrase-table">
              <caption class="sr-only">E6 预设短语的月度 DF、每千篇与差值；末行为短语命中并集（等于范围内的 E6 关键词组）</caption>
              <thead><tr><th scope="col">短语</th><th scope="col">${esc(prevLbl)} DF</th><th scope="col">${esc(currLbl)} DF</th><th scope="col">${esc(prevLbl)} 每千篇</th><th scope="col">${esc(currLbl)} 每千篇</th><th scope="col">每千篇差值</th></tr></thead>
              <tbody>${rows}${unionRow}</tbody>
            </table>
          </div><p class="kw-scroll-hint">表格可横向滚动；短语列保持可见。</p>
          <p class="hint kw-phrase-rule"><strong>短语口径：</strong>${esc(ph.rule || "")}。${esc(ph.field_note || "")} ${esc(ph.note || "")}</p>`;
      }
      function keywordHtml() {
        const cmp = kw.comparison || {};
        const q = kw.query;
        const snap = kw.snapshot || {};
        const rule = kw.rule || {};
        const tok = kw.tokenizer || {};
        const kp = kw.e6 || {};
        const e6State = kp.state || snap.e6_state || "unavailable";
        const e6Badge = e6State === "verified"
          ? `<span class="badge ok">来源已核验</span>`
          : e6State === "mismatch"
            ? `<span class="badge warn">历史快照</span>`
            : e6State === "unverified" ? `<span class="badge neutral">来源未核验</span>` : `<span class="badge warn">E6 无可用产物</span>`;
        const provNoteKw = e6State === "verified"
          ? `<div class="note neutral" id="kw-prov">${e6Badge} 关键词分析按启动/构建时固定的 E6 运行（<code>${esc(snap.e6_run_dir || "—")}</code>）与主题规则计算；词元 DF 口径为 ${esc(tok.version || KW.TOKENIZER_VERSION)}。进入论文探索的链接在列表页按当前证据核对。</div>`
          : `<div class="note ${e6State === "mismatch" ? "warn" : "neutral"}" id="kw-prov">${e6Badge} ${esc(kp.label || "E6 来源未核验或不可用")}；关键词分析按当前数据集与${rule.source === "e6" ? "最近成功 E6 的" : "默认"}主题规则计算；进入论文探索的链接在列表页按当前证据核对。</div>`;
        const sourceLabel = rule.source === "e6" ? "E6 运行规则" : "默认回退规则（无可用 E6 规则）";
        const sourceLine = `<p class="kw-source muted" id="kw-source">结果绑定：数据集 <code>${esc(snap.snap || "")}…</code>（<code>${esc(String(snap.dataset_sha256 || "").slice(0, 16))}…</code>，${fmtNum(kw.dataset && kw.dataset.record_count)} 条）· E6 运行 <code>${esc(snap.e6_run_dir || "—")}</code> · 主题规则 ${esc(sourceLabel)}（运行 <code>${esc(rule.run_dir || "—")}</code>；分类 ${esc((rule.categories || []).join("、"))}；关键词 ${esc((rule.keyword_phrases || []).join(" / "))}）· 分词规则 <code>${esc(tok.version || "")}</code>（停用词 ${esc(String(tok.stopword_count || ""))} 个，无词干化）</p>`;
        const covState = kw.periods && kw.periods.verified === true ? "覆盖已核验（渠道覆盖 + 日期口径审计）。" : "覆盖未核实（未附覆盖审计清单，仅按首尾时间窗口判断）。";
        const rangeNote = `共 ${fmtNum(kw.dataset && kw.dataset.record_count)} 篇定向采集的 arXiv 论文 · 按 UTC 发布月统计，每篇论文每月只计一次。${covState}${(kw.periods && kw.periods.coverage_note) || ""}${kw.periods && kw.periods.single_note ? " " + kw.periods.single_note : ""} 时间窗口完整仍不代表全量采集。`;
        let cmpBody;
        if (!cmp.available) {
          cmpBody = `<div class="note warn" id="kw-denom-note" role="status"><strong>指标未知：</strong>${esc(cmp.reason || "所选范围在比较月份缺少有效分母。")} 不会按 0 计算或补造榜单。</div>
            <div class="kw-cards" id="kw-cards">${cardsHtml(cmp)}</div>`;
        } else if (cmp.single) {
          cmpBody = `<div class="kw-cards" id="kw-cards">${cardsHtml(cmp)}</div>
            <div class="kw-grid kw-grid-single" id="kw-grid">${singleBoardHtml(cmp)}</div>`;
        } else {
          cmpBody = `<div class="kw-cards" id="kw-cards">${cardsHtml(cmp)}</div>
            <div class="kw-grid" id="kw-grid">
              ${boardHtml("rising", cmp.rising || [], cmp)}
              ${boardHtml("falling", cmp.falling || [], cmp)}
            </div>`;
        }
        const urlNotes = routeNotes.slice();
        if (actionError) urlNotes.push(actionError);
        const lookup = kw.lookup;
        const manualValue = lookup ? (lookup.kind === "word" ? lookup.term : lookup.phrase) : "";
        return `
          <section class="card kw-card" id="kw-panel" aria-labelledby="kw-title">
            <div class="card-title-row">
              <div><h2 id="kw-title">关键词变化</h2><p class="card-sub">同一关键词命中的论文数增长，是因为当月总量变大，还是它在该组论文中更常见？点击榜单词项可追溯到具体论文。</p></div>
              <div class="kw-controls" role="group" aria-label="关键词分析条件">
                <label class="control control-inline">比较月份 <select id="kw-range" aria-label="比较月份">${rangeOptionsHtml()}</select></label>
                <label class="control control-inline">范围 <select id="kw-scope" aria-label="分析范围">${scopeOptionsHtml()}</select></label>
                <label class="control control-inline">字段 <select id="kw-field" aria-label="分词字段">${fieldOptionsHtml()}</select></label>
                <label class="control control-inline">阈值（${cmp.single ? "当月" : "两月合计"} DF ≥） <select id="kw-threshold" aria-label="展示阈值">${thresholdOptionsHtml()}</select></label>
                <button type="button" class="btn small" id="kw-csv">${PS.icon("download", 16)} 导出关键词升降 CSV</button>
              </div>
            </div>
            <p class="kw-range-note muted" id="kw-range-note">${esc(rangeNote)}</p>
            ${urlNotes.length ? `<div class="note warn" id="kw-url-note" role="alert">${esc(urlNotes.join(" "))}</div>` : `<div class="note warn" id="kw-url-note" role="alert" hidden></div>`}
            ${provNoteKw}
            ${sourceLine}
            ${cmpBody}
            <div id="kw-detail" class="kw-detail" aria-live="polite">${lookupDetailHtml()}</div>
            ${lookup?.supported && lookup.kind === "word" && kw.comparison.available
              ? '<section id="kw-pairs" aria-label="词元共现"><button class="btn small" type="button" id="pair-load">分析这个词的共现关系与选题线索</button></section>' : ""}
            <div class="kw-manual" id="kw-manual">
              <h3 id="kw-manual-title">手动查词（阈值以下也可查）</h3>
              <form id="kw-manual-form" class="kw-manual-form" role="search" aria-labelledby="kw-manual-title">
                <label class="control control-grow">词元或短语
                  <input id="kw-manual-input" type="text" value="${esc(manualValue)}" maxlength="80" autocomplete="off" placeholder="如 diffusion（词元）或 large language model（短语）" aria-label="手动查词的词元或短语">
                </label>
                <button type="submit" class="btn small" id="kw-manual-go">查询</button>
                ${lookup ? `<button type="button" class="btn small" id="kw-manual-clear" data-kw-clear-selection="1">清除选择</button>` : ""}
              </form>
              <p class="hint">单词（无空格）按完整词元查（与榜单同口径）；含空格的输入按短语查（E6 原匹配函数）。${esc((kw.tokenizer && kw.tokenizer.notes) || "")}</p>
            </div>
          </section>
          <article class="card kw-phrases" id="kw-phrases" aria-labelledby="kw-phrases-title">
            ${phraseTableHtml()}
          </article>`;
      }
      function errorHtml(message) {
        return `<section class="card kw-card" id="kw-panel"><div class="note danger" role="alert"><strong>关键词变化查询失败：</strong>${esc(message)}</div><p><a class="btn small" href="#/analytics?view=keywords" data-kw-reset="1">恢复默认条件</a></p></section>`;
      }
      function saveKeywordState() {
        const st = PS.state.analytics || (PS.state.analytics = {});
        const q = kw.query;
        st.keywords = {
          scope: q.scope, field: q.field, threshold: q.threshold, range: q.range,
          term: q.term || null, phrase: q.phrase || null,
          scrollY: typeof window.scrollY === "number" ? window.scrollY : 0,
        };
        st.view = "keywords";
        st.pendingReturn = true;
      }
      function currentQuery() {
        const q = kw.query;
        return {
          scope: q.scope, field: q.field, threshold: q.threshold, range: q.range,
          term: q.term || null, phrase: q.phrase || null,
        };
      }
      function focusSelectorFor(q) {
        if (q.term) return `[data-kw-term="${q.term.replace(/"/g, '\\"')}"]`;
        if (q.phrase) return `[data-kw-phrase="${q.phrase.replace(/"/g, '\\"')}"]`;
        return null;
      }
      async function loadQuery(qp, focusSel) {
        const request = ++querySequence;
        const myToken = token;
        let nextData = null;
        let nextErr = null;
        try {
          nextData = await PS.api(apiUrl(qp));
        } catch (err) {
          nextErr = err;
        }
        if (PS.router.stale(myToken) || request !== querySequence) return;
        if (nextErr) {
          actionError = (nextErr && nextErr.message) || "查询失败";
          // 保留上一份合法结果并显示原因（不改变已生效条件与地址）
          root.innerHTML = keywordHtml();
          const note = document.getElementById("kw-url-note");
          if (note) note.hidden = false;
          return;
        }
        actionError = "";
        kw = nextData;
        root.innerHTML = keywordHtml();
        syncUrl();
        if (focusSel) {
          const target = root.querySelector(focusSel);
          if (target && typeof target.focus === "function") {
            try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
          }
        }
      }
      function navigate(patch, focusSel) {
        const next = Object.assign(currentQuery(), patch || {});
        if (patch && Object.prototype.hasOwnProperty.call(patch, "term")) next.phrase = null;
        if (patch && Object.prototype.hasOwnProperty.call(patch, "phrase")) next.term = null;
        const focus = focusSel !== undefined ? focusSel : focusSelectorFor(next);
        loadQuery(next, focus);
      }
      function selectTerm(term) { navigate({ term }, `[data-kw-term="${term.replace(/"/g, '\\"')}"]`); }
      function selectPhrase(phrase) { navigate({ phrase }, `[data-kw-phrase="${phrase.replace(/"/g, '\\"')}"]`); }
      function exportCsv() {
        const csv = PS.keywordChange.buildCsv(kw);
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "PaperScope-keyword-change.csv";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        PS.toast("已导出 PaperScope-keyword-change.csv（UTF-8 BOM，含升降榜、公式所需分母与来源标识）", "ok");
      }
      function resetQuery() { navigate({ scope: "all", field: "title_plus_abstract", threshold: 10, range: null, term: null, phrase: null }, null); }

      function openPairs(source) {
        const container = root.querySelector("#kw-pairs");
        if (container) PS.openCooccurrence(container, kw, apiUrl(kw.query), source);
      }
      panel.addEventListener("click", (event) => {
        const closest = (sel) => (event.target && event.target.closest ? event.target.closest(sel) : null);
        if (closest("#pair-load")) { openPairs(null); return; }
        const termBtn = closest("[data-kw-term]");
        if (termBtn) { selectTerm(termBtn.dataset.kwTerm); return; }
        const phraseBtn = closest("[data-kw-phrase]");
        if (phraseBtn) { selectPhrase(phraseBtn.dataset.kwPhrase); return; }
        if (closest("#kw-csv")) { exportCsv(); return; }
        if (closest("[data-kw-clear-selection]")) { navigate({ term: null, phrase: null }, null); return; }
        if (closest("[data-kw-reset]")) { event.preventDefault(); resetQuery(); return; }
        const link = closest("a[data-kw-link]");
        if (link) {
          if (link.getAttribute("href") === "#") { event.preventDefault(); return; }
          saveKeywordState();
        }
      });
      panel.addEventListener("change", (event) => {
        const id = event.target && event.target.id;
        if (id === "kw-range") navigate({ range: event.target.value }, null);
        else if (id === "kw-scope") navigate({ scope: event.target.value }, null);
        else if (id === "kw-field") navigate({ field: event.target.value }, null);
        else if (id === "kw-threshold") navigate({ threshold: Number(event.target.value) }, null);
      });
      panel.addEventListener("submit", (event) => {
        if (!event.target || event.target.id !== "kw-manual-form") return;
        event.preventDefault();
        const input = document.getElementById("kw-manual-input");
        const raw = String((input && input.value) || "").trim();
        if (!raw) { actionError = "请输入要查询的词元或短语。"; root.innerHTML = keywordHtml(); return; }
        if (/\s/.test(raw)) {
          const phrase = KW.normalizePhrase(raw);
          if (!phrase) { actionError = "短语需为 1–80 个字符且包含字母或数字。"; root.innerHTML = keywordHtml(); return; }
          selectPhrase(phrase);
        } else {
          const term = KW.normalizeTerm(raw);
          if (!term) { actionError = `「${raw.slice(0, 40)}」不是有效词元（需小写字母开头、可含数字与连字符、非停用词、长度 2–80 字符）；短语查询请输入含空格的短语。`; root.innerHTML = keywordHtml(); return; }
          selectTerm(term);
        }
      });
      panel.addEventListener("keydown", (event) => {
        const btn = event.target && event.target.closest ? event.target.closest("[data-kw-term], [data-kw-phrase]") : null;
        if (!btn || !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
        const table = btn.closest("table");
        if (!table) return;
        const buttons = [...table.querySelectorAll("[data-kw-term], [data-kw-phrase]")];
        const idx = buttons.indexOf(btn);
        if (idx < 0) return;
        let next = idx;
        if (event.key === "ArrowUp") next = Math.max(0, idx - 1);
        else if (event.key === "ArrowDown") next = Math.min(buttons.length - 1, idx + 1);
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = buttons.length - 1;
        event.preventDefault();
        if (next !== idx && buttons[next]) buttons[next].focus();
      });

      root.innerHTML = keywordHtml();
      if (rp.neighbor) openPairs(rp);
      if (rp.from === "discovery") {
        const st = PS.state.analytics || {};
        const sk = st.keywords || {};
        const q = kw.query;
        const matches = sk.scope === q.scope && sk.field === q.field && Number(sk.threshold) === Number(q.threshold)
          && sk.range === q.range && (sk.term || null) === (q.term || null) && (sk.phrase || null) === (q.phrase || null);
        if (matches && typeof sk.scrollY === "number") {
          window.scrollTo(0, sk.scrollY);
        } else {
          const el = document.getElementById("kw-panel");
          if (el) {
            const y = el.getBoundingClientRect().top + (window.scrollY || 0) - 70;
            window.scrollTo(0, Math.max(0, y));
          }
        }
        if (st) st.pendingReturn = false;
      }
    }

    /* =====================================================================
     * view=stats：原有 E6 统计（主题分布 / 时间趋势 / 关键词 Top-k）
     * ===================================================================== */
    if (view === "cross") {
      renderTopicCross(cross);
    } else if (view === "time") {
      PS.timeMachine.mount(main.querySelector("#an-panel-time"), cross, kwPayload, meta.dataset, rp);
    } else if (view === "keywords") {
      renderKeywordLab();
    } else if (view === "stats" && e6) {
      function renderTopicChart() {
        const topicChart = PS.charts.chart("an-topics", renderTopicChart);
        if (!topicChart) return;
        const labels = entries.map((e) => `${PS.topicLabel(e.key)} (${e.key})`).reverse();
        const data = entries.map((e) => ({ value: e.count, itemStyle: { color: PS.topicColor(e.key) } })).reverse();
        const opt = PS.charts.baseOption();
        opt.grid = { left: 8, right: 112, top: 16, bottom: 8, containLabel: true };
        opt.xAxis = PS.charts.valueAxis({ axisLabel: { color: PS.PALETTE.label, fontSize: 12, formatter: (v) => (v >= 1000 ? (v / 1000) + "k" : String(v)) } });
        opt.yAxis = PS.charts.categoryAxis(labels, { axisLabel: { color: PS.PALETTE.text, fontSize: 12 } });
        opt.tooltip.valueFormatter = (v) => `${fmtNum(v)} 篇`;
        opt.series = [{
          type: "bar", data, barMaxWidth: 26, itemStyle: { borderRadius: [0, 4, 4, 0] },
          label: { show: true, position: "right", color: PS.PALETTE.text, fontSize: 11.5, formatter: (p) => `${fmtNum(p.value)}（${total ? (p.value / total * 100).toFixed(1) + "%" : "—"}）` },
        }];
        // 手机横向空间有限，拆行显示篇数和比例，完整分类编号仍在提示框内。
        const narrow = {
          grid: { right: 60, left: 2 },
          xAxis: { splitNumber: 2, axisLabel: { hideOverlap: true } },
          yAxis: { axisLabel: { formatter: value => value.split(" (")[0].replace("AI 关键词", "AI\n关键词") } },
          series: [{ label: { lineHeight: 15, formatter: p =>
            fmtNum(p.value) + "\n" + (total ? (p.value / total * 100).toFixed(1) + "%" : "—") } }],
        };
        topicChart.setOption({ baseOption: opt, media: [
          { query: { maxWidth: 450 }, option: narrow },
          { option: {
            grid: opt.grid, xAxis: { splitNumber: 5, axisLabel: { hideOverlap: true } },
            yAxis: { axisLabel: { formatter: "{value}" } }, series: [{ label: opt.series[0].label }],
          } },
        ] }, true);
      }

      renderTopicChart();

      function renderTrendChart(legend) {
        const el = document.getElementById("an-trend");
        const noteEl = document.getElementById("an-trend-note");
        const footEl = document.getElementById("an-trend-foot");
        if (!el) return;
        const includeAll = document.getElementById("an-all").checked;
        const granularity = PS.state.trend.granularity;
        const kind = granularity === "yearly" ? "year" : "month";
        const series = granularity === "yearly" ? yearly : monthly;
        const partialInfo = granularity === "yearly" ? yearlyPartial : monthlyPartial;
        const periods = series.periods;
        const multiYear = isMultiYear(periods);
        const isSingleYear = granularity === "yearly" && periods.length === 1;
        const labels = periods.map((p) => periodAxisLabel(p, kind, partialInfo.partial[p], multiYear));
        const valOf = (topic, period) => cell(series, period, topic);

        const foot = granularity === "yearly"
          ? `年度视图按 <code>yearly_trends</code> 读取 · ${esc(periods.length ? partialInfo.note : "无年度数据")} · 数据窗口 ${esc(shortDate(win.min_published_at))} – ${esc(shortDate(win.max_published_at))}。`
          : `来源：E6 <code>${esc(e6.run_dir)}</code> 的 <code>monthly_trends</code> · ${esc(periods.length ? partialInfo.note : "无月度数据")} · 数据窗口 ${esc(shortDate(win.min_published_at))} – ${esc(shortDate(win.max_published_at))}（末月若未覆盖完整自然月才标 *，部分期悬停可查看覆盖范围）。`;
        if (footEl) footEl.innerHTML = foot;
        if (noteEl) {
          if (isSingleYear) {
            noteEl.hidden = false;
            noteEl.innerHTML = `<strong>仅 ${esc(periods[0])} 年一个年份：</strong>年度视图只作单年汇总（单点），不能解读为跨年趋势；请查看「月度」视图。`;
          } else {
            noteEl.hidden = true;
            noteEl.innerHTML = "";
          }
        }
        const instance = PS.charts.chart("an-trend", renderTrendChart);
        if (!instance) return;
        if (!periods.length) { el.setAttribute("aria-label", "暂无趋势数据"); return; }
        const opt = PS.charts.baseOption();
        opt.grid = { left: 8, right: 48, top: 36, bottom: 58, containLabel: true };
        opt.legend = {
          bottom: 0, type: "scroll", itemWidth: 14, itemHeight: 8,
          selected: legend?.selected || {}, scrollDataIndex: legend?.scrollDataIndex || 0,
          textStyle: { color: PS.PALETTE.label, fontSize: 12 },
          pageTextStyle: { color: PS.PALETTE.label }, pageIconColor: PS.PALETTE.blue,
          inactiveColor: PS.PALETTE.axis, pageIconInactiveColor: PS.PALETTE.axis,
        };
        opt.xAxis = PS.charts.categoryAxis(labels);
        opt.tooltip.formatter = (params) => {
          if (!params || !params.length) return "";
          const idx = params[0].dataIndex;
          const p = periods[idx];
          const cov = partialInfo.coverage[p] ? partialInfo.coverage[p].text : "";
          const lines = [`<strong>${esc(periodFullLabel(p, kind, partialInfo.partial[p]))}</strong>　<span style="color:#b9c6dd">覆盖：${esc(cov)}</span>`];
          params.forEach((item) => {
            lines.push(`${item.marker}${esc(item.seriesName)}　${item.value == null ? "暂无数据" : fmtNum(item.value)}`);
          });
          return lines.join("<br>");
        };
        const chartSeries = [];
        if (includeAll) {
          chartSeries.push({
            name: "全部论文", type: "bar", data: periods.map((p) => valOf("all", p)), yAxisIndex: 1,
            barMaxWidth: 26, itemStyle: { color: PS.PALETTE.allBarEdge, borderWidth: 1,
              borderColor: PS.PALETTE.edge, borderRadius: [3, 3, 0, 0] }, z: 1,
          });
        }
        for (const topicKey of PS.TOPIC_ORDER) {
          if (!series.topics.includes(topicKey)) continue;
          const color = PS.topicColor(topicKey);
          chartSeries.push({
            name: `${PS.topicLabel(topicKey)} (${topicKey})`, type: "line", data: periods.map((p) => valOf(topicKey, p)),
            connectNulls: false, symbol: "circle", symbolSize: 6,
            itemStyle: { color, borderColor: PS.PALETTE.paper, borderWidth: 1.5 }, lineStyle: { color, width: 2.2 }, z: 3,
          });
        }
        const topicAxis = PS.charts.valueAxis({ name: "主题记录数", min: 0, nameTextStyle: { color: PS.PALETTE.label, fontSize: 11 } });
        const allAxis = PS.charts.valueAxis({ name: "全部论文", min: 0, splitLine: { show: false }, nameTextStyle: { color: PS.PALETTE.label, fontSize: 11 } });
        opt.yAxis = includeAll ? [topicAxis, allAxis] : topicAxis;
        opt.series = chartSeries;
        instance.setOption(opt, true);
        const modeText = granularity === "yearly" ? (isSingleYear ? "年度单年汇总" : "年度") : "月度";
        const marks = periods.map((p, i) => `${labels[i]}${partialInfo.coverage[p] ? `（${partialInfo.coverage[p].text}）` : ""}`).join("、");
        el.setAttribute("aria-label", `时间趋势（${modeText}${includeAll ? "，含全量柱" : ""}）：${marks}，共 ${periods.length} 个时间点，${chartSeries.length} 条序列；缺失值处折线断开。`);
      }

      function renderKeywordChart() {
        const el = document.getElementById("an-keywords");
        if (!el) return;
        const scope = PS.state.keywords.scope;
        const items = ((e6.keywords && e6.keywords[scope]) || [])
          .map((i) => ({ keyword: String(i.keyword || ""), count: parseCount(i.count) }))
          .filter((i) => i.keyword && i.count != null)
          .slice(0, PS.state.keywords.top_k)
          .reverse();
        // 为每个词留一行，避免 Top-k 增大时数值相互覆盖。
        el.style.minHeight = (48 + 21 * items.length) + "px";
        const instance = PS.charts.chart("an-keywords", renderKeywordChart);
        if (!instance) return;
        const color = scope === "title" ? PS.PALETTE.cyan : PS.PALETTE.purple;
        const opt = PS.charts.baseOption();
        opt.grid = { left: 8, right: 64, top: 16, bottom: 8, containLabel: true };
        opt.xAxis = PS.charts.valueAxis({ axisLabel: {
          color: PS.PALETTE.label, fontSize: 12, hideOverlap: true, formatter: fmtNum,
        } });
        opt.yAxis = PS.charts.categoryAxis(items.map((i) => i.keyword), {
          axisLabel: { color: PS.PALETTE.text, fontSize: 12, width: 88, overflow: "truncate", interval: 0 },
        });
        opt.tooltip.valueFormatter = (v) => fmtNum(v);
        opt.series = [{
          type: "bar", data: items.map((i) => i.count), barMaxWidth: 18, itemStyle: { color, borderRadius: [0, 4, 4, 0] },
          label: { show: true, position: "right", color: PS.PALETTE.text, fontSize: 11.5, formatter: (p) => fmtNum(p.value) },
        }];
        instance.setOption(opt, true);
        el.setAttribute("aria-label", `关键词 Top-${items.length}（${scope === "title" ? "仅标题" : "标题+摘要"}）：${items.slice().reverse().map((i) => `${i.keyword} ${fmtNum(i.count)}`).join("，")}`);
      }

      main.querySelectorAll("[data-gran]").forEach((btn) => {
        btn.addEventListener("click", () => {
          PS.state.trend.granularity = btn.dataset.gran;
          main.querySelectorAll("[data-gran]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.gran === PS.state.trend.granularity)));
          renderTrendChart();
        });
      });
      const allBox = document.getElementById("an-all");
      if (allBox) allBox.addEventListener("change", () => { PS.state.trend.include_all = allBox.checked; renderTrendChart(); });
      renderTrendChart();
      const scopeSel = document.getElementById("an-kw-scope");
      if (scopeSel) scopeSel.addEventListener("change", (event) => { PS.state.keywords.scope = event.target.value; renderKeywordChart(); });
      const topkSel = document.getElementById("an-kw-topk");
      if (topkSel) topkSel.addEventListener("change", (event) => { PS.state.keywords.top_k = Number(event.target.value); renderKeywordChart(); });
      renderKeywordChart();
    }
  };

  function keywordApiUrl(rp) {
    const qp = new URLSearchParams();
    if (rp.kw_scope) qp.set("scope", rp.kw_scope);
    if (rp.kw_field) qp.set("field", rp.kw_field);
    if (rp.threshold) qp.set("threshold", rp.threshold);
    if (rp.range) qp.set("range", rp.range);
    if (rp.term) qp.set("term", rp.term);
    else if (rp.phrase) qp.set("phrase", rp.phrase);
    const qs = qp.toString();
    return "/api/analysis/keyword-change" + (qs ? "?" + qs : "");
  }

  /* 共享「数据与方法」折叠区内容（口径、来源绑定、快照策略与样本限制）。 */
  function methodHtml({ meta, e6, cross, kwPayload, prov, provState, win, rp, view }) {
    const KW = PS.keywordChange;
    const ds = (meta && meta.dataset) || {};
    const snap = (meta && meta.provenance && meta.provenance.e6) || prov || {};
    const policy = (meta && meta.snapshot_policy) || null;
    const rule = (kwPayload && kwPayload.rule) || (cross && cross.rule) || (e6 && e6.topic_distribution && e6.topic_distribution.topic_assignment_rule) || null;
    const limits = (kwPayload && Array.isArray(kwPayload.limits)) ? kwPayload.limits : DEFAULT_LIMITS;
    const tok = (kwPayload && kwPayload.tokenizer) || null;
    const bindingRows = [
      ["数据集", `${esc(ds.clean_file || "—")} · SHA-256 <code>${esc(String(ds.sha256 || "").slice(0, 16))}…</code> · ${fmtNum(ds.record_count)} 条 · 发布窗口 ${esc(shortDate(ds.min_published_at))} – ${esc(shortDate(ds.max_published_at))}`],
      ["E6 运行", `当前快照 <code>${esc(snap.run_dir || "不可用")}</code> · 状态 ${esc(snap.state || "unavailable")} · ${esc(snap.label || "")}`],
      ["快照策略", policy ? esc(policy.note || "") : "动态服务启动 / 静态构建时固定同一份 E6 快照（运行 + 主题规则）。"],
      ["主题规则", rule ? `${esc((rule.categories || []).join("、") || "—")} · 关键词（E6 短语）${esc((rule.keyword_phrases || []).join(" / ") || "—")} · 来源 ${esc(rule.source || "—")}` : "—"],
      ["时间窗口", `${esc(shortDate(win.min_published_at))} – ${esc(shortDate(win.max_published_at))}（UTC 发布月；首尾残月以 * 标注并按部分月处理）`],
    ];
    const tokenizerLine = tok
      ? `分词规则 <code>${esc(tok.version)}</code>：正则 <code>${esc(tok.regex)}</code>，统一小写，长度 ${tok.max_length != null ? `${esc(String(tok.min_length))}–${esc(String(tok.max_length))} 字符（超长连续字母串整词元忽略，不截断）` : `≥ ${esc(String(tok.min_length))}`}，停用词 ${esc(String(tok.stopword_count))} 个（停用词 SHA-256 <code>${esc(String(tok.stopwords_sha256 || "").slice(0, 16))}…</code>），不做词干化；${esc(tok.match || "")}`
      : "关键词变化（view=keywords）提供分词规则版本 kw-tokenize-v2（正则、小写、长度 2–80 字符、停用词全表与停用词摘要；超长连续字母串整词元忽略、不截断）、DF 与每千篇公式；打开该页签时加载。";
    return `
      <h3>来源绑定与快照策略</h3>
      <div class="table-wrap"><table class="facts">
        <tbody>${bindingRows.map(([k, v]) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join("")}</tbody>
      </table></div>
      <h3>口径说明</h3>
      <ul class="def-list">
        <li><strong>主题口径</strong>：五组主题 = 4 个 arXiv 分类（按 <code>categories</code> 任一命中）+ E6 生成式 AI 关键词组（标题或摘要命中 E6 关键词短语，大小写无关）；一篇论文可命中多组，各组独立计数，占比之和可超过 100%。分类与关键词组含义不同，不能直接等同跨学科合作。</li>
        <li><strong>主题交叉</strong>：交集为同时命中两组的去重篇数；并集 = A + B − 交集；Jaccard = 交集 ÷ 并集（空并集为未知）；占各组比例分母分别为两组篇数（对称关系，条件占比一般不对称）。不同组对交集可能重叠，不能相加作为净增量。</li>
        <li><strong>关键词文档频次 DF</strong>：某月、某范围内命中该词元（或短语）的不同 paper_id 数；标题重复多次或同时出现在标题与摘要中均只计一篇。与 E6 原关键词 Top-k 的出现次数（TF）口径不同。</li>
        <li><strong>每千篇指标</strong>：1000 × DF ÷ 当月该范围内去重论文总数（分母随范围改变）；升降按「本月每千篇 − 上月每千篇」排序（整数分子比较，并列按当月 DF 降序、词项字典序）。上月 DF 为 0 且当月有命中称「上月未出现」，不称首次出现或无限增长；分母为 0、缺月时明确未知，不补 0。</li>
        <li><strong>阈值与比较范围</strong>：两月合计 DF ≥ 阈值（默认 10，可选 10 / 20 / 50）仅作展示门槛，不是显著性标准；阈值以下可用手动查词。默认比较最近两个连续、非边界且分母有效的发布月；部分月与分母为 0 的月份不纳入比较；缺少有效相邻月时显示单月统计。</li>
        <li><strong>短语追踪</strong>：与 E6 原匹配函数同口径（标题 + 空格 + 摘要合并后大小写无关子串，不要求词元边界），与单词榜词元集合口径不同；预设短语来自当前 E6 规则；短语组命中按论文求并集。</li>
        <li><strong>分词与停用词</strong>：${tokenizerLine}</li>
        <li><strong>静态构建包支持范围</strong>：静态版按需加载 <code>data/keyword_change.json</code>（榜单与手动查词聚合，收录各范围 × 字段 × 比较范围 × 阈值下前 50 名候选词）与 <code>data/keyword_index.json</code>（候选词与 E6 预设短语的命中索引）；未收录词元/短语在静态版无法精确查询，不会退回普通关键词子串检索；动态版支持任意有效词元与短语的手动查询。</li>
      </ul>
      <h3>样本限制</h3>
      <ul class="def-list">${limits.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
      <h3>数据来源</h3>
      <ul class="def-list">
        <li>E6 主题分布 / 时间趋势 / 关键词 Top-k：<code>data/results/E6/&lt;运行编号&gt;/</code>（只读真实运行输出，不在前端重算）。</li>
        <li>主题交叉：动态 <code>GET /api/analysis/topic-cross</code> 或静态 <code>bundle.topic_cross</code>（构建期 / 启动期由当前数据集与固定主题规则聚合，不读取 E6 输出计数）。</li>
        <li>关键词升降：动态 <code>GET /api/analysis/keyword-change</code>（首次请求构建索引并缓存，绑定数据集摘要 / E6 运行 / 主题规则 / 分词规则版本；榜单按范围·字段·月份·阈值做有限容量缓存）或静态 <code>data/keyword_change.json</code>（按需加载，先核验文件清单字节数与 SHA-256；命中索引 <code>data/keyword_index.json</code> 同法核验；异版/截断/旧包缺清单/浏览器缺 SHA-256 能力时明确拒绝，不渲染错位结果）。</li>
      </ul>`;
  }
})();
