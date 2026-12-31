/* PaperScope · Discovery 论文探索（Phase 2A 联动 + Phase 2B-1 来源核验/表单校验修复）。
 * - URL 是筛选状态的唯一来源：router 白名单解析/校验参数（q、category、date_from、date_to、
 *   groups、group_mode、sort、page、page_size、genai_keywords），本视图重置后套用；
 *   用户搜索/翻页/重置用 history.pushState 更新地址（不触发 hashchange，不重复渲染）。
 * - 表单提交与 URL 共用 PS.router.validateDiscoveryFilters 校验：超长关键词、反向日期等
 *   给出具体错误、聚焦输入框、保留上一组合法结果与地址，不发出与地址不一致的请求；
 *   通过后以同一份归一化参数生成 URL、请求与生效条件。
 * - 研究总览 / 主题交叉分析联动：链接的来源描述（from/topic/month/origin_series 或
 *   scope/cell/range/matrix/snap/run）与当前证据（E6 / 主题交叉分析）分开保存；
 *   仅在有来源上下文时读取证据（普通搜索不增加请求），按当前证据核对状态、月份、
 *   原图系列、日期/分类/关键词组与额外 q，无法核对时明确「当前无法核对原图」。
 * - 原图系列单独保存 origin_series：改分类后刷新不会改写原图名称；旧链接缺少
 *   origin_series 且已调整时显示「已调整筛选，原图条件不完整」，不猜测。
 * - 保留路由 token + 每次 loadPage 递增序号 seq 与 AbortController：只有最新请求能更新结果；
 *   证据异步响应同样受 token 保护，不覆盖新路由。
 * - 无效日期、反向区间、越界页码均有可见提示；越界页码改为最后一页/第 1 页，不静默扩大范围。
 * - 静态站只提供可选的浏览器本地操作，摘要按需读取或按明确条件扫描。
 */
(function () {
  "use strict";
  const PS = window.PS;
  const { esc, fmtNum, shortDate, firstAuthors } = PS;

  const SORT_LABELS = { published_desc: "发布时间 ↓", published_asc: "发布时间 ↑", relevance: "相关度", "": "文件顺序" };
  const advanced = {title:"标题包含", author:"作者姓名包含", paper_id:"arXiv 编号精确匹配"};

  async function renderPaper(main, token, id) {
    const back = '<a class="btn small" href="#/discovery">论文探索</a>';
    let paper;
    try {
      paper = await PS.api("/api/papers/" + encodeURIComponent(id));
    } catch (err) {
      if (!PS.router.stale(token)) main.innerHTML = `${back}<p role="alert" class="note warn">${esc(err.message)}</p>`;
      return;
    }
    if (PS.router.stale(token)) return;
    main.innerHTML = `<article class="card paper-full">
      <div class="actions">${back}${PS.reading.start(id)}<a class="btn small" href="https://arxiv.org/abs/${encodeURIComponent(id).replace("%2F","/")}" target="_blank" rel="noopener noreferrer">arXiv 原文 ↗</a>
        <button class="btn small" id="paper-tools">查看详情与 BibTeX</button></div>
      <h1>${esc(paper.title)}</h1>
      <p class="muted">${esc((paper.authors || []).join(", ") || "作者未知")}</p>
      <p>${esc(id)} · ${esc((paper.categories || []).join(" / "))} · 来源 ${esc(paper.source || "未知")}</p>
      <p>发布 ${esc(shortDate(paper.published_at))} · 更新 ${esc(shortDate(paper.updated_at))} · 版本 ${esc(paper.version ?? "—")}</p>
      <div class="ai-reading"></div>
      <h2>摘要</h2><div class="abstract">${esc(paper.abstract || "（无摘要）")}</div>
      <h2>相关论文</h2>
      <p class="muted">至少两个标题词元相同，或至少一个标题词元和一个分类相同。依次按共同词元数、共同分类数、发布时间降序，展示前五篇。</p>
      <div id="paper-related" aria-live="polite">正在比对标题与分类…</div></article>`;
    main.querySelector("#paper-tools").onclick = e => PS.ui.openDetail(id, e.currentTarget);
    PS.reading.bind(main);
    PS.semantic.bindSummary(main.querySelector(".ai-reading"), paper);
    const box = main.querySelector("#paper-related");
    try {
      const data = await PS.api("/api/papers?related_to=" + encodeURIComponent(id) + "&page_size=5");
      if (PS.router.stale(token)) return;
      box.innerHTML = data.items.map(row => `<div class="related-item">
        <a href="${esc(PS.router.buildHash("discovery",{detail:row.paper_id}))}">${esc(row.title)}</a>
        <p class="muted">共同标题词元 ${esc(row.shared.terms.join("、"))} · 共同分类 ${esc(row.shared.categories.join("、") || "无")}</p>
        </div>`).join("") || "当前样本没有符合上述条件的其他论文。";
    } catch (err) { box.textContent = "相关论文加载失败：" + err.message; }
  }
  const PAGE_SIZES = [10, 20, 50];

  PS.views = PS.views || {};
  PS.views.discovery = async function renderDiscovery(main, token) {
    const meta = await PS.loadMeta();
    const route = PS.router.currentRoute ? PS.router.currentRoute() : { params: {}, issues: [] };
    const rp = (route && route.params) || {};
    if (PS.router.stale(token)) return;
    if (rp.trail) return PS.reading.render(main, token, rp);
    if (rp.detail) return renderPaper(main, token, rp.detail);
    const routeIssues = (route && Array.isArray(route.issues)) ? route.issues : [];
    const b = PS.state.browse;

    /* URL → 视图状态：先清掉全部旧条件（联动进入不会带入无关旧搜索条件），再套用已校验参数 */
    b.q = rp.q || "";
    b.includeAbstract = !!(b.q && rp.include_abstract === "1");
    for (const key of Object.keys(advanced)) b[key] = rp[key] || "";
    b.category = rp.category || "";
    b.date_from = rp.date_from || "";
    b.date_to = rp.date_to || "";
    b.groups = rp.groups || "";
    b.group_mode = rp.group_mode === "only" || rp.group_mode === "multi" ? rp.group_mode : "all";
    b.sort = rp.sort === "file" ? "" : rp.sort || "published_desc";
    b.page = Number(rp.page) > 0 ? Number(rp.page) : 1;
    b.page_size = Number(rp.page_size) > 0 ? Number(rp.page_size) : 20;
    b.genai_keywords = rp.genai_keywords === "1";
    // Phase 2B-2：精确词元 / 短语筛选（关键词变化联动或直接 URL 精确筛选）
    b.term = rp.term || "";
    b.phrase = rp.term ? "" : (rp.phrase || "");
    b.kw_field = b.term ? (rp.kw_field === "title" ? "title" : "title_plus_abstract")
      : (b.phrase ? (rp.kw_field === "title" ? "title" : (rp.kw_field ? "title_plus_abstract" : "")) : "");

    /* 联动上下文：来源描述仅来自 URL；原图系列（origin_series）与当前筛选分开保存。
     * 旧链接（无 origin_series 且未标 adjusted）才从链接初始筛选推断原图系列；
     * 已调整的旧链接若缺 origin_series，原图条件不完整 → 不猜测。 */
    const rawUrlFilters = {
      title:b.title, author:b.author, paper_id:b.paper_id,
      q: rp.q || "", category: rp.category || "",
      date_from: rp.date_from || "", date_to: rp.date_to || "",
      genai_keywords: rp.genai_keywords === "1",
      groups: rp.groups || "", group_mode: rp.group_mode || "all",
      term: b.term, phrase: b.phrase, kw_field: b.kw_field,
    };
    let linkCtx = null;
    if (rp.from === "overview" && rp.topic) {
      let originSeries = rp.origin_series || null;
      if (!originSeries && rp.adjusted !== "1") {
        originSeries = PS.linkage.inferLegacyOriginSeries(rawUrlFilters);
      }
      linkCtx = {
        from: "overview",
        topic: rp.topic, // 返回分析时恢复的图表主题（点「全部论文」时仍是当时图表所选主题）
        metric: rp.metric === "share" ? "share" : "count",
        month: rp.month || null,
        expect: rp.expect != null ? Number(rp.expect) : null,
        partial: rp.partial === "1",
        adjusted: rp.adjusted === "1",
        originSeries,
        snap: rp.snap || null,
        run: rp.run || null,
      };
    } else if (rp.from === "analytics" && rp.topic && rp.scope && rp.cell && rp.month) {
      linkCtx = {
        from: "analytics",
        topic: rp.topic,
        month: rp.month,
        expect: rp.expect != null ? Number(rp.expect) : null,
        partial: rp.partial === "1",
        adjusted: rp.adjusted === "1",
        scope: rp.scope,
        cell: rp.cell,
        returnCell: rp.return_cell || null,
        matrix: rp.matrix === "jaccard" ? "jaccard" : "count",
        range: rp.range || null,
        snap: rp.snap || null,
        run: rp.run || null,
      };
    } else if (rp.from === "keywords" && rp.month && rp.kw_scope && rp.kw_field
      && (rp.term || rp.phrase || rp.origin_term || rp.origin_phrase)) {
      // Phase 2B-2.1：来源精确条件（origin_term / origin_phrase）与活动筛选（term / phrase）独立保存。
      // 清除精确筛选后活动 term/phrase 为空，但 origin_term/origin_phrase 仍保留来源；
      // 旧链接（无 origin_*）以活动 term/phrase 作为来源（向后兼容）。
      const sourceTerm = rp.origin_term || rp.term || null;
      const sourcePhrase = sourceTerm ? null : (rp.origin_phrase || rp.phrase || null);
      linkCtx = {
        from: "keywords",
        topic: null,
        month: rp.month,
        expect: rp.expect != null ? Number(rp.expect) : null,
        partial: rp.partial === "1",
        adjusted: rp.adjusted === "1",
        kwScope: rp.kw_scope,
        kwField: rp.kw_field,
        range: rp.range || null,
        threshold: rp.threshold ? Number(rp.threshold) : 10,
        term: sourceTerm,
        phrase: sourcePhrase,
        snap: rp.snap || null,
        run: rp.run || null,
      };
    }
    const fromRadar = linkCtx?.from === "keywords" && rp.radar;
    const backHref = fromRadar ? PS.router.buildHash("overview", {radar:rp.radar}) : linkCtx
      ? (linkCtx.from === "analytics" || linkCtx.from === "keywords"
        ? PS.router.buildHash("analytics", PS.linkage.analyticsReturnParams(linkCtx))
        : PS.router.buildHash("overview", PS.linkage.overviewReturnParams(linkCtx)))
      : "#/overview";

    const categoriesResp = await PS.api("/api/categories?limit=200");
    if (PS.router.stale(token)) return;
    const categories = (categoriesResp && categoriesResp.items) || [];
    const caps = (meta && meta.capabilities) || {};
    const fieldNames = { title: "标题", abstract: "摘要", authors: "作者", categories: "分类", paper_id: "编号" };
    const searchNames = (caps.search_fields || ["title", "abstract"]).map((f) => fieldNames[f] || f).join("、");
    const isStatic = PS.STATIC || (meta && meta.mode === "static_readonly");
    const scopeText = caps.abstract_search
      ? "默认检索标题、作者、分类与编号，可勾选摘要"
      : `默认检索：${searchNames}（不含摘要）`;
    const role = (PS.identity && PS.identity.role) || "readonly";
    const roleName = PS.roleLabel(role);
    const canWrite = PS.canWrite() || !!PS.localLibrary?.active();
    // 严格 === true：旧静态包（含 Phase 1.1 有 meta 但缺能力键）按不支持处理，不展示「已匹配」。
    const genaiSupported = caps.genai_keywords_filter === true;
    const topicCrossSupported = caps.topic_cross === true;
    const keywordSupported = caps.keyword_change === true;
    let capHint;
    if (PS.campus) {
      capHint = canWrite ? "收藏、订阅和科研笔记保存在当前账号中。" : "登录后可收藏、订阅并在论文详情中记录科研笔记。";
    } else if (isStatic) {
      capHint = PS.localLibrary?.supported() ? (canWrite ? "本机文献库已开启。收藏、已读和订阅仅保存在本浏览器。" : "开启本机文献库后可收藏、标记已读和订阅。")
        : "静态只读快照：不提供订阅 / 已读 / 收藏写入，也不请求用户态接口。";
    } else if (canWrite) {
      capHint = `当前演示身份：${roleName}（readonly/admin）· 可执行订阅 / 已读 / 收藏（写入隔离用户态存储）。`;
    } else if (caps.user_state_configured === false) {
      capHint = `当前演示身份：${roleName} · 未配置用户态存储，订阅 / 已读 / 收藏不可用。`;
    } else if (role === "none") {
      capHint = `当前演示身份：${roleName}（none）· 无权访问，所有请求将被拒绝。`;
    } else {
      capHint = `当前演示身份：${roleName} · 当前配置下个人操作不可用。`;
    }
    const subtitle = isStatic
      ? "默认检索标题、作者、分类与编号，不检索摘要。可组合筛选条件，选择多篇论文下载 BibTeX。"
      : "在正式 clean 数据集中检索、筛选与排序论文元数据，查看详情、导出 BibTeX；订阅 / 已读 / 收藏经请求头演示身份写入加密用户态。";
    const chips = [PS.ui.snapshotChip(), PS.ui.chip(esc(scopeText))];
    if (!isStatic) chips.push(PS.ui.chip(`当前身份：${esc(roleName)}`));

    /* 不可用/被忽略的链接参数：可见提示（不静默忽略，也不静默扩大范围）。
     * 路由 issue 代码（reversed_range / invalid_date / invalid_q / unknown_param 等）
     * 统一由 PS.router.issueText 转成文字，URL 与表单共用同一校验来源。 */
    const baseNotices = routeIssues.map((issue) => PS.router.issueText(issue));
    if (b.genai_keywords && !genaiSupported) {
      baseNotices.push("当前构建包不支持 genai_keywords 等价筛选（缺少 E6 短语派生标记），已忽略该条件并显示未按该主题筛选的结果；请改用完整版或重新构建静态站。");
      b.genai_keywords = false;
    }
    if (b.groups && !topicCrossSupported) {
      baseNotices.push("当前构建包不支持主题交叉组合筛选（缺少 topic_cross 能力或派生标记）：不会悄悄放宽为未筛选的更大集合，列表不会执行；请重新构建静态站或使用完整版。");
    }
    if ((b.term || b.phrase) && !keywordSupported) {
      baseNotices.push("当前构建包不支持关键词精确筛选（缺少 keyword_change 能力或命中索引）：不会悄悄退回为普通关键词子串检索，列表不会执行；请重新构建静态站或使用完整版。");
    }
    let pageNotice = null;
    let formIssues = [];

    const categoryOptions = [];
    if (b.category && !categories.some((c) => c.category === b.category)) {
      categoryOptions.push(`<option value="${esc(b.category)}" selected>${esc(b.category)}（链接指定）</option>`);
    }
    for (const c of categories) {
      categoryOptions.push(`<option value="${esc(c.category)}" ${b.category === c.category ? "selected" : ""}>${esc(c.category)}（${fmtNum(c.count)}）</option>`);
    }

    main.innerHTML = `
      ${PS.ui.pageHeader({
        eyebrow: "研究工作台 · DISCOVERY",
        title: "论文探索",
        subtitle,
        chips,
        caliber: "口径：列表为当前 clean 数据集的摘要字段（不含摘要正文）· <code>q</code> 为大小写无关子串匹配 · 默认按 <code>published_at</code> 倒序 · 分类按 <code>categories</code> 任一分类命中 · 日期按 UTC 发布日含首尾日 · 组合筛选按 E6 五组主题同口径",
      })}
      <div class="note warn" id="br-notice" role="alert" hidden></div>
      <form class="filters card" id="br-form" role="search" aria-label="论文筛选" novalidate>
        <label class="control control-grow">关键词
          <input id="br-q" type="search" value="${esc(b.q)}" placeholder="如 diffusion、agentic（匹配标题 / 作者 / 分类 / 编号）" autocomplete="off">
        </label>
        <label class="control">分类
          <select id="br-cat">
            <option value="">全部分类</option>
            ${categoryOptions.join("")}
          </select>
        </label>
        <label class="control">发布从<input id="br-from" type="date" value="${esc(b.date_from)}"></label>
        <label class="control">到<input id="br-to" type="date" value="${esc(b.date_to)}"></label>
        <label class="check br-genai" title="按 E6 规定的关键词短语匹配标题与摘要（与 E6 主题 genai_keywords 同口径，不是普通关键词框）">
          <input type="checkbox" id="br-genai"${b.genai_keywords ? " checked" : ""}${genaiSupported ? "" : " disabled"}> 生成式 AI 关键词（E6 短语）
        </label>
        <label class="control">排序
          <select id="br-sort">
            <option value="published_desc" ${b.sort === "published_desc" ? "selected" : ""}>发布时间 ↓（最新收录）</option>
            <option value="published_asc" ${b.sort === "published_asc" ? "selected" : ""}>发布时间 ↑</option>
            <option value="relevance" ${b.sort === "relevance" ? "selected" : ""}>相关度 ↓</option>
            <option value="" ${b.sort === "" ? "selected" : ""}>文件顺序</option>
          </select>
        </label>
        <label class="control">每页
          <select id="br-size">${PAGE_SIZES.map((s) => `<option value="${s}" ${b.page_size === s ? "selected" : ""}>${s}</option>`).join("")}</select>
        </label>
        <details id="br-advanced" ${Object.keys(advanced).some(key => b[key]) ? "open" : ""}>
          <summary>高级检索 · 标题、作者、编号</summary>
          <div class="advanced-fields">${Object.entries(advanced).map(([key,label]) => `<label class="control">${label}
            <input type="search" id="br-${key}" value="${esc(b[key])}" autocomplete="off"></label>`).join("")}</div>
          <p class="hint">条件同时生效。相关度优先使用标题条件，其次使用关键词或精确筛选。标题完全匹配、前缀匹配、包含、其他依次排列，同级按发布时间倒序。</p>
        </details>
        ${!isStatic || meta?.browser_features?.abstract_scan ? `<label class="check br-abstract"><input type="checkbox" id="br-abstract" ${b.includeAbstract?"checked":""}>关键词也搜摘要${isStatic?"（首次加载全部摘要）":""}</label>` : ""}
        <div class="filter-actions">
          <button type="submit" class="btn primary" id="br-search">搜索</button>
          <button type="button" class="btn" id="br-reset">重置</button>
        </div>
      </form>
      <p class="caps-hint" id="br-caps">${esc(capHint)} ${PS.localLibrary?.supported()?'<a href="#/library">我的文献 →</a>':""}</p>
      <div class="result-head" id="br-head">
        <div class="result-head-main">
          <div class="result-summary" id="br-summary" aria-live="polite">加载中…</div>
          <a class="btn small result-back" id="br-back" href="${esc(backHref)}">${fromRadar ? "返回研究总览" : "返回分析"}</a>
        </div>
        <div class="result-filters" id="br-filters"><span class="filter-text">已生效筛选：</span></div>
        <div class="result-context" id="br-context" aria-live="polite"></div>
      </div>
      <div id="br-results" class="paper-list"><p class="spin">加载中…</p></div>
      <div id="br-pager" class="pager"></div>`;

    const resultsEl = document.getElementById("br-results");
    const pagerEl = document.getElementById("br-pager");
    const summaryEl = document.getElementById("br-summary");
    const filtersEl = document.getElementById("br-filters");
    const contextEl = document.getElementById("br-context");
    const noticeEl = document.getElementById("br-notice");
    const genaiBox = document.getElementById("br-genai");

    let seq = 0;                 // 同页请求序号：只有最新请求可以更新本页状态
    let activeController = null; // 动态模式可中止旧请求；静态分支由序号保护
    let lastTotal = null;
    let lastFailed = false;
    let evidence = null;
    let evidenceLoading = false;

    function issueText(issue) { return PS.router.issueText(issue); }

    function renderNotices() {
      if (!noticeEl) return;
      const texts = baseNotices.slice();
      if (pageNotice) texts.push(pageNotice);
      let html = "";
      if (texts.length) {
        html += `<strong>链接与分页提示：</strong><ul class="plain-list">${texts.map((t) => `<li>· ${esc(t)}</li>`).join("")}</ul>`;
      }
      if (formIssues.length) {
        html += `<strong>筛选条件未应用：</strong><ul class="plain-list">${formIssues.map((issue) => `<li>· ${esc(PS.router.issueText(issue, "form"))}（尚未应用新条件，已保留上一组合法结果）</li>`).join("")}</ul>`;
      }
      noticeEl.hidden = html === "";
      noticeEl.innerHTML = html;
    }

    function groupModeLabel(mode) {
      return mode === "only" ? "仅命中该组" : mode === "multi" ? "该组且至少命中其他一组" : "同时命中";
    }
    function groupsFilterText() {
      if (!b.groups) return "";
      const names = b.groups.split(",").map((k) => `${PS.topicLabel(k)}（${k}）`).join(" 与 ");
      if (b.group_mode === "only") return `主题组合：仅命中 ${names}（五组内）`;
      if (b.group_mode === "multi") return `主题组合：${names} 且至少命中其他一组（五组内）`;
      return `主题组合：${names}（${groupModeLabel("all")}）`;
    }
    function kwFieldText(field) { return field === "title" ? "仅标题" : "标题+摘要"; }
    function exactFilterText() {
      if (b.term) return `词元「${b.term}」（${kwFieldText(b.kw_field)}，完整词元相等）`;
      if (b.phrase) return `短语「${b.phrase}」（E6 匹配：标题+摘要大小写无关子串）`;
      return "";
    }
    function activeFilterText() {
      const bits = [];
      bits.push(b.q ? `关键词「${b.q}」${b.includeAbstract?"（含摘要）":""}` : "关键词：未限制");
      for (const [key,label] of Object.entries(advanced)) if (b[key]) bits.push(label + "「" + b[key] + "」");
      bits.push(b.category ? `分类 ${b.category}` : "分类：全部");
      if (b.genai_keywords) bits.push("主题：生成式 AI 关键词（E6 短语）");
      if (b.groups) bits.push(groupsFilterText());
      if (b.term || b.phrase) bits.push(exactFilterText());
      if (b.date_from || b.date_to) bits.push(`发布 ${b.date_from || "最早"} 至 ${b.date_to || "最新"}`);
      else bits.push("发布日期：不限");
      bits.push(`排序：${SORT_LABELS[b.sort] || b.sort}`);
      bits.push(`每页 ${b.page_size}`);
      return bits.join(" · ");
    }

    function renderHead(total, page, state) {
      if (summaryEl) {
        if (state === "loading") summaryEl.textContent = "正在加载…";
        else if (total == null) summaryEl.textContent = "—";
        else summaryEl.innerHTML = `共 <b>${fmtNum(total)}</b> 条 · 第 ${page} / ${Math.max(1, Math.ceil(total / b.page_size))} 页`;
      }
      if (filtersEl) {
        // 已生效筛选：来自已提交到 state 的筛选条件（不是输入框里尚未提交的草稿）
        const clearBtn = b.groups && topicCrossSupported
          ? ` <button type="button" class="btn small" id="br-clear-groups">清除组合筛选</button>` : "";
        const clearExact = (b.term || b.phrase) && keywordSupported
          ? ` <button type="button" class="btn small" id="br-clear-exact">清除精确筛选</button>` : "";
        filtersEl.innerHTML = `已生效筛选：<span class="filter-text">${esc(activeFilterText())}</span>${clearBtn}${clearExact}`;
        if (canWrite && state === "done") {
          const kw = b.q && b.q.length >= 2 && b.q.length <= 80
            ? '<button type="button" class="btn small" id="br-watch-word">订阅此关键词</button>' : "";
          const cat = b.category ? '<button type="button" class="btn small" id="br-watch-cat">订阅此领域</button>' : "";
          if (kw || cat) filtersEl.innerHTML += `<span class="lib-ops">${kw}${cat}<a href="#/library">管理订阅</a>仅保存所选单项条件${PS.STATIC && kw?"，关键词订阅匹配标题或摘要":""}</span>`;
        }
      }
    }

    function currentMembership() {
      return PS.linkage.membershipOf({
        title:b.title, author:b.author, paper_id:b.paper_id,
        q: b.q, category: b.category, date_from: b.date_from, date_to: b.date_to,
        genai_keywords: b.genai_keywords, groups: b.groups, group_mode: b.group_mode,
        term: b.term, phrase: b.phrase, kw_field: b.kw_field,
      });
    }
    /** 以「原图筛选定义」为准重算 adjusted（改回原图条件即恢复未调整；排序/每页不影响）。 */
    function syncAdjusted() {
      if (!linkCtx) return;
      const target = PS.linkage.sourceTarget(linkCtx);
      if (!target) return; // 原图条件不完整（旧链接）：保留原有 adjusted 语义
      linkCtx.adjusted = !PS.linkage.membershipEquals(currentMembership(), target.membership);
    }

    /* ---------- 来源证据（仅联动上下文读取；成功结果复用缓存，失败不缓存） ---------- */
    function keywordEvidenceUrl() {
      const p = new URLSearchParams();
      if (linkCtx.kwScope) p.set("scope", linkCtx.kwScope);
      if (linkCtx.kwField) p.set("field", linkCtx.kwField);
      if (fromRadar) {
        if (linkCtx.range) p.set("range", linkCtx.range);
        p.set("threshold", String(linkCtx.threshold));
      }
      if (linkCtx.term) p.set("term", linkCtx.term);
      else if (linkCtx.phrase) p.set("phrase", linkCtx.phrase);
      const qs = p.toString();
      return "/api/analysis/keyword-change" + (qs ? "?" + qs : "");
    }
    function loadEvidence(kind) {
      const st = PS.state.evidence || (PS.state.evidence = {});
      const url = kind === "analytics" ? "/api/analysis/topic-cross"
        : kind === "keywords" ? keywordEvidenceUrl() : "/api/analysis/e6";
      // 关键词证据按查询 URL 分键缓存（不同词项/范围不共用同一份 lookup）
      const cacheKey = kind === "keywords" ? `keywords|${url}` : kind;
      if (st[cacheKey] && st[cacheKey].data != null) return Promise.resolve(st[cacheKey]);
      if (st[cacheKey] && st[cacheKey].promise) return st[cacheKey].promise;
      const entry = { promise: null, data: null, ok: null, error: null };
      entry.promise = PS.api(url).then((data) => {
        entry.data = data; entry.ok = true; entry.promise = null; st[cacheKey] = entry; return entry;
      }, (err) => {
        entry.ok = false; entry.error = err; entry.data = null; entry.promise = null;
        if (st[cacheKey] === entry) delete st[cacheKey];
        return entry;
      });
      st[cacheKey] = entry;
      return entry.promise;
    }
    async function ensureEvidence() {
      if (!linkCtx) return;
      evidenceLoading = true;
      const kind = linkCtx.from === "keywords" ? "keywords"
        : (linkCtx.from === "analytics" ? "analytics" : "overview");
      const entry = await loadEvidence(kind);
      if (PS.router.stale(token)) return; // 旧路由的异步证据不得覆盖新路由
      evidence = kind === "overview"
        ? { kind: "overview", e6: entry.ok ? entry.data : null, error: entry.ok ? null : entry.error }
        : kind === "analytics"
          ? { kind: "analytics", payload: entry.ok ? entry.data : null, error: entry.ok ? null : entry.error }
          : { kind: "keywords", payload: entry.ok ? entry.data : null, error: entry.ok ? null : entry.error };
      evidenceLoading = false;
      renderContext(lastTotal, lastFailed);
    }

    function periodText(month, partial) {
      const base = PS.caliber.periodFullLabel(month, "month", partial);
      return partial ? `${base} · 部分月（仅覆盖部分日期）` : base;
    }
    function seriesLabel(series) {
      if (series === "all") return "全部论文";
      if (series === "genai_keywords") return `${PS.topicLabel("genai_keywords")}（genai_keywords）`;
      return `${PS.topicLabel(series)}（${series}）`;
    }
    function kwScopeName(key) {
      if (key === "all") return "全样本";
      if (key === "genai_keywords") return `${PS.topicLabel("genai_keywords")}（genai_keywords）`;
      return `${PS.topicLabel(key)}（${key}）`;
    }
    function originText(ctx) {
      const monthLabel = ctx.month
        ? periodText(ctx.month, ctx.partial)
        : "分析月份未记录";
      if (ctx.from === "keywords") {
        const itemTxt = ctx.term
          ? `词元「${ctx.term}」`
          : `短语「${ctx.phrase || "未记录"}」`;
        const fieldTxt = ctx.kwField === "title" ? "仅标题" : "标题+摘要";
        return `${monthLabel} · ${kwScopeName(ctx.kwScope)} · 字段 ${fieldTxt} · ${itemTxt}`;
      }
      if (ctx.from === "analytics") {
        const parts = String(ctx.cell || "").split("~");
        const a = parts[0]; const b = parts[1];
        const la = a ? `${PS.topicLabel(a)}（${a}）` : null;
        const lb = b ? `${PS.topicLabel(b)}（${b}）` : null;
        let desc;
        if (!a || !b) desc = "原图单元格未记录";
        else if (ctx.scope === "pair") desc = a === b ? la : `${la} × ${lb} 同时命中`;
        else if (ctx.scope === "only") desc = `仅命中 ${la}（五组内）`;
        else if (ctx.scope === "multi") desc = `${la} 且至少命中其他一组（五组内）`;
        else desc = la;
        return `${monthLabel} · ${desc}`;
      }
      if (!ctx.originSeries) return `${monthLabel} · 原图系列未记录`;
      return `${monthLabel} · ${seriesLabel(ctx.originSeries)}`;
    }
    function sourceNameOf(ctx) {
      // 文案：来自研究总览图表：…（overview）；来自主题交叉分析：…（analytics）；来自关键词变化分析：…（keywords）
      if (fromRadar) return rp.radar === "example" ? "首页示例" : "科研热点雷达";
      if (ctx.from === "keywords") return "关键词变化分析";
      return ctx.from === "analytics" ? "主题交叉分析" : "研究总览图表";
    }
    function adjustedPhraseOf(ctx) {
      if (ctx.from === "keywords") return "当前结果不再与关键词变化分析精确对应";
      return ctx.from === "analytics"
        ? "当前结果不再与主题交叉分析精确对应"
        : "当前结果不再与研究总览图表精确对应";
    }
    function filterSummaryText() {
      const bits = [];
      bits.push(b.q ? `关键词「${b.q}」` : "关键词未限制");
      for (const [key,label] of Object.entries(advanced)) if (b[key]) bits.push(label + "「" + b[key] + "」");
      bits.push(b.category ? `分类 ${b.category}` : "分类全部");
      if (b.genai_keywords) bits.push("生成式 AI 关键词组");
      if (b.groups) bits.push(groupsFilterText().replace(/^主题组合：/, "组合 "));
      if (b.term || b.phrase) bits.push(`精确 ${exactFilterText()}`);
      if (b.date_from || b.date_to) bits.push(`日期 ${b.date_from || "最早"} 至 ${b.date_to || "最新"}`);
      else bits.push("日期不限");
      return bits.join("，");
    }
    function oldLinkNotes(facts) {
      const notes = [];
      if (facts.oldExpectDiffers) {
        notes.push(`链接记录的图表命中 ${fmtNum(facts.urlExpect)} 篇与当前证据 ${fmtNum(facts.currentExpected)} 篇不同（旧链接差异）`);
      }
      if (facts.oldPartialDiffers) {
        notes.push(`链接记录的部分月标记与当前不一致（旧链接差异：当前为${facts.currentPartial ? "部分月" : "完整月"}）`);
      }
      return notes.length ? ` · ${notes.join("；")}` : "";
    }

    /**
     * 渲染来源上下文。区分：来源缺失/不完整、证据未核验、证明快照不同、筛选冲突、
     * 已调整、无法核对原图、与当前证据计数相符、不一致、加载中、失败。
     */
    function renderContext(actualTotal, failed) {
      if (!contextEl) return;
      if (!linkCtx) { contextEl.hidden = true; contextEl.textContent = ""; contextEl.className = "result-context"; return; }
      contextEl.hidden = false;
      const origin = originText(linkCtx);
      const sourceName = sourceNameOf(linkCtx);
      const expectRec = linkCtx.expect != null ? `图表命中 ${fmtNum(linkCtx.expect)} 篇` : "链接未记录命中数";
      let text; let cls = "result-context";
      let facts = null;
      if (!evidenceLoading) {
        facts = PS.linkage.evaluateLinkSource({
          ctx: linkCtx, filters: currentMembership(), evidence, meta: PS.meta,
        });
      }

      if (b.groups && !topicCrossSupported) {
        cls += " mismatch";
        text = `当前无法核对原图（当前构建包不支持主题交叉组合筛选，列表未执行）：${sourceName}记录为 ${origin} · ${expectRec}。`;
      } else if ((b.term || b.phrase) && !keywordSupported) {
        cls += " mismatch";
        text = `当前无法核对原图（当前构建包不支持关键词精确筛选，列表未执行）：${sourceName}记录为 ${origin} · ${expectRec}。`;
      } else if (failed) {
        cls += " mismatch";
        text = `来自${sourceName}：${origin} · ${expectRec} · 列表加载失败，无法核对。`;
      } else if (evidenceLoading) {
        text = actualTotal == null
          ? `来自${sourceName}：${origin} · ${expectRec} · 正在加载列表实际值与来源证据…`
          : `来自${sourceName}：${origin} · ${expectRec} · 正在核对当前来源证据… · 列表实际 ${fmtNum(actualTotal)} 篇`;
      } else if (facts && facts.adjusted && !facts.conflictUnflagged) {
        // 已调整筛选：加载列表期间也立即说明不再对应原图（不等待实际值）
        cls += " adjusted";
        if (!facts.target) {
          text = `已调整筛选，原图条件不完整（旧链接未记录原图系列/月份），无法核对原图；「返回分析」仍回到原图已记录的主题/月份；列表实际 ${actualTotal == null ? "正在加载…" : fmtNum(actualTotal) + " 篇"}。`;
        } else {
          const basis = facts.currentExpected != null ? fmtNum(facts.currentExpected) : (facts.urlExpect != null ? fmtNum(facts.urlExpect) : "未提供");
          text = `已调整筛选：${adjustedPhraseOf(linkCtx)}（原图：${origin}，图表命中 ${basis} 篇）${facts.currentExpected == null ? "" : "（按当前证据）"}${oldLinkNotes(facts)}；「返回分析」仍回到原图状态。${actualTotal == null ? " 列表实际值加载中…" : ""}`;
        }
      } else if (actualTotal == null) {
        text = `来自${sourceName}：${origin} · ${expectRec} · 正在加载列表实际值…`;
      } else if (linkCtx.from === "overview" && linkCtx.originSeries === "genai_keywords" && !genaiSupported) {
        // 旧静态包缺 genai 标记：不得展示原图已匹配（即使数量恰好相同）
        cls += " mismatch";
        text = `当前无法核对原图（当前构建包不含 genai_keywords 派生标记）：${sourceName}记录为 ${origin} · ${expectRec} · 列表实际 ${fmtNum(actualTotal)} 篇 —— 仍可检索，请以实际筛选结果为准。`;
      } else if (facts.conflictUnflagged) {
        cls += " mismatch";
        text = `来源标记与实际筛选冲突：链接标记原图为 ${origin}，但当前筛选为「${filterSummaryText()}」—— 当前结果不能视为原图；「返回分析」仍回到原图状态。`;
      } else if (!facts.target) {
        cls += " mismatch";
        text = `原图条件不完整，当前无法核对原图：${origin} · ${expectRec} · 列表实际 ${fmtNum(actualTotal)} 篇 —— 仍可检索，请以实际筛选结果为准。`;
      } else if (facts.evidenceState !== "verified" || facts.currentExpected == null) {
        cls += " mismatch";
        const reason = facts.evidenceLabel || "来源证据不可用";
        text = `当前无法核对原图（${reason}）：${sourceName}记录为 ${origin} · ${expectRec} · 列表实际 ${fmtNum(actualTotal)} 篇 —— 仍可检索，请以实际筛选结果为准。`;
      } else if (facts.snapshotStatus === "different") {
        if (actualTotal === facts.currentExpected) {
          cls += " mismatch";
          text = `链接来自另一快照（链接记录 ${linkCtx.expect != null ? fmtNum(linkCtx.expect) + " 篇" : "未记录"}；当前证据 ${fmtNum(facts.currentExpected)} 篇）：列表实际 ${fmtNum(actualTotal)} 篇，与当前证据计数相符；原始图表值无法按当前快照核对。`;
        } else {
          cls += " mismatch";
          text = `链接来自另一快照且与当前证据不一致（链接记录 ${linkCtx.expect != null ? fmtNum(linkCtx.expect) + " 篇" : "未记录"}；当前证据 ${fmtNum(facts.currentExpected)} 篇；列表实际 ${fmtNum(actualTotal)} 篇）—— 保留列表实际值，请以实际筛选结果为准。`;
        }
      } else if (actualTotal === facts.currentExpected) {
        const bound = facts.snapshotStatus === "bound";
        const basis = linkCtx.from === "analytics" ? "当前主题交叉分析计数（E6 同口径）"
          : linkCtx.from === "keywords" ? "当前关键词变化分析计数（词元 DF）" : "当前 E6 计数";
        const hitWord = linkCtx.from === "analytics" ? "当前分析命中"
          : linkCtx.from === "keywords" ? (linkCtx.term ? "当前词元命中" : "当前短语命中") : "当前 E6 命中";
        const bindText = bound ? "已绑定当前快照" : "链接未绑定快照";
        text = `与${basis}相符（${bindText}）：来自${sourceName} · ${origin} · ${hitWord} ${fmtNum(facts.currentExpected)} 篇 · 链接记录 ${linkCtx.expect != null ? fmtNum(linkCtx.expect) + " 篇" : "未提供"} · 列表实际 ${fmtNum(actualTotal)} 篇（一致）${oldLinkNotes(facts)}`;
      } else {
        cls += " mismatch";
        const oldNotes = oldLinkNotes(facts);
        text = `来自${sourceName}的链接与当前证据不一致：${origin} · ${oldNotes ? oldNotes.slice(3) + " · " : ""}图表命中 ${fmtNum(facts.currentExpected)} 篇（当前证据）· 列表实际 ${fmtNum(actualTotal)} 篇 —— 两者不一致：保留列表实际值，请以实际筛选结果为准。`;
      }
      contextEl.className = cls;
      contextEl.textContent = text;
    }

    function linkParamsFromState() {
      const p = {};
      if (b.q) p.q = b.q;
      if (b.includeAbstract) p.include_abstract="1";
      for (const key of Object.keys(advanced)) if (b[key]) p[key] = b[key];
      if (b.category) p.category = b.category;
      if (b.date_from) p.date_from = b.date_from;
      if (b.date_to) p.date_to = b.date_to;
      if (b.groups) p.groups = b.groups;
      if (b.groups && b.group_mode !== "all") p.group_mode = b.group_mode;
      if (b.genai_keywords) p.genai_keywords = "1";
      if (b.term) { p.term = b.term; p.kw_field = b.kw_field || "title_plus_abstract"; }
      else if (b.phrase) { p.phrase = b.phrase; if (b.kw_field) p.kw_field = b.kw_field; }
      if (b.sort === "published_asc") p.sort = "published_asc";
      if (b.sort === "relevance") p.sort = "relevance";
      if (b.sort === "") p.sort = "file";
      if (b.page > 1) p.page = String(b.page);
      if (b.page_size !== 20) p.page_size = String(b.page_size);
      if (linkCtx) {
        p.from = linkCtx.from;
        if (linkCtx.from === "overview") {
          p.topic = linkCtx.topic;
          if (linkCtx.metric === "share") p.metric = "share";
          if (linkCtx.originSeries) p.origin_series = linkCtx.originSeries;
        } else if (linkCtx.from === "keywords") {
          if (fromRadar) p.radar = rp.radar;
          if (linkCtx.kwScope) p.kw_scope = linkCtx.kwScope;
          if (linkCtx.kwField) p.kw_field = linkCtx.kwField;
          if (linkCtx.range) p.range = linkCtx.range;
          if (linkCtx.threshold && Number(linkCtx.threshold) !== 10) p.threshold = String(linkCtx.threshold);
          // 来源精确条件与活动筛选独立保存：活动词元被清除或与来源不同时显式写入
          // origin_term / origin_phrase，使刷新/分享直达（adjusted=1）仍保留来源与返回地址；
          // 活动词元与来源相同时不重复写入（旧链接规范形式保持不变）。
          if (linkCtx.term) {
            if (b.term !== linkCtx.term) p.origin_term = linkCtx.term;
          } else if (linkCtx.phrase) {
            if (b.phrase !== linkCtx.phrase || b.term) p.origin_phrase = linkCtx.phrase;
          }
        } else {
          p.topic = linkCtx.topic;
          if (linkCtx.scope) p.scope = linkCtx.scope;
          if (linkCtx.cell) p.cell = linkCtx.cell;
          if (linkCtx.returnCell) p.return_cell = linkCtx.returnCell;
          if (linkCtx.matrix === "jaccard") p.matrix = "jaccard";
          if (linkCtx.range) p.range = linkCtx.range;
        }
        if (linkCtx.month) p.month = linkCtx.month;
        if (linkCtx.expect != null) p.expect = String(linkCtx.expect);
        if (linkCtx.partial) p.partial = "1";
        if (linkCtx.adjusted) p.adjusted = "1";
        if (linkCtx.snap) p.snap = linkCtx.snap;
        if (linkCtx.run) p.run = linkCtx.run;
      }
      return p;
    }

    function syncUrl({ replace = false } = {}) {
      const hash = PS.router.buildHash("discovery", linkParamsFromState());
      if (PS.router.setHash) PS.router.setHash(hash, { replace });
      return hash;
    }

    function membershipKey(f) {
      return JSON.stringify([
        f.q, f.category, f.date_from, f.date_to, !!f.genai_keywords, f.groups || "", f.group_mode || "all",
        f.title, f.author, f.paper_id,
        f.term || "", f.phrase || "", f.term ? (f.kw_field || "title_plus_abstract") : "",
      ]);
    }

    function renderEmptyBlock() {
      if (resultsEl) {
        resultsEl.innerHTML = `<div class="empty-block">
          <p>没有匹配的论文。</p>
          <p class="muted">当前筛选：${esc(activeFilterText())}。</p>
          <p class="muted">试试更宽泛的关键词、取消「生成式 AI 关键词」、清除组合筛选、放宽日期/分类，或点击「重置」查看全部论文。</p>
        </div>`;
      }
    }

    async function loadPage(page = 1, opts = {}) {
      const mySeq = ++seq;
      const isCurrent = () => mySeq === seq && !PS.router.stale(token);
      if (!opts.keepNotice) { pageNotice = null; formIssues = []; renderNotices(); }
      if (activeController) { try { activeController.abort(); } catch (_) { /* 已结束 */ } }
      activeController = typeof AbortController !== "undefined" ? new AbortController() : null;
      const controller = activeController;
      const requestedPage = Math.max(1, Math.floor(Number(page) || 1));
      b.page = requestedPage;
      // 新请求开始即进入加载态并清空旧结果：旧结果不会看起来属于新筛选
      lastTotal = null; lastFailed = false;
      if (resultsEl) resultsEl.innerHTML = `<p class="spin" role="status">加载中…</p>`;
      if (pagerEl) pagerEl.innerHTML = "";
      renderHead(null, requestedPage, "loading");
      renderContext(null, false);
      if (b.groups && !topicCrossSupported) {
        // 缺能力的旧静态包：显示降级说明并拒绝执行，不悄悄返回更大的未筛选集合
        lastFailed = true;
        renderHead(null, requestedPage, "done");
        renderContext(null, true);
        if (resultsEl) {
          resultsEl.innerHTML = `<div class="note danger"><strong>当前构建包不支持主题交叉组合筛选：</strong>缺少 <code>topic_cross</code> 能力或派生标记，无法执行该组合筛选；不会放宽为未筛选的更大集合。请重新构建静态站或在完整版使用。<a href="#/analytics">前往科研分析</a></div>`;
        }
        return;
      }
      if ((b.term || b.phrase) && !keywordSupported) {
        // Phase 2B-2：旧静态包或缺命中索引：禁用精确入口并给出原因，不静默退回宽泛 q 检索
        lastFailed = true;
        renderHead(null, requestedPage, "done");
        renderContext(null, true);
        if (resultsEl) {
          resultsEl.innerHTML = `<div class="note danger"><strong>当前构建包不支持关键词精确筛选：</strong>缺少 <code>keyword_change</code> 能力或命中索引，无法执行精确词元/短语筛选；不会退回为普通关键词子串检索。请重新构建静态站或在完整版使用。<a href="#/analytics?view=keywords">前往关键词变化分析</a></div>`;
        }
        return;
      }
      const params = new URLSearchParams();
      if (b.q) params.set("q", b.q);
      if (b.q) params.set("include_abstract",b.includeAbstract?"1":"0");
      for (const key of Object.keys(advanced)) if (b[key]) params.set(key, b[key]);
      if (b.category) params.set("category", b.category);
      if (b.date_from) params.set("date_from", b.date_from);
      if (b.date_to) params.set("date_to", b.date_to);
      if (b.groups) params.set("groups", b.groups);
      if (b.groups && b.group_mode !== "all") params.set("group_mode", b.group_mode);
      if (b.genai_keywords) params.set("genai_keywords", "1");
      if (b.term) {
        params.set("term", b.term);
        params.set("kw_field", b.kw_field || "title_plus_abstract");
      } else if (b.phrase) {
        params.set("phrase", b.phrase);
      }
      if (b.sort) params.set("sort", b.sort);
      params.set("page", String(requestedPage));
      params.set("page_size", String(b.page_size));
      let data;
      try {
        const options = controller ? { signal: controller.signal } : {};
        if (b.includeAbstract) options.onProgress=(n,total)=>{
          if (isCurrent() && !lastFailed) summaryEl.textContent=`正在检索摘要 · ${n} / ${total} 个分块`;
        };
        data = await PS.api(`/api/papers?${params.toString()}`, options);
      } catch (err) {
        if (!isCurrent()) return;
        if (err && (err.name === "AbortError" || err.code === 20)) return;
        lastFailed = true;
        if (resultsEl) resultsEl.innerHTML = PS.router.errorView(err);
        if (summaryEl) summaryEl.innerHTML = `加载失败：${esc((err && err.message) || "未知错误")}`;
        renderContext(null, true);
        return;
      }
      if (!isCurrent()) return;
      if (!resultsEl || !pagerEl) return;
      const total = Number(data.total) > 0 ? Number(data.total) : 0;
      const totalPages = Math.max(1, Math.ceil(total / b.page_size));
      const returnedPage = Number(data.page) || requestedPage;
      if (returnedPage > totalPages) {
        if (total > 0) {
          pageNotice = `请求页码 ${returnedPage} 超出范围（共 ${totalPages} 页），已改为最后一页（第 ${totalPages} 页）。`;
          renderNotices();
          b.page = totalPages;
          syncUrl({ replace: true });
          return loadPage(totalPages, { clamped: true, keepNotice: true });
        }
        pageNotice = `请求页码 ${returnedPage} 超出范围（当前筛选共有 0 条结果），已回到第 1 页。`;
        renderNotices();
        b.page = 1;
        syncUrl({ replace: true });
        data = Object.assign({}, data, { page: 1 });
      }
      b.page = data.page || requestedPage;
      lastTotal = total;
      renderHead(total, b.page, "done");
      renderContext(total, false);
      if (!data.items.length) {
        renderEmptyBlock();
      } else {
        resultsEl.innerHTML = `<div class="bib-tools"><label class="check"><input type="checkbox" id="bib-all">全选本页</label>
          <button type="button" class="btn small" id="bib-selected" disabled>下载选中引用（0）</button>
          <button type="button" class="btn small" id="bib-results">下载全部命中 · ${fmtNum(total)} 篇 .bib</button></div>` + data.items.map((r) => `
          <article class="card paper-card">
            <h2 class="paper-title"><a href="https://arxiv.org/abs/${encodeURIComponent(r.paper_id).replace("%2F","/")}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a></h2>
            <div class="authors">${esc(firstAuthors(r.authors))}</div>
            <div class="meta-row">
              <span class="badge blue">${esc(r.paper_id)}</span>
              ${(r.categories || []).map((c) => `<span class="cat-tag">${esc(c)}</span>`).join("")}
              <span class="muted">发布 ${esc(shortDate(r.published_at))} · 更新 ${esc(shortDate(r.updated_at))} · 版本 ${esc(r.version ?? "—")}</span>
            </div>
            <div class="actions">
              <label class="check"><input type="checkbox" data-cite="${esc(r.paper_id)}" aria-label="选择引用 ${esc(r.paper_id)}">引用</label>
              <button type="button" class="btn small" data-detail="${esc(r.paper_id)}">详情</button>
              <a class="btn small" href="${esc(PS.router.buildHash("discovery",{detail:r.paper_id}))}">独立页面与相关论文</a>
              ${PS.reading?.start(r.paper_id) || ""}
              ${PS.neighbors?.actions(r.paper_id) || ""}
              ${PS.ui.kindButtons(r.paper_id)}
            </div>
          </article>`).join("");
      }
      PS.neighbors?.bind(resultsEl);
      PS.reading?.bind(resultsEl);
      const all=resultsEl.querySelector?.("#bib-all");
      if (all) {
        const boxes=[...resultsEl.querySelectorAll("[data-cite]")], download=resultsEl.querySelector("#bib-selected");
        const exportButton=resultsEl.querySelector("#bib-results");
        exportButton.onclick=async()=>{
          const label=exportButton.textContent;
          exportButton.disabled=true;
          exportButton.textContent="正在生成全部引用…";
          try {
            const query=new URLSearchParams(params);
            query.set("export","bibtex");
            const bib=await PS.api("/api/papers?"+query,{signal:controller?.signal});
            if(!isCurrent()) return;
            const keys=Array.from(bib.matchAll(/^@misc\{([^,\n]+),/gm),m=>m[1]);
            if (keys.length!==total || new Set(keys).size!==total) throw new Error("条数或唯一编号与检索结果不一致，请刷新。");
            PS.ui.saveBib(bib,total+"-papers");
          } catch (error) {
            if(isCurrent()) PS.toast("引用导出失败："+error.message,"err");
          } finally { exportButton.disabled=false; exportButton.textContent=label; }
        };
        const ids=()=>boxes.filter(box=>box.checked).map(box=>box.dataset.cite);
        function sync() {
          const n=ids().length;
          all.checked=n===boxes.length;
          all.indeterminate=n>0 && n<boxes.length;
          download.disabled=!n;
          download.textContent=`下载选中引用（${n}）`;
        }
        all.onchange=()=>{ boxes.forEach(box=>box.checked=all.checked); sync(); };
        boxes.forEach(box=>box.onchange=sync);
        download.onclick=async()=>{
          boxes.concat(all).forEach(box=>box.disabled=true);
          await PS.ui.downloadBib(ids(),download);
          boxes.concat(all).forEach(box=>box.disabled=false);
          sync();
        };
      }
      pagerEl.innerHTML = `
        <button type="button" class="btn small" ${b.page <= 1 ? "disabled" : ""} data-page="${b.page - 1}">上一页</button>
        <span>第 ${b.page} / ${totalPages} 页 · 共 ${fmtNum(total)} 条</span>
        <button type="button" class="btn small" ${b.page >= totalPages ? "disabled" : ""} data-page="${b.page + 1}">下一页</button>`;
      resultsEl.querySelectorAll("[data-detail]").forEach((btn) => {
        btn.addEventListener("click", () => PS.ui.openDetail(btn.dataset.detail, btn, ()=>loadPage(b.page,{keepNotice:true})));
      });
      if (canWrite) {
        PS.ui.bindKindButtons(resultsEl, async () => { await loadPage(b.page, { keepNotice: true }); });
      }
      pagerEl.querySelectorAll("[data-page]").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (btn.disabled) return;
          const target = Number(btn.dataset.page);
          b.page = target;
          syncUrl({ replace: false });
          loadPage(target);
        });
      });
    }

    function clearInvalidMarks() {
      ["br-q", "br-title", "br-author", "br-paper_id", "br-cat", "br-from", "br-to", "br-sort", "br-size"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.removeAttribute("aria-invalid");
      });
    }
    function focusFirstIssue(issues) {
      const map = {
        q: "br-q", date_from: "br-from", date_to: "br-to", date_range: "br-from",
        title: "br-title", author: "br-author", paper_id: "br-paper_id",
        category: "br-cat", sort: "br-sort", page_size: "br-size", groups: "br-q", group_mode: "br-q",
      };
      const ids = [];
      for (const issue of issues) {
        const targets = issue.code === "reversed_range"
          ? ["br-from", "br-to"]
          : [map[issue.param]].filter(Boolean);
        for (const id of targets) {
          if (ids.includes(id)) continue;
          ids.push(id);
          const el = document.getElementById(id);
          if (el) el.setAttribute("aria-invalid", "true");
        }
      }
      const first = ids.length ? document.getElementById(ids[0]) : null;
      if (first && typeof first.focus === "function") first.focus();
    }

    const form = document.getElementById("br-form");
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const rawInput = {
        q: document.getElementById("br-q").value,
        ...Object.fromEntries(Object.keys(advanced).map(k => [k, document.getElementById("br-"+k)?.value || ""])),
        category: document.getElementById("br-cat").value,
        date_from: document.getElementById("br-from").value,
        date_to: document.getElementById("br-to").value,
        sort: document.getElementById("br-sort").value,
        page_size: document.getElementById("br-size").value,
        genai_keywords: !!(genaiBox && genaiBox.checked && !genaiBox.disabled),
        groups: b.groups,
        group_mode: b.group_mode,
        term: b.term,
        phrase: b.phrase,
        kw_field: b.kw_field,
      };
      const result = PS.router.validateDiscoveryFilters(rawInput);
      if (!result.ok) {
        // 校验失败：给出具体错误、聚焦输入框、保留上一组合法结果与地址，不发出任何请求
        formIssues = result.issues;
        renderNotices();
        focusFirstIssue(result.issues);
        return;
      }
      clearInvalidMarks();
      formIssues = [];
      const before = membershipKey(b);
      const f = result.fields;
      b.q = f.q;
      b.includeAbstract=!!(b.q && document.getElementById("br-abstract")?.checked);
      for (const key of Object.keys(advanced)) {
        b[key] = f[key] || "";
        const input = document.getElementById("br-"+key);
        if (input) input.value = b[key];
      }
      b.category = f.category;
      b.date_from = f.date_from;
      b.date_to = f.date_to;
      b.genai_keywords = f.genai_keywords && genaiSupported;
      b.groups = f.groups;
      b.group_mode = f.group_mode;
      b.term = f.term;
      b.phrase = f.phrase;
      b.kw_field = f.kw_field;
      b.sort = f.sort;
      b.page_size = f.page_size;
      const qInput = document.getElementById("br-q");
      if (qInput) qInput.value = b.q; // 输入框与生效条件/URL 使用同一份归一化值
      if (linkCtx && membershipKey(b) !== before) { /* 变化由 syncAdjusted 按原图定义重算 */ }
      b.page = 1;
      syncAdjusted();
      syncUrl({ replace: false });
      loadPage(1);
    });
    document.getElementById("br-reset").addEventListener("click", () => {
      clearInvalidMarks();
      formIssues = [];
      const before = membershipKey(b);
      b.includeAbstract=false;
      const scan=document.getElementById("br-abstract"); if(scan) scan.checked=false;
      b.q = ""; b.category = ""; b.date_from = ""; b.date_to = ""; b.genai_keywords = false;
      for (const key of Object.keys(advanced)) {
        b[key] = "";
        const input = document.getElementById("br-"+key);
        if (input) input.value = "";
      }
      b.groups = ""; b.group_mode = "all";
      b.term = ""; b.phrase = ""; b.kw_field = "";
      b.sort = "published_desc"; b.page_size = 20; b.page = 1;
      document.getElementById("br-q").value = "";
      document.getElementById("br-cat").value = "";
      document.getElementById("br-from").value = "";
      document.getElementById("br-to").value = "";
      if (genaiBox) genaiBox.checked = false;
      document.getElementById("br-sort").value = "published_desc";
      document.getElementById("br-size").value = "20";
      if (linkCtx && membershipKey(b) !== before) { /* 变化由 syncAdjusted 按原图定义重算 */ }
      syncAdjusted();
      syncUrl({ replace: false });
      loadPage(1);
    });
    if (filtersEl) {
      filtersEl.addEventListener("click", async (event) => {
        const id = event.target && event.target.id;
        if (canWrite && (id === "br-watch-word" || id === "br-watch-cat")) {
          const button = event.target;
          button.disabled = true;
          try {
            const response = id === "br-watch-word" ? await PS.addWatch("keyword", b.q)
              : await PS.addWatch("category", b.category);
            if (!PS.router.stale(token)) PS.toast(response.created ? "已添加到我的文献" : "已订阅该条件", "ok");
          } catch (err) { if (!PS.router.stale(token)) PS.toast(err.message,"err"); }
          finally { button.disabled = false; }
          return;
        }
        if (id === "br-clear-groups") {
          b.groups = ""; b.group_mode = "all"; b.page = 1;
        } else if (id === "br-clear-exact") {
          b.term = ""; b.phrase = ""; b.kw_field = ""; b.page = 1;
        } else {
          return;
        }
        syncAdjusted();
        syncUrl({ replace: false });
        loadPage(1);
      });
    }
    // 注：不在这里调用 syncAdjusted()——首屏仍保留 URL 的 adjusted 标记，用于区分「来源标记
    // 与实际筛选冲突（未标 adjusted）」与「已调整筛选（标 adjusted=1）」；evaluateLinkSource
    // 会在目标完整时按当前集合重算 adjusted（改回原条件即未调整，不只信 URL 标记），
    // 用户再改筛选时由表单/清除/重置处理器调用 syncAdjusted() 更新地址。
    renderNotices();
    // 只有存在来源上下文时才请求证据（普通探索不增加无关请求）；证据与列表并行加载
    const evidencePromise = linkCtx ? ensureEvidence() : Promise.resolve();
    await loadPage(b.page);
    await evidencePromise;
  };
})();
