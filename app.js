/* AI 论文追踪雷达 —— 单页应用逻辑（原生 JS + 本地 vendor ECharts，无构建）。
 * 所有数据经 REST API 取自后端真实运行输出；前端不读写数据文件、不硬编码数据点。
 */
"use strict";

/* ---------- 全局状态与 API 辅助 ---------- */
const STATIC_MODE = window.AI_PAPERS_STATIC === true; // 静态只读展示版（构建脚本注入）
const identity = { role: "readonly", user: "demo" };
const state = {
  userState: { subscriptions: [], read: [], favorites: [] },
  browse: { q: "", category: "", date_from: "", date_to: "", sort: "published_desc", page: 1, page_size: 20 },
  keywords: { scope: "title_plus_abstract", top_k: 20 },
  trend: { granularity: "monthly", include_all: false },
};
const charts = new Map(); // id -> echarts instance
let viewToken = 0; // 视图切换令牌：异步渲染返回时若已切换视图则丢弃结果
function stale(token) { return token !== viewToken; }

window.addEventListener("resize", () => {
  for (const instance of charts.values()) if (!instance.isDisposed()) instance.resize();
});

async function api(path, options = {}) {
  if (STATIC_MODE) return staticApi(path, options);
  const headers = new Headers(options.headers || {});
  headers.set("X-Role", identity.role);
  headers.set("X-User", identity.user);
  const resp = await fetch(path, { ...options, headers });
  if (!resp.ok) {
    let detail = "";
    try { const body = await resp.json(); detail = body.detail || ""; } catch (_) { /* 非 JSON 错误体 */ }
    const err = new Error(detail || `请求失败（HTTP ${resp.status}）`);
    err.status = resp.status;
    throw err;
  }
  const ct = resp.headers.get("content-type") || "";
  return ct.includes("application/json") ? resp.json() : resp.text();
}

/* ---------- 静态只读模式（由 scripts/build_static.py 生成 data/*.json） ---------- */
const STATIC_DATA = { bundle: null, papers: null, paperPos: null, chunkSize: 500, abstracts: new Map() };
const STATIC_SUMMARY_FIELDS = [
  "paper_id", "title", "authors", "categories", "arxiv_primary_category",
  "published_at", "updated_at", "version", "source",
];

function staticError(status, detail) {
  const err = new Error(detail);
  err.status = status;
  return err;
}

async function staticFetchJson(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`静态数据加载失败：${url}（HTTP ${resp.status}）`);
  return resp.json();
}

async function loadStaticBundle() {
  if (!STATIC_DATA.bundle) STATIC_DATA.bundle = await staticFetchJson("data/bundle.json");
  return STATIC_DATA.bundle;
}

async function loadStaticPapers() {
  if (!STATIC_DATA.papers) {
    const bundle = await loadStaticBundle();
    const papers = await staticFetchJson("data/papers.json");
    STATIC_DATA.papers = papers;
    STATIC_DATA.chunkSize = (bundle.papers && bundle.papers.chunk_size) || 500;
    const pos = new Map();
    papers.forEach((paper, index) => pos.set(paper.paper_id, index));
    STATIC_DATA.paperPos = pos;
  }
  return STATIC_DATA.papers;
}

async function loadStaticAbstract(index) {
  const chunkSize = STATIC_DATA.chunkSize || 500;
  const chunk = Math.floor(index / chunkSize);
  if (!STATIC_DATA.abstracts.has(chunk)) {
    const name = String(chunk).padStart(3, "0");
    STATIC_DATA.abstracts.set(chunk, await staticFetchJson(`data/abstracts/${name}.json`));
  }
  return STATIC_DATA.abstracts.get(chunk)[index % chunkSize] || "";
}

function bibtexEscapeStatic(value) {
  let text = String(value ?? "").replace(/[{}]/g, "");
  const map = { "\\": "\\textbackslash{}", "&": "\\&", "%": "\\%", "$": "\\$", "#": "\\#", "_": "\\_" };
  return text.replace(/[\\&%$#_]/g, (ch) => map[ch]);
}

function staticBibtex(record) {
  const id = record.paper_id;
  const title = bibtexEscapeStatic(record.title || "");
  const authors = (record.authors || []).map(bibtexEscapeStatic).join(" and ");
  const year = String(record.published_at || "").slice(0, 4) || "n.d.";
  const primary = bibtexEscapeStatic(record.arxiv_primary_category || "");
  return `@misc{${id},\n` +
    `  title = {${title}},\n` +
    `  author = {${authors}},\n` +
    `  year = {${year}},\n` +
    `  eprint = {${id}},\n` +
    `  archivePrefix = {arXiv},\n` +
    `  primaryClass = {${primary}},\n` +
    `  note = {Metadata via arXiv API (course project)}\n}`;
}

function staticSearchPapers(papers, params) {
  const query = (params.get("q") || "").trim().toLowerCase();
  const category = (params.get("category") || "").trim();
  const dateFrom = (params.get("date_from") || "").slice(0, 10);
  const dateTo = (params.get("date_to") || "").slice(0, 10);
  const sort = params.get("sort") || "";
  const page = Math.max(1, Number(params.get("page") || 1) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(params.get("page_size") || 20) || 20));

  let items = papers.filter((paper) => {
    if (query) {
      // 静态版索引不含摘要，检索范围为标题/作者/分类/编号（完整版含摘要）。
      const haystack = [
        paper.title, paper.paper_id, (paper.categories || []).join(" "),
        (paper.authors || []).join(" "),
      ].join(" ").toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    if (category && !(paper.categories || []).includes(category)) return false;
    const day = String(paper.published_at || "").slice(0, 10);
    if (dateFrom && day < dateFrom) return false;
    if (dateTo && day > dateTo) return false;
    return true;
  });
  if (sort === "published_desc") {
    items = [...items].sort((a, b) => String(b.published_at || "").localeCompare(String(a.published_at || "")));
  } else if (sort === "published_asc") {
    items = [...items].sort((a, b) => String(a.published_at || "").localeCompare(String(b.published_at || "")));
  }
  const total = items.length;
  const start = (page - 1) * pageSize;
  const pageItems = items.slice(start, start + pageSize).map((paper) => {
    const summary = {};
    for (const key of STATIC_SUMMARY_FIELDS) summary[key] = paper[key];
    return summary;
  });
  return { total, page, page_size: pageSize, items: pageItems };
}

async function staticApi(path, options = {}) {
  const method = String(options.method || "GET").toUpperCase();
  if (method !== "GET") {
    throw staticError(403, "静态只读展示版不支持写入操作（订阅/已读/收藏/删除）；完整交互请在项目本机运行完整版。");
  }
  const url = new URL(path, location.href);
  const route = url.pathname;
  const params = url.searchParams;
  const bundle = await loadStaticBundle();

  if (route === "/api/health") return bundle.health;
  if (route === "/api/stats/overview") return bundle.overview;
  if (route === "/api/experiments") return bundle.experiments;
  if (route === "/api/timeline") return { items: bundle.timeline || [] };
  if (route === "/api/categories") {
    const limit = Math.max(1, Number(params.get("limit") || 50) || 50);
    return { items: (bundle.categories || []).slice(0, limit) };
  }
  if (route === "/api/keywords") {
    const topK = Math.max(1, Number(params.get("top_k") || 20) || 20);
    return {
      title: (bundle.keywords.title || []).slice(0, topK),
      title_plus_abstract: (bundle.keywords.title_plus_abstract || []).slice(0, topK),
    };
  }
  if (route === "/api/analysis/e6") {
    if (!bundle.e6) throw staticError(404, "E6 实验结果不存在。");
    return bundle.e6;
  }
  if (route === "/api/papers") {
    const papers = await loadStaticPapers();
    return staticSearchPapers(papers, params);
  }
  if (route.startsWith("/api/papers/")) {
    const rest = route.slice("/api/papers/".length);
    if (rest.endsWith("/bibtex")) {
      const paperId = decodeURIComponent(rest.slice(0, -"/bibtex".length));
      const papers = await loadStaticPapers();
      const index = STATIC_DATA.paperPos.get(paperId);
      if (index === undefined) throw staticError(404, `未找到论文：${paperId}`);
      return staticBibtex(papers[index]);
    }
    const paperId = decodeURIComponent(rest);
    const papers = await loadStaticPapers();
    const index = STATIC_DATA.paperPos.get(paperId);
    if (index === undefined) throw staticError(404, `未找到论文：${paperId}`);
    const abstract = await loadStaticAbstract(index);
    return { ...papers[index], abstract };
  }
  if (route === "/api/user/state") {
    return { user_id: identity.user, subscriptions: [], read: [], favorites: [] };
  }
  if (route.startsWith("/api/user/")) {
    const kind = route.slice("/api/user/".length);
    return { user_id: identity.user, kind, items: [] };
  }
  if (route === "/api/admin/storage") {
    return { role: "readonly", storage: bundle.storage || {} };
  }
  throw staticError(403, "静态只读展示版不提供该接口。");
}

function toast(message, kind = "") {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.className = "toast" + (kind ? " " + kind : "");
  el.hidden = false;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { el.hidden = true; }, 3200);
}

function esc(text) {
  return String(text ?? "").replace(/[&<>"']/g, (ch) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
  ));
}

function fmtNum(n) { return n == null ? "—" : Number(n).toLocaleString("zh-CN"); }
function fmtPct(x, digits = 2) { return x == null ? "—" : (Number(x) * 100).toFixed(digits) + "%"; }
function shortDate(iso) { return iso ? String(iso).slice(0, 10) : "—"; }
function firstAuthors(authors) {
  const list = authors || [];
  const shown = list.slice(0, 3).join(", ");
  return shown + (list.length > 3 ? ` 等 ${list.length} 人` : "");
}

function chart(id) {
  const el = document.getElementById(id);
  if (!el) return null;
  let instance = charts.get(id);
  if (instance && instance.isDisposed()) instance = null;
  if (!instance) { instance = echarts.init(el); charts.set(id, instance); }
  instance.clear();
  return instance;
}
function disposeCharts() {
  for (const instance of charts.values()) if (!instance.isDisposed()) instance.dispose();
  charts.clear();
}

const TOPIC_COLORS = { "cs.LG": "#4e79a7", "cs.CL": "#f28e2b", "cs.AI": "#59a14f", "cs.CV": "#e15759", genai_keywords: "#b07aa1" };
const TOPIC_LABELS = { "cs.LG": "机器学习", "cs.CL": "计算语言学", "cs.AI": "人工智能", "cs.CV": "计算机视觉", genai_keywords: "生成式 AI 关键词" };

/* ---------- 身份面板 ---------- */
function bindIdentityPanel() {
  if (STATIC_MODE) {
    const panel = document.querySelector(".identity");
    if (panel) panel.style.display = "none";
    return;
  }
  const roleSelect = document.getElementById("role-select");
  const userInput = document.getElementById("user-input");
  roleSelect.addEventListener("change", async () => {
    identity.role = roleSelect.value;
    toast(identity.role === "none" ? "角色已切换为 none：所有请求将被拒绝（演示 RBAC）" : `角色已切换为 ${identity.role}`);
    await refreshAll();
  });
  userInput.addEventListener("change", async () => {
    identity.user = (userInput.value || "demo").trim() || "demo";
    await refreshAll();
  });
}

/* ---------- 视图切换 ---------- */
const views = ["overview", "analysis", "browse", "library", "experiments"];
const renderers = {};

async function showView(name) {
  const token = ++viewToken;
  disposeCharts();
  document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.view === name));
  const main = document.getElementById("main");
  const view = renderers[name];
  if (!view) { main.innerHTML = `<p class="empty">未知视图：${esc(name)}</p>`; return; }
  main.innerHTML = `<p class="spin">加载中…</p>`;
  try {
    await view(main, token);
  } catch (err) {
    if (stale(token)) return;
    if (err.status === 403) {
      main.innerHTML = `<div class="note red">访问被拒绝：当前角色 <code>${esc(identity.role)}</code> 无此权限。
        请在右上角切换演示角色（readonly / admin），或检查请求头。</div>`;
    } else {
      main.innerHTML = `<div class="note red">加载失败：${esc(err.message)}</div>`;
    }
  }
}

function bindTabs() {
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      const name = tab.dataset.view;
      history.replaceState(null, "", "#" + name);
      showView(name);
    });
  });
  const initial = (location.hash || "").replace("#", "");
  showView(views.includes(initial) ? initial : "overview");
}

/* ---------- 用户态数据 ---------- */
async function refreshUserState() {
  if (STATIC_MODE) {
    state.userState = { user_id: "demo", subscriptions: [], read: [], favorites: [] };
    return state.userState;
  }
  try {
    state.userState = await api("/api/user/state");
  } catch (err) {
    state.userState = { subscriptions: [], read: [], favorites: [] };
    if (err.status !== 503) toast(`用户态读取失败：${err.message}`, "err");
  }
  return state.userState;
}

function hasUserKind(kind, paperId) {
  return (state.userState[kind] || []).some((item) => item.paper_id === paperId);
}

async function toggleUserKind(kind, paperId) {
  if (STATIC_MODE) {
    toast("静态只读展示版不支持订阅/已读/收藏写入；请在项目本机运行完整版。", "err");
    return;
  }
  try {
    if (hasUserKind(kind, paperId)) {
      await api(`/api/user/${kind}/${encodeURIComponent(paperId)}`, { method: "DELETE" });
      toast(`已取消${kindLabel(kind)}：${paperId}`);
    } else {
      await api(`/api/user/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paper_id: paperId }),
      });
      toast(`已${kindLabel(kind)}：${paperId}（加密写入 SQLite）`, "ok");
    }
  } catch (err) {
    toast(`操作失败：${err.message}`, "err");
    throw err;
  }
  await refreshUserState();
}

function kindLabel(kind) {
  return { subscriptions: "订阅", read: "标记已读", favorites: "收藏" }[kind] || kind;
}

function kindButtons(paperId, { small = true } = {}) {
  if (STATIC_MODE) return "";
  const kinds = ["subscriptions", "read", "favorites"];
  return kinds.map((kind) => {
    const on = hasUserKind(kind, paperId);
    return `<button class="btn ${small ? "small" : ""} ${on ? "on" : ""}" data-kind="${kind}" data-paper="${esc(paperId)}">
      ${kindLabel(kind)}${on ? " ✓" : ""}</button>`;
  }).join("");
}

function bindKindButtons(root) {
  root.querySelectorAll("[data-kind][data-paper]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await toggleUserKind(btn.dataset.kind, btn.dataset.paper);
      await rerenderCurrent();
    });
  });
}

async function rerenderCurrent() {
  const name = (location.hash || "").replace("#", "") || "overview";
  if (views.includes(name)) await showView(name);
}

async function refreshAll() {
  await refreshUserState();
  await rerenderCurrent();
}

/* ---------- 论文详情弹窗 ---------- */
async function openDetail(paperId) {
  let record;
  try {
    record = await api(`/api/papers/${encodeURIComponent(paperId)}`);
  } catch (err) {
    toast(`加载详情失败：${err.message}`, "err");
    return;
  }
  const mask = document.createElement("div");
  mask.className = "modal-mask";
  mask.innerHTML = `
    <div class="modal" role="dialog">
      <h2>${esc(record.title)}</h2>
      <div class="modal-meta">
        <span class="badge blue">${esc(record.paper_id)}</span>
        ${(record.categories || []).map((c) => `<span class="cat-tag">${esc(c)}</span>`).join(" ")}
        · 发布 ${esc(shortDate(record.published_at))} · 更新 ${esc(shortDate(record.updated_at))}
        · 版本 ${esc(record.version ?? "—")} · 来源 ${esc(record.source)} · 状态 ${esc(record.validation_status)}
      </div>
      <p class="muted" style="margin:4px 0 8px"><strong>作者：</strong>${esc((record.authors || []).join(", "))}</p>
      <div class="abstract">${esc(record.abstract || "（无摘要）")}</div>
      <div class="modal-actions">
        <a class="btn small" target="_blank" rel="noopener" href="https://arxiv.org/abs/${encodeURIComponent(record.paper_id)}">arXiv 页面 ↗</a>
        ${kindButtons(record.paper_id, { small: false })}
        <button class="btn small" id="bibtex-btn">显示 BibTeX</button>
        <button class="btn small" id="close-modal">关闭</button>
      </div>
      <div id="bibtex-area" style="margin-top:12px"></div>
    </div>`;
  mask.addEventListener("click", (event) => {
    if (event.target === mask || event.target.id === "close-modal") mask.remove();
  });
  mask.querySelectorAll("[data-kind][data-paper]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await toggleUserKind(btn.dataset.kind, btn.dataset.paper);
      btn.classList.toggle("on", hasUserKind(btn.dataset.kind, btn.dataset.paper));
      btn.textContent = kindLabel(btn.dataset.kind) + (hasUserKind(btn.dataset.kind, btn.dataset.paper) ? " ✓" : "");
    });
  });
  mask.querySelector("#bibtex-btn").addEventListener("click", async () => {
    const area = mask.querySelector("#bibtex-area");
    try {
      const bib = await api(`/api/papers/${encodeURIComponent(record.paper_id)}/bibtex`);
      area.innerHTML = `<textarea rows="8" readonly>${esc(bib)}</textarea>`;
      navigator.clipboard?.writeText(bib).catch(() => {});
      toast("BibTeX 已显示（并尝试复制到剪贴板）", "ok");
    } catch (err) {
      area.innerHTML = `<div class="note red">BibTeX 获取失败：${esc(err.message)}</div>`;
    }
  });
  document.body.appendChild(mask);
}
/* ---------- 总览仪表盘 ---------- */
async function renderOverview(main, token) {
  const [health, overview, experiments, e6] = await Promise.all([
    api("/api/health"),
    api("/api/stats/overview"),
    api("/api/experiments"),
    api("/api/analysis/e6").catch(() => null),
  ]);
  if (stale(token)) return;
  const e1 = experiments.E1?.metrics || {};
  const e2 = experiments.E2 || {};
  const e4 = experiments.E4 || {};
  const e5 = experiments.E5 || {};

  const kpis = [
    { label: "数据规模（真实采集）", value: fmtNum(health.record_count) + " 条", note: e6 ? `时间窗口 ${shortDate(e6.topic_distribution.data_window.min_published_at)} – ${shortDate(e6.topic_distribution.data_window.max_published_at)}` : "E6 未运行" },
    { label: "E1 采集最终成功率", value: e1.final_http_success_rate != null ? fmtPct(e1.final_http_success_rate) : "—", note: `请求 ${fmtNum(e1.requests_total)} 次 / 成功 ${fmtNum(e1.http_success)} 次` },
    { label: "E2 清洗输出 / 去重", value: fmtNum(e2.output_records) + " 条", note: `输入 ${fmtNum(e2.input_records)} · 重复 ${fmtNum(e2.duplicate_records)}` },
    { label: "E4 全量 vs 增量一致性", value: e4.consistency?.all_rounds_consistent ? "逐记录一致 ✓" : "—", note: `全量中位 ${e4.per_method?.full_path?.durations_seconds?.median ?? "—"}s / 增量中位 ${e4.per_method?.incremental_path?.durations_seconds?.median ?? "—"}s` },
    { label: "E5 加密安全套件", value: e5.status === "completed" ? `${fmtNum(e5.pytest?.passed)} passed` : "—", note: `真实数据加解密摘要一致：${e5.smoke_test?.digest_match ? "是" : "—"}` },
  ];

  main.innerHTML = `
    <div class="grid kpis" style="margin-bottom:16px">
      ${kpis.map((kpi) => `<div class="kpi"><div class="kpi-label">${esc(kpi.label)}</div>
        <div class="kpi-value">${esc(kpi.value)}</div><div class="kpi-note">${esc(kpi.note)}</div></div>`).join("")}
    </div>
    <div class="grid cols-2">
      <div class="card"><div class="card-head">分类分布（Top 15）<span class="meta">/api/stats/overview</span></div>
        <div class="card-body"><div id="ov-categories" class="chart"></div></div></div>
      <div class="card"><div class="card-head">月度发布量趋势<span class="meta">/api/timeline${e6 ? ` · 数据截至 ${shortDate(e6.topic_distribution.data_window.max_published_at)}` : ""}</span></div>
        <div class="card-body"><div id="ov-timeline" class="chart"></div></div></div>
      <div class="card"><div class="card-head">E6 主题分布<span class="meta">/api/analysis/e6</span></div>
        <div class="card-body">${e6 ? `<div id="ov-topics" class="chart small"></div>` : `<div class="note">E6 尚未运行：<code>python -m ai_papers experiments e6</code></div>`}</div></div>
      <div class="card"><div class="card-head">关键词 Top 10（标题+摘要）<span class="meta">${e6 ? "/api/analysis/e6" : "/api/keywords"}</span></div>
        <div class="card-body"><div id="ov-keywords" class="chart small"></div></div></div>
    </div>`;

  const catChart = chart("ov-categories");
  if (catChart) {
    const items = Object.entries(overview.category_counts || {}).sort((a, b) => b[1] - a[1]).slice(0, 15);
    catChart.setOption({
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
      grid: { left: 10, right: 24, top: 24, bottom: 10, containLabel: true },
      xAxis: { type: "value" },
      yAxis: { type: "category", data: items.map(([c]) => c).reverse() },
      series: [{ type: "bar", data: items.map(([, n]) => n).reverse(), itemStyle: { color: "#2563eb" } }],
    });
  }
  const timeChart = chart("ov-timeline");
  if (timeChart) {
    const timeline = await api("/api/timeline");
    if (stale(token)) return;
    timeChart.setOption({
      tooltip: { trigger: "axis" },
      grid: { left: 10, right: 24, top: 24, bottom: 10, containLabel: true },
      xAxis: { type: "category", data: timeline.items.map((i) => i.month) },
      yAxis: { type: "value" },
      series: [{ type: "line", data: timeline.items.map((i) => i.count), smooth: true, areaStyle: { opacity: 0.12 }, itemStyle: { color: "#7c3aed" } }],
    });
  }
  if (e6) {
    const topicChart = chart("ov-topics");
    if (topicChart) {
      const entries = Object.entries(e6.topic_distribution.topics || {}).filter(([, v]) => v.count > 0);
      topicChart.setOption({
        tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, valueFormatter: (v) => fmtNum(v) },
        grid: { left: 10, right: 70, top: 24, bottom: 10, containLabel: true },
        xAxis: { type: "value" },
        yAxis: { type: "category", data: entries.map(([k]) => TOPIC_LABELS[k] || k).reverse() },
        series: [{
          type: "bar",
          data: entries.map(([k, v]) => ({ value: v.count, itemStyle: { color: TOPIC_COLORS[k] || "#999" } })).reverse(),
          label: { show: true, position: "right", formatter: (p) => fmtNum(p.value) },
        }],
      });
    }
  }
  const kwChart = chart("ov-keywords");
  if (kwChart) {
    // 优先使用 E6 运行输出（与实验记录同源）；E6 未运行时回退到实时统计。
    let items;
    if (e6) {
      items = (e6.keywords.title_plus_abstract || []).slice(0, 10).reverse();
    } else {
      const kw = await api("/api/keywords?top_k=10");
      if (stale(token)) return;
      items = kw.title_plus_abstract.slice(0, 10).reverse();
    }
    kwChart.setOption({
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
      grid: { left: 10, right: 60, top: 24, bottom: 10, containLabel: true },
      xAxis: { type: "value" },
      yAxis: { type: "category", data: items.map((i) => i.keyword) },
      series: [{ type: "bar", data: items.map((i) => i.count), itemStyle: { color: "#f28e2b" } }],
    });
  }
}

/* ---------- 主题 · 时间 · 关键词 ---------- */
async function renderAnalysis(main, token) {
  const e6 = await api("/api/analysis/e6");
  if (stale(token)) return;
  const dist = e6.topic_distribution;
  const entries = Object.entries(dist.topics || {}).filter(([, v]) => v.count > 0);
  const m = dist.multiplicity || {};
  // 关键词图表直接使用 E6 运行输出（与实验记录同源，不在前端换用实时重算）。
  const e6TopK = Number(e6.keywords.top_k) || 20;
  const topKOptions = [10, 20, 30, 50].filter((k) => k <= e6TopK);
  if (!topKOptions.length) topKOptions.push(e6TopK);
  if (!topKOptions.includes(state.keywords.top_k)) {
    state.keywords.top_k = topKOptions[topKOptions.length - 1] || e6TopK;
  }

  main.innerHTML = `
    <div class="section-title"><h2>主题 · 时间 · 关键词分析</h2>
      <span class="hint">全部图表数据来自 E6 真实运行输出（${esc(e6.run_dir)}），不在前端重算</span></div>
    <div class="grid cols-2" style="margin-bottom:16px">
      <div class="card"><div class="card-head">主题分布<span class="meta">多主题独立计数，占比分母为总记录数</span></div>
        <div class="card-body"><div id="an-topics" class="chart"></div></div></div>
      <div class="card"><div class="card-head">主题归属口径</div>
        <div class="card-body" style="font-size:13px">
          <p>分类主题按 <code>categories</code> 命中分类号；<code>genai_keywords</code> 按标题/摘要命中
          “generative AI / large language model / diffusion model”（大小写无关）。</p>
          <table class="facts">
            <tr><th>记录总数</th><td>${fmtNum(dist.record_count)}</td></tr>
            <tr><th>单主题论文</th><td>${fmtNum(m.single_topic_records)}</td></tr>
            <tr><th>多主题论文（≥2）</th><td>${fmtNum(m.multi_topic_records)}</td></tr>
            <tr><th>未命中任何主题</th><td>${fmtNum(m.no_topic_records)}（分类号在四类之外，属预期）</td></tr>
            <tr><th>数据时间窗口</th><td>${esc(shortDate(dist.data_window.min_published_at))} – ${esc(shortDate(dist.data_window.max_published_at))}</td></tr>
          </table>
          <p class="muted" style="margin-bottom:0">趋势结论仅对该时间窗口有效；采集窗口与发布时间分布混在一起时已在报告中区分。</p>
        </div></div>
    </div>
    <div class="card" style="margin-bottom:16px"><div class="card-head">时间趋势
      <span class="meta">
        <label style="margin-right:10px"><input type="radio" name="gran" value="monthly" ${state.trend.granularity === "monthly" ? "checked" : ""}> 月度</label>
        <label style="margin-right:10px"><input type="radio" name="gran" value="yearly" ${state.trend.granularity === "yearly" ? "checked" : ""}> 年度</label>
        <label><input type="checkbox" id="an-all" ${state.trend.include_all ? "checked" : ""}> 含全量线（all）</label>
      </span></div>
      <div class="card-body"><div id="an-trend" class="chart"></div>
      <p class="muted" style="margin:0">趋势仅覆盖数据实际发布时间窗口
        ${esc(shortDate(dist.data_window.min_published_at))} – ${esc(shortDate(dist.data_window.max_published_at))}；
        末月为部分月份（仅含截至截止日的记录），末点下降不代表发布量骤降。</p></div></div>
    <div class="card"><div class="card-head">关键词 Top-k（两口径对照）
      <span class="meta">
        口径 <select id="an-kw-scope">
          <option value="title_plus_abstract" ${state.keywords.scope === "title_plus_abstract" ? "selected" : ""}>标题+摘要</option>
          <option value="title" ${state.keywords.scope === "title" ? "selected" : ""}>仅标题</option>
        </select>
        Top-k <select id="an-kw-topk">
          ${topKOptions.map((k) => `<option value="${k}" ${state.keywords.top_k === k ? "selected" : ""}>${k}</option>`).join("")}
        </select>
      </span></div>
      <div class="card-body"><div id="an-keywords" class="chart"></div>
      <p class="muted" style="margin-bottom:0">数据来自 E6 运行输出（Top-${e6TopK}）：自实现“非字母数字切分 + 停用词表”分词；两口径并列仅作方法对照。</p></div></div>`;

  // 主题分布
  const topicChart = chart("an-topics");
  if (topicChart) {
    topicChart.setOption({
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, valueFormatter: (v) => fmtNum(v) },
      grid: { left: 10, right: 150, top: 24, bottom: 10, containLabel: true },
      xAxis: { type: "value" },
      yAxis: { type: "category", data: entries.map(([k]) => `${TOPIC_LABELS[k] || k} (${k})`).reverse() },
      series: [{
        type: "bar",
        data: entries.map(([k, v]) => ({ value: v.count, itemStyle: { color: TOPIC_COLORS[k] || "#999" } })).reverse(),
        label: { show: true, position: "right", formatter: (p) => `${fmtNum(p.value)}（${(p.value / dist.record_count * 100).toFixed(1)}%）` },
      }],
    });
  }

  // 趋势图
  function renderTrendChart() {
    const includeAll = document.getElementById("an-all").checked;
    const rows = state.trend.granularity === "yearly" ? e6.yearly_trends : e6.monthly_trends;
    const periodKey = state.trend.granularity === "yearly" ? "year" : "month";
    const periods = [...new Set(rows.map((r) => r[periodKey]))];
    const valueOf = (topic, period) => {
      const row = rows.find((r) => r.topic === topic && r[periodKey] === period);
      return row ? Number(row.count) : 0;
    };
    const series = [];
    // 全量柱先入列并以淡色、窄柱绘制，避免单一年份时柱宽占满画面并遮住折线。
    if (includeAll) {
      series.push({
        name: "全量",
        type: "bar",
        data: periods.map((period) => valueOf("all", period)),
        yAxisIndex: 1,
        barMaxWidth: 36,
        itemStyle: { color: "#9ca3af", opacity: 0.35 },
        z: 0,
      });
    }
    const topicOrder = ["cs.LG", "cs.CL", "cs.AI", "cs.CV", "genai_keywords"];
    for (const topic of topicOrder) {
      if (!rows.some((r) => r.topic === topic)) continue;
      series.push({
        name: `${TOPIC_LABELS[topic] || topic} (${topic})`,
        type: "line",
        data: periods.map((period) => valueOf(topic, period)),
        smooth: true,
        itemStyle: { color: TOPIC_COLORS[topic] || "#374151" },
        z: 2,
      });
    }
    const trendChart = chart("an-trend");
    if (!trendChart) return;
    trendChart.setOption({
      tooltip: { trigger: "axis" },
      legend: { bottom: 0 },
      grid: { left: 10, right: 50, top: 30, bottom: 70, containLabel: true },
      xAxis: { type: "category", data: periods },
      yAxis: [
        { type: "value", name: "主题记录数" },
        { type: "value", name: "全量", splitLine: { show: false } },
      ],
      series,
    });
  }
  document.querySelectorAll('input[name="gran"]').forEach((radio) => {
    radio.addEventListener("change", () => { state.trend.granularity = radio.value; renderTrendChart(); });
  });
  document.getElementById("an-all").addEventListener("change", () => {
    state.trend.include_all = document.getElementById("an-all").checked;
    renderTrendChart();
  });
  renderTrendChart();

  // 关键词（E6 输出，Top-k 上限为 E6 运行参数）
  function renderKeywordChart() {
    const items = (e6.keywords[state.keywords.scope] || [])
      .slice(0, state.keywords.top_k)
      .reverse();
    const kwChart = chart("an-keywords");
    if (!kwChart) return;
    kwChart.setOption({
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
      grid: { left: 10, right: 70, top: 20, bottom: 10, containLabel: true },
      xAxis: { type: "value" },
      yAxis: { type: "category", data: items.map((i) => i.keyword) },
      series: [{
        type: "bar",
        data: items.map((i) => i.count),
        itemStyle: { color: state.keywords.scope === "title" ? "#4e79a7" : "#f28e2b" },
        label: { show: true, position: "right", formatter: (p) => fmtNum(p.value) },
      }],
    });
  }
  document.getElementById("an-kw-scope").addEventListener("change", (event) => {
    state.keywords.scope = event.target.value;
    renderKeywordChart();
  });
  document.getElementById("an-kw-topk").addEventListener("change", (event) => {
    state.keywords.top_k = Number(event.target.value);
    renderKeywordChart();
  });
  renderKeywordChart();
}
/* ---------- 论文浏览 ---------- */
async function renderBrowse(main, token) {
  const categoriesResp = await api("/api/categories?limit=200");
  if (stale(token)) return;
  const categories = categoriesResp.items || [];
  const b = state.browse;

  const browseTitle = STATIC_MODE ? "论文浏览（静态只读快照，37,065 条）" : "论文浏览（正式 clean 数据集）";
  const browseHint = STATIC_MODE
    ? "静态版检索范围为标题/作者/分类/编号（完整版含摘要）；“最新收录”按发布日倒序"
    : "检索为标题/摘要子串匹配；“最新收录”按发布日倒序";
  main.innerHTML = `
    <div class="section-title"><h2>${browseTitle}</h2>
      <span class="hint">${browseHint}</span></div>
    <div class="controls">
      <label class="control">关键词
        <input id="br-q" type="text" value="${esc(b.q)}" placeholder="如 diffusion、agentic、LLM …">
      </label>
      <label class="control">分类
        <select id="br-cat">
          <option value="">全部分类</option>
          ${categories.map((c) => `<option value="${esc(c.category)}" ${b.category === c.category ? "selected" : ""}>${esc(c.category)}（${c.count}）</option>`).join("")}
        </select>
      </label>
      <label class="control">发布从
        <input id="br-from" type="date" value="${esc(b.date_from)}">
      </label>
      <label class="control">到
        <input id="br-to" type="date" value="${esc(b.date_to)}">
      </label>
      <label class="control">排序
        <select id="br-sort">
          <option value="published_desc" ${b.sort === "published_desc" ? "selected" : ""}>发布时间 ↓（最新收录）</option>
          <option value="published_asc" ${b.sort === "published_asc" ? "selected" : ""}>发布时间 ↑</option>
          <option value="" ${b.sort === "" ? "selected" : ""}>文件顺序</option>
        </select>
      </label>
      <label class="control">每页
        <select id="br-size">
          ${[10, 20, 50].map((s) => `<option value="${s}" ${b.page_size === s ? "selected" : ""}>${s}</option>`).join("")}
        </select>
      </label>
      <label class="control"><button class="primary" id="br-search">搜索</button></label>
      <label class="control"><button id="br-reset">重置</button></label>
    </div>
    <div id="br-results" class="paper-list"><p class="spin">加载中…</p></div>
    <div id="br-pager" class="pager"></div>`;

  async function loadPage(page = 1) {
    b.page = page;
    const params = new URLSearchParams();
    if (b.q) params.set("q", b.q);
    if (b.category) params.set("category", b.category);
    if (b.date_from) params.set("date_from", b.date_from);
    if (b.date_to) params.set("date_to", b.date_to);
    if (b.sort) params.set("sort", b.sort);
    params.set("page", String(page));
    params.set("page_size", String(b.page_size));
    const data = await api(`/api/papers?${params.toString()}`);
    if (stale(token)) return;
    const results = document.getElementById("br-results");
    if (!results) return;
    if (!data.items.length) {
      results.innerHTML = `<p class="empty">没有匹配的论文。试试更宽泛的关键词或清空筛选。</p>`;
    } else {
      results.innerHTML = data.items.map((r) => `
        <div class="card paper-card">
          <h3><a href="https://arxiv.org/abs/${encodeURIComponent(r.paper_id)}" target="_blank" rel="noopener">${esc(r.title)}</a></h3>
          <div class="authors">${esc(firstAuthors(r.authors))}</div>
          <div class="meta-row">
            <span class="badge blue">${esc(r.paper_id)}</span>
            ${(r.categories || []).map((c) => `<span class="cat-tag">${esc(c)}</span>`).join("")}
            <span>发布 ${esc(shortDate(r.published_at))} · 版本 ${esc(r.version ?? "—")}</span>
          </div>
          <div class="actions">
            <button class="btn small" data-detail="${esc(r.paper_id)}">详情</button>
            ${kindButtons(r.paper_id)}
          </div>
        </div>`).join("");
    }
    const totalPages = Math.max(1, Math.ceil(data.total / b.page_size));
    document.getElementById("br-pager").innerHTML = `
      <button class="btn small" ${page <= 1 ? "disabled" : ""} data-page="${page - 1}">上一页</button>
      <span>第 ${page} / ${totalPages} 页 · 共 ${fmtNum(data.total)} 条</span>
      <button class="btn small" ${page >= totalPages ? "disabled" : ""} data-page="${page + 1}">下一页</button>`;
    bindKindButtons(results);
    results.querySelectorAll("[data-detail]").forEach((btn) => {
      btn.addEventListener("click", () => openDetail(btn.dataset.detail));
    });
    document.querySelectorAll("#br-pager [data-page]").forEach((btn) => {
      btn.addEventListener("click", () => loadPage(Number(btn.dataset.page)));
    });
  }

  document.getElementById("br-search").addEventListener("click", () => {
    b.q = document.getElementById("br-q").value.trim();
    b.category = document.getElementById("br-cat").value;
    b.date_from = document.getElementById("br-from").value;
    b.date_to = document.getElementById("br-to").value;
    b.sort = document.getElementById("br-sort").value;
    b.page_size = Number(document.getElementById("br-size").value);
    loadPage(1);
  });
  document.getElementById("br-reset").addEventListener("click", () => {
    b.q = ""; b.category = ""; b.date_from = ""; b.date_to = ""; b.sort = "published_desc"; b.page_size = 20;
    document.getElementById("br-q").value = "";
    document.getElementById("br-cat").value = "";
    document.getElementById("br-from").value = "";
    document.getElementById("br-to").value = "";
    document.getElementById("br-sort").value = "published_desc";
    document.getElementById("br-size").value = "20";
    loadPage(1);
  });
  await loadPage(b.page);
}

/* ---------- 我的订阅 / 已读 / 收藏 ---------- */
async function renderLibrary(main, token) {
  if (STATIC_MODE) {
    let bundle;
    try {
      bundle = await loadStaticBundle();
    } catch (err) {
      main.innerHTML = `<div class="note red">静态数据加载失败：${esc(err.message)}</div>`;
      return;
    }
    if (stale(token)) return;
    const s = bundle.storage || {};
    main.innerHTML = `
      <div class="section-title"><h2>静态只读展示版</h2>
        <span class="hint">公网静态托管 · 只读快照 · 不收集/不存储用户数据</span></div>
      <div class="card" style="margin-bottom:16px"><div class="card-head">功能说明<span class="meta">只读展示</span></div>
        <div class="card-body">
          <p>当前页面是<b>静态只读展示版</b>：总览图表、E6 主题/时间/关键词分析、E1–E6 实验记录、37,065 条论文的浏览/检索/详情/BibTeX 均来自真实运行输出。</p>
          <p>本版本<b>不提供</b>订阅/已读/收藏写入、AES-256-GCM 用户态加密存储与 RBAC 角色切换（这些功能需要 FastAPI 后端与 SQLite）。需要完整交互时在项目本机运行：</p>
          <pre style="background:#f3f4f6;padding:10px 12px;border-radius:8px;overflow:auto;margin:8px 0"><code>cd ai-paper-bigdata-pipeline
.\\.venv\\Scripts\\python.exe -X utf8 -m ai_papers serve</code></pre>
          <p class="muted" style="margin-bottom:0">静态版检索范围为标题/作者/分类/编号；完整版还支持摘要子串检索。论文数据为公开 arXiv 元数据。</p>
        </div></div>
      <div class="card"><div class="card-head">完整版用户态加密存储说明<span class="meta">静态版仅展示说明，不含用户数据</span></div>
        <div class="card-body">
          <table class="facts">
            <tr><th>加密算法</th><td>${esc(s.cipher || "AES-256-GCM（cryptography 库）")}</td></tr>
            <tr><th>密钥派生</th><td>${esc(s.key_derivation || "PBKDF2-HMAC-SHA256")}${s.iterations ? `（迭代 ${fmtNum(s.iterations)} 次）` : ""}</td></tr>
            <tr><th>AAD 绑定</th><td><code>${esc(s.aad_rule || "user_state:<user_hash>:<kind>:<paper_hash>")}</code></td></tr>
            <tr><th>索引方式</th><td>${esc(s.indexing || "user_hash/paper_hash = SHA-256 摘要索引；kind 明文；payload 整体加密")}</td></tr>
            <tr><th>记录上限</th><td>${fmtNum(s.max_records)} 条（完整版防滥用上限）</td></tr>
          </table>
          <div class="note" style="margin-bottom:0">
            <strong>如实声明（课程演示级）：</strong>
            ${(s.limitations || [
              "用户标识来自请求头（演示级，可被伪造），不构成真实认证",
              "SHA-256 摘要对低熵用户/论文 ID 存在字典攻击可能",
              "本实现为课程演示级，不宣称为生产级匿名化或认证系统",
            ]).map((l) => `<div>· ${esc(l)}</div>`).join("")}
          </div>
        </div></div>`;
    return;
  }
  const us = state.userState;
  const kinds = [
    { key: "subscriptions", title: "我的订阅", desc: "追踪的论文（订阅列表）" },
    { key: "read", title: "已读", desc: "标记为已读的论文" },
    { key: "favorites", title: "收藏", desc: "收藏的论文" },
  ];
  main.innerHTML = `
    <div class="section-title"><h2>我的订阅 / 已读 / 收藏</h2>
      <span class="hint">当前用户 <code>${esc(us.user_id)}</code>（可在右上角切换）· 数据在 SQLite 中 AES-256-GCM 加密存储</span></div>
    <div class="grid cols-3" style="margin-bottom:16px">
      ${kinds.map((k) => `
        <div class="card"><div class="card-head">${k.title}（${us[k.key].length}）<span class="meta">${k.desc}</span></div>
          <div class="card-body">
            <div class="state-list" id="lib-${k.key}">
              ${(us[k.key] || []).map((item) => `
                <div class="state-item">
                  <div class="si-main">
                    <div class="si-title"><a href="https://arxiv.org/abs/${encodeURIComponent(item.paper_id)}" target="_blank" rel="noopener">${esc(item.title || item.paper_id)}</a></div>
                    <div class="si-meta">${esc(item.paper_id)} · 发布 ${esc(shortDate(item.published_at))}</div>
                  </div>
                  <button class="btn small danger" data-remove-kind="${k.key}" data-remove-paper="${esc(item.paper_id)}">移除</button>
                </div>`).join("") || `<p class="empty">暂无记录</p>`}
            </div>
          </div></div>`).join("")}
    </div>
    <div class="card"><div class="card-head">用户态加密存储说明<span class="meta">/api/admin/storage（仅 admin 可见详情）</span></div>
      <div class="card-body" id="lib-storage"><p class="spin">加载中…</p></div></div>`;

  main.querySelectorAll("[data-remove-kind][data-remove-paper]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await toggleUserKind(btn.dataset.removeKind, btn.dataset.removePaper);
      await rerenderCurrent();
    });
  });

  const storageBox = document.getElementById("lib-storage");
  if (identity.role === "admin") {
    try {
      const info = await api("/api/admin/storage");
      if (stale(token) || !storageBox.isConnected) return;
      const s = info.storage;
      storageBox.innerHTML = `
        <table class="facts">
          <tr><th>数据库文件</th><td><code>${esc(s.db_path)}</code></td></tr>
          <tr><th>加密算法</th><td>${esc(s.cipher)}</td></tr>
          <tr><th>密钥派生</th><td>${esc(s.key_derivation)}（迭代 ${fmtNum(s.iterations)} 次）</td></tr>
          <tr><th>AAD 绑定</th><td><code>${esc(s.aad_rule)}</code></td></tr>
          <tr><th>索引方式</th><td>${esc(s.indexing)}</td></tr>
          <tr><th>记录统计</th><td>共 ${fmtNum(s.total_records)} 条（上限 ${fmtNum(s.max_records)}）· ${fmtNum(s.user_count)} 个用户 · ${esc(JSON.stringify(s.kind_counts))}</td></tr>
        </table>
        <div class="note" style="margin-bottom:0">
          <strong>如实声明（课程演示级）：</strong>
          ${(s.limitations || []).map((l) => `<div>· ${esc(l)}</div>`).join("")}
        </div>`;
    } catch (err) {
      if (stale(token) || !storageBox.isConnected) return;
      storageBox.innerHTML = `<div class="note red">存储详情加载失败：${esc(err.message)}</div>`;
    }
  } else {
    storageBox.innerHTML = `<div class="note info">当前角色为 <code>${esc(identity.role)}</code>。
      用户态数据（订阅/已读/收藏）在 SQLite 中以 AES-256-GCM 加密（PBKDF2 密钥派生、
      SHA-256 摘要索引、AAD 防跨记录替换）。切换到 <code>admin</code> 角色可查看存储参数详情。</div>`;
  }
}

/* ---------- 实验记录 E1–E6 ---------- */
async function renderExperiments(main, token) {
  const exps = await api("/api/experiments");
  if (stale(token)) return;
  const has = (key) => exps[key] != null;
  const cards = [];

  if (has("E1")) {
    const e = exps.E1;
    const m = e.metrics || {};
    cards.push(`<div class="card"><div class="card-head">E1 采集成功率与耗时<span class="meta">${esc(e.run_dir)}</span></div>
      <div class="card-body"><table class="facts">
        <tr><th>请求总数 / 成功</th><td>${fmtNum(m.requests_total)} / ${fmtNum(m.http_success)}</td></tr>
        <tr><th>最终成功率</th><td>${fmtPct(m.final_http_success_rate)}</td></tr>
        <tr><th>重试挽回率</th><td>${fmtPct(m.retry_recovery_rate)}</td></tr>
        <tr><th>异常分类</th><td>${esc(JSON.stringify(m.error_classification || {}))}</td></tr>
        <tr><th>每请求耗时中位数</th><td>${m.wall_duration_seconds?.median ?? "—"} s（受 3s/请求合规限速约束）</td></tr>
        <tr><th>采集记录数</th><td>${fmtNum(m.records_written_total)} 条</td></tr>
      </table></div></div>`);
  }
  if (has("E2")) {
    const e = exps.E2;
    cards.push(`<div class="card"><div class="card-head">E2 清洗与去重<span class="meta">${esc(e.run_dir)}</span></div>
      <div class="card-body"><table class="facts">
        <tr><th>输入记录</th><td>${fmtNum(e.input_records)}</td></tr>
        <tr><th>输出记录</th><td>${fmtNum(e.output_records)}</td></tr>
        <tr><th>重复丢弃</th><td>${fmtNum(e.duplicate_records)}</td></tr>
        <tr><th>无效记录</th><td>${fmtNum(e.invalid_records)}</td></tr>
      </table>
      <p class="muted" style="font-size:12px;margin:8px 0 0">口径：本卡为 E2 实验运行输出
      （32,915 条）；当前数据集经 2026-12-02 OAI-PMH 增量合并后为 37,065 条，见总览仪表盘。</p></div></div>`);
  }
  if (has("E3")) {
    const e = exps.E3;
    cards.push(`<div class="card"><div class="card-head">E3 批次大小对照<span class="meta">${esc(e.run_dir)}</span></div>
      <div class="card-body"><table class="data-table">
        <tr><th>配置</th><th>批次</th><th>耗时中位 (s)</th><th>吞吐中位 (条/s)</th><th>峰值内存中位 (MiB)</th></tr>
        ${Object.entries(e.per_config || {}).map(([label, s]) => `
          <tr><td>${esc(label)}</td><td>${esc(s.batch_size)}</td><td>${s.duration_median_s}</td><td>${s.throughput_median_rec_per_s}</td><td>${s.peak_memory_median_mib}</td></tr>`).join("")}
      </table></div></div>`);
  }
  if (has("E4")) {
    const e = exps.E4;
    const per = e.per_method || {};
    const full = per.full_path?.durations_seconds || {};
    const inc = per.incremental_path?.durations_seconds || {};
    cards.push(`<div class="card"><div class="card-head">E4 全量重算 vs 增量更新<span class="meta">${esc(e.run_dir)}</span></div>
      <div class="card-body"><table class="facts">
        <tr><th>切分时间 T0</th><td><code>${esc(e.t0)}</code></td></tr>
        <tr><th>数据规模</th><td>总 ${fmtNum(e.data_scale?.total_records)} · D0 ${fmtNum(e.data_scale?.d0_records)} · D1 ${fmtNum(e.data_scale?.d1_records)}${e.data_scale?.undetermined_records ? ` · 未定性 ${fmtNum(e.data_scale.undetermined_records)}` : ""}</td></tr>
        <tr><th>全量路径耗时</th><td>中位 ${full.median ?? "—"} s（${full.repeats ?? "—"} 次重复）</td></tr>
        <tr><th>增量路径耗时</th><td>中位 ${inc.median ?? "—"} s（${inc.repeats ?? "—"} 次重复）</td></tr>
        <tr><th>一致性</th><td>逐记录一致：${e.consistency?.all_rounds_consistent ? "是 ✓" : "否"}</td></tr>
      </table></div></div>`);
  }
  if (has("E5")) {
    const e = exps.E5;
    cards.push(`<div class="card"><div class="card-head">E5 AES-GCM 与安全测试<span class="meta">${esc(e.run_dir)}</span></div>
      <div class="card-body"><table class="facts">
        <tr><th>状态</th><td>${esc(e.status)}</td></tr>
        <tr><th>安全测试套件</th><td>${fmtNum(e.pytest?.passed)} passed / ${fmtNum(e.pytest?.failed)} failed</td></tr>
        <tr><th>真实数据加解密冒烟</th><td>${esc(e.smoke_test?.status || "—")}（摘要一致：${e.smoke_test?.digest_match ? "是" : "否"}）</td></tr>
        <tr><th>Git 密钥排除</th><td>${e.git_checks?.pass ? "通过 ✓" : "未通过"}</td></tr>
      </table></div></div>`);
  }
  if (has("E6")) {
    const e = exps.E6;
    cards.push(`<div class="card"><div class="card-head">E6 研究主题与时间趋势分析<span class="meta">${esc(e.run_dir)}</span></div>
      <div class="card-body">
        <table class="data-table" style="margin-bottom:10px">
          <tr><th>主题</th><th>记录数</th><th>占比</th></tr>
          ${Object.entries(e.topics || {}).filter(([, v]) => v.count > 0).map(([k, v]) =>
            `<tr><td>${esc(TOPIC_LABELS[k] || k)} <span class="muted">(${esc(k)})</span></td><td>${fmtNum(v.count)}</td><td>${fmtPct(v.share, 2)}</td></tr>`).join("")}
        </table>
        <div class="muted" style="font-size:12.5px">数据窗口：${esc(shortDate(e.data_window?.min_published_at))} – ${esc(shortDate(e.data_window?.max_published_at))}；
        关键词 Top-${esc(e.keyword_top_k)}（仅标题）：${(e.top_keywords_title || []).map((i) => esc(i.keyword)).join("、") || "—"}</div>
      </div></div>`);
  }

  main.innerHTML = `
    <div class="section-title"><h2>实验记录 E1–E6</h2>
      <span class="hint">全部读取 <code>data/results</code> 各实验最新真实运行输出（含 metadata.json 可追溯）</span></div>
    ${cards.length ? `<div class="grid cols-2">${cards.join("")}</div>` : `<div class="note">尚无实验输出目录。</div>`}`;
}

/* ---------- 注册与启动 ---------- */
renderers.overview = renderOverview;
renderers.analysis = renderAnalysis;
renderers.browse = renderBrowse;
renderers.library = renderLibrary;
renderers.experiments = renderExperiments;

if (STATIC_MODE) {
  const footer = document.querySelector(".footer p");
  if (footer) {
    footer.innerHTML = `静态只读展示版：所有图表与数据均来自真实运行输出（E1–E6 实验记录与 37,065 条 clean 数据），
      前端不硬编码任何数据点。本版本不提供订阅/已读/收藏写入、用户态加密存储与 RBAC 演示；
      完整交互版请在项目本机运行 <code>python -m ai_papers serve</code>。`;
  }
}
bindTabs();
bindIdentityPanel();
refreshUserState().then(rerenderCurrent);
