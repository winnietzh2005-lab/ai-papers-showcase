/* PaperScope · 转义、格式化与共享口径解析（原生 JS，无构建、无外部依赖）。
 * 所有动态文本进入 HTML 前必须经 esc()；数字统一千分位与等宽排版。
 * Phase 1.1：计数解析（parseCount）、月度/年度序列与边界（caliber）、增量证据状态
 * （incrementalState）集中在此，供总览 / 科研分析 / 数据治理 / 运行台账共用，
 * 避免同一数据在不同页面得到不同解释。
 */
(function () {
  "use strict";
  const PS = (window.PS = window.PS || {});

  function esc(text) {
    return String(text ?? "").replace(/[&<>"']/g, (ch) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
    ));
  }

  function fmtNum(n) {
    if (n == null || n === "" || Number.isNaN(Number(n))) return "—";
    return Number(n).toLocaleString("zh-CN");
  }

  /** 比率（0–1）→ 百分数字符串。 */
  function fmtPct(x, digits = 1) {
    if (x == null || Number.isNaN(Number(x))) return "—";
    return (Number(x) * 100).toFixed(digits) + "%";
  }

  /** 计数 ÷ 分母 → 百分数字符串；分母缺失或 ≤ 0 时返回 "—"。 */
  function fmtShare(count, total, digits = 1) {
    if (count == null || total == null || Number(total) <= 0) return "—";
    return (Number(count) / Number(total) * 100).toFixed(digits) + "%";
  }

  function shortDate(iso) { return iso ? String(iso).slice(0, 10) : "—"; }

  function firstAuthors(authors) {
    const list = authors || [];
    const shown = list.slice(0, 3).join(", ");
    return shown + (list.length > 3 ? ` 等 ${list.length} 人` : "");
  }

  /** 运行目录名 `YYYYMMDD_HHMMSS_xxx` → `YYYY-MM-DD`（取不到返回 null）。 */
  function runDate(runDir) {
    const m = /^(\d{4})(\d{2})(\d{2})_/.exec(String(runDir || ""));
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
  }

  /** 恒等式/关联校验的文本状态标记（颜色之外同时给出文字与符号）。 */
  function checkMark(ok) {
    if (ok === true) return `<span class="id-ok">✓ 通过</span>`;
    if (ok === false) return `<span class="id-bad">✗ 不一致</span>`;
    return `<span class="id-na">— 数据不足</span>`;
  }

  /* ---------- 共享计数解析（Phase 1.1 任务 C） ---------- */
  /**
   * 计数解析：null / undefined / 空串 / 纯空白 / 缺列 / 非法值（非数字、负数、布尔、NaN、
   * Infinity、科学计数等）一律为 null（缺失）；合法数字 0 与字符串 "0" / " 0 " 保留为 0。
   * 总览与科研分析、明细表、CSV 共用同一函数。
   */
  function parseCount(value) {
    if (value == null || typeof value === "boolean") return null;
    if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
    if (typeof value !== "string") return null;
    const text = value.trim();
    if (!text) return null;
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(text)) return null;
    const n = Number(text);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  /* ---------- 共享月度 / 年度序列与边界判定 ---------- */
  function parseIso(value) {
    if (!value) return null;
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }

  /**
   * 把 E6 monthly_trends / yearly_trends 行解析为 (period → topic → count|null)。
   * 按 period + topic 建索引，不依赖 CSV 行位置；缺失/非法计数为 null（不补 0）。
   */
  function parseSeries(rows, periodKey = "month") {
    const periods = [];
    const byPeriod = new Map();
    const topics = [];
    for (const row of rows || []) {
      const period = String((row && row[periodKey]) || "").trim();
      const topic = String((row && row.topic) || "").trim();
      if (!period || !topic) continue;
      if (!byPeriod.has(period)) { byPeriod.set(period, {}); periods.push(period); }
      byPeriod.get(period)[topic] = parseCount(row.count);
      if (!topics.includes(topic)) topics.push(topic);
    }
    periods.sort();
    return { periods, byPeriod, topics };
  }

  // 每月按该月 all 计算主题占比。环比仅比较相邻完整自然月，基数为零时无定义。
  function monthlyHeat(parsed, coverage, period, topic) {
    const [year, month] = period.split("-").map(Number);
    const prior = month === 1 ? (year - 1) + "-12" : year + "-" + String(month - 1).padStart(2,"0");
    const count = seriesCell(parsed, period, topic);
    const total = seriesCell(parsed, period, "all");
    const previous = seriesCell(parsed, prior, topic);
    const prevTotal = seriesCell(parsed, prior, "all");
    const valid = (n, d) => Number.isInteger(n) && Number.isInteger(d) && n >= 0 && d > 0 && n <= d;
    const share = valid(count, total) ? count / total : null;
    let reason = "";
    if (coverage.unknown) reason = "覆盖未知";
    else if (coverage.partial[period] || coverage.partial[prior]) reason = "含部分月";
    else if (!parsed.byPeriod.has(prior)) reason = "无上月";
    else if (share == null || !valid(previous, prevTotal)) reason = "数据不足";
    else if (previous === 0) reason = "上月为零";
    return {count, total, share, reason, growth:reason ? null : (count - previous) / previous};
  }

  function seriesCell(parsed, period, topic) {
    const row = parsed && parsed.byPeriod ? parsed.byPeriod.get(period) : null;
    if (!row || !Object.prototype.hasOwnProperty.call(row, topic)) return null;
    const value = row[topic];
    return value == null ? null : value;
  }

  function periodRange(period, kind) {
    if (kind === "year") {
      if (!/^\d{4}$/.test(period)) return null;
      const y = Number(period);
      return { start: Date.UTC(y, 0, 1), end: Date.UTC(y, 11, 31, 23, 59, 59) };
    }
    const m = /^(\d{4})-(\d{2})$/.exec(period);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return null;
    const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    return { start: Date.UTC(y, mo - 1, 1), end: Date.UTC(y, mo - 1, lastDay, 23, 59, 59) };
  }

  /**
   * 首尾期按实际 UTC 数据窗口（E6 data_window）标识是否部分覆盖：
   * - 窗口起点晚于首期起始 → 首期部分；起点恰为首日 00:00:00Z → 首期完整；
   * - 窗口终点早于末期结束 → 末期部分；终点达到末月最后一天 23:59:59Z → 末期完整。
   * 返回 partial（true/false）、coverage（每期覆盖说明，供 tooltip）、note（图例/脚注说明）。
   * 缺数据窗口时无法核验，首尾期保守标记为部分覆盖并注明「无法核验」。
   */
  function computePartialPeriods(periods, dataWindow, kind = "month", coverageInfo = null) {
    const partial = {};
    const coverage = {};
    const unit = kind === "year" ? "年" : "月";
    for (const p of periods) { partial[p] = false; coverage[p] = { text: "", partial: false, known: false }; }
    if (!periods.length) return { partial, coverage, note: "", unknown: false, verified: false, source: "unverified" };
    const first = periods[0];
    const last = periods[periods.length - 1];
    const minIso = dataWindow && dataWindow.min_published_at;
    const maxIso = dataWindow && dataWindow.max_published_at;
    const minT = parseIso(minIso);
    const maxT = parseIso(maxIso);
    const unknown = minT == null || maxT == null;
    const notes = [];
    if (!unknown) {
      const rFirst = periodRange(first, kind);
      if (rFirst && minT > rFirst.start) {
        partial[first] = true;
        notes.push(kind === "year" ? `${first} 年自 ${shortDate(minIso)} 起` : `${first} 自 ${shortDate(minIso).slice(5)} 起`);
      }
      const rLast = periodRange(last, kind);
      if (rLast && maxT < rLast.end) {
        partial[last] = true;
        notes.push(kind === "year" ? `${last} 年截至 ${shortDate(maxIso)}` : `${last} 截至 ${shortDate(maxIso).slice(5)}`);
      }
    } else {
      partial[first] = true;
      partial[last] = true;
    }
    if (periods.length === 1 && (partial[first] || partial[last])) partial[first] = true;
    for (const p of periods) {
      if (unknown) {
        coverage[p] = { text: "覆盖范围未知（缺数据时间窗口）", partial: partial[p], known: false };
        continue;
      }
      if (!partial[p]) {
        coverage[p] = { text: kind === "year" ? "完整自然年" : "完整自然月", partial: false, known: true };
        continue;
      }
      const parts = [];
      if (p === first && minT != null) parts.push(`自 ${shortDate(minIso)} 起`);
      if (p === last && maxT != null) parts.push(`截至 ${shortDate(maxIso)}`);
      coverage[p] = { text: `${parts.join("，")}（部分${unit}）`, partial: true, known: true };
    }
    let note;
    if (unknown) {
      note = `* 首尾${unit}可能仅覆盖部分日期（E6 未提供时间窗口 data_window，无法核验完整覆盖）`;
    } else if (notes.length) {
      note = `* 带星号的${unit}份仅覆盖部分日期（${notes.join("，")}）`;
    } else {
      note = `* 无部分${unit}份：首尾${unit}均覆盖完整自然${unit}`;
    }
    let verified = false;
    let source = "unverified";
    let unknownOut = unknown;
    // 覆盖审计（3.0.1）：已核验清单覆盖首尾窗口判定（渠道完整 + 自然月完整 + 日期口径一致）
    const cov = coverageInfo && coverageInfo.verified && kind === "month" ? coverageInfo : null;
    if (cov && cov.months && typeof cov.months === "object") {
      let used = false;
      for (const p of periods) {
        const entry = cov.months[p];
        if (!entry || typeof entry !== "object") continue;
        used = true;
        const isPartial = !!entry.partial;
        partial[p] = isPartial;
        coverage[p] = { text: String(entry.text || ""), partial: isPartial, known: true };
      }
      if (used) {
        verified = true;
        source = "coverage_audit";
        unknownOut = false;
        note = `* 覆盖审计：${cov.note || "已核验渠道覆盖、自然月完整与日期口径。"}`;
      }
    }
    return { partial, coverage, note, unknown: unknownOut, verified, source };
  }

  function isMultiYear(periods) {
    return new Set((periods || []).map((p) => String(p).slice(0, 4))).size > 1;
  }

  /** 横轴短标签：单一自然年用「8 月*」；跨年用「2025-12*」；年度用「2026 年*」。 */
  function periodAxisLabel(period, kind, partial, multiYear) {
    let text;
    if (kind === "year") text = `${period} 年`;
    else if (multiYear) text = period;
    else text = `${Number(String(period).slice(5, 7))} 月`;
    return partial ? text + "*" : text;
  }

  /** 悬停/表格完整标签：2026 年 8 月*（跨年也带年份，避免歧义）。 */
  function periodFullLabel(period, kind, partial) {
    const base = kind === "year"
      ? `${period} 年`
      : `${String(period).slice(0, 4)} 年 ${Number(String(period).slice(5, 7))} 月`;
    return base + (partial ? "*" : "");
  }

  /* ---------- 增量证据状态（Phase 1.1 任务 A） ---------- */
  const LINK_STATUS_LABEL = {
    verified: "当前数据集已核验",
    count_only: "计数一致，文件未核验",
    mismatch: "输出摘要失配，已拒绝关联",
    not_linked: "未建立关联",
    unavailable: "增量记录不可用",
  };
  const FILE_VERIFY_LABEL = {
    verified: "输出文件已核验（摘要一致）",
    unverified: "文件未核验（无可用输出摘要）",
    mismatch: "输出文件失配（摘要不一致）",
    unavailable: "输出文件不可核验",
  };
  const ARITH_LABEL = {
    ok: "计数校验通过",
    failed: "计数校验未通过",
    unknown: "计数校验未知",
    invalid: "含非法计数",
  };

  /**
   * 把 /api/overview/summary（或旧静态包 bundle.overview_summary）里的 incremental 块
   * 归一为统一证据状态。关键约束：
   * - 只有 link_status="verified" 且 dataset_verified=true 才算「当前数据集已核验」；
   * - 旧静态包没有 link_status 时保守降级：旧键 linked_to_dataset=true 最多按 count_only 处理；
   * - 旧键 linked_to_dataset 不单独驱动强核验文案、当前净新增或连线。
   */
  function incrementalState(inc) {
    const empty = {
      status: "unavailable", verified: false, countOnly: false, counts: null, reason: null,
      fileVerification: "unavailable", arithmetic: "unknown", legacyArithmetic: false,
      legacyBundle: false, runCompleted: null, runStatus: null, linkLabel: LINK_STATUS_LABEL.unavailable,
      fileLabel: FILE_VERIFY_LABEL.unavailable, arithmeticLabel: ARITH_LABEL.unknown,
      baseline: null, invalidFields: [], missingFields: [], runDir: null, source: null,
      outputSha256: null, datasetSha256: null, digestStatus: "missing", hardFail: false,
      raw: inc || null,
    };
    if (!inc || typeof inc !== "object") return empty;
    const available = inc.available === true;
    const legacyBundle = available && !inc.link_status;
    let status;
    if (!available) status = "unavailable";
    else if (inc.link_status) status = inc.link_status;
    else status = inc.linked_to_dataset === true ? "count_only" : "unavailable";
    // 防御：link_status=verified 必须同时带 dataset_verified===true，否则保守降级为仅计数证据
    if (status === "verified" && inc.dataset_verified !== true) status = "count_only";
    const verified = available && status === "verified" && inc.dataset_verified === true;
    const inferredLegacy = legacyBundle && !(inc.arithmetic && inc.arithmetic.status);
    const arith = (inc.arithmetic && inc.arithmetic.status)
      || (inferredLegacy ? (inc.linked_to_dataset === true ? "ok" : "unknown") : "unknown");
    let fv = inc.file_verification && inc.file_verification.state;
    if (!fv) fv = legacyBundle && status === "count_only" ? "unverified" : "unavailable";
    // 已知冲突 / 失配（硬失败）与「证据不完整、保持未知」分开呈现：
    // mismatch、not_linked 且不是 incomplete_fields（如恒等式冲突、非法计数、条数冲突）为硬失败。
    const hardFail = available && (status === "mismatch"
      || (status === "not_linked" && inc.reason !== "incomplete_fields"));
    return Object.assign({}, empty, {
      status,
      verified,
      hardFail,
      countOnly: available && status === "count_only",
      counts: available && inc.counts && typeof inc.counts === "object" ? inc.counts : null,
      reason: inc.reason || null,
      fileVerification: fv,
      arithmetic: arith,
      legacyArithmetic: !!(inc.arithmetic && inc.arithmetic.legacy) || inferredLegacy,
      legacyBundle,
      runCompleted: inc.run_completed === undefined ? null : inc.run_completed,
      runStatus: inc.run_status || inc.status || null,
      linkLabel: verified ? "当前数据集已核验" : (LINK_STATUS_LABEL[status] || status),
      fileLabel: FILE_VERIFY_LABEL[fv] || fv,
      arithmeticLabel: ARITH_LABEL[arith] || arith,
      baseline: inc.baseline || null,
      invalidFields: Array.isArray(inc.invalid_fields) ? inc.invalid_fields : [],
      missingFields: Array.isArray(inc.missing_fields) ? inc.missing_fields : [],
      runDir: inc.run_dir || null,
      source: inc.source || null,
      outputSha256: (inc.file_verification && inc.file_verification.output_sha256) || null,
      datasetSha256: (inc.file_verification && inc.file_verification.dataset_sha256) || null,
      digestStatus: (inc.file_verification && inc.file_verification.digest_status) || "missing",
      raw: inc,
    });
  }

  /** 界面角色文字：接口角色值保持 readonly / admin / none 不变。 */
  function roleLabel(role) {
    return { readonly: "读者", admin: "管理员", none: "无权限" }[role] || role || "—";
  }

  /* ---------- 研究总览 → 论文探索 联动（Phase 2A） ---------- */
  const LINK_CATEGORY_TOPICS = ["cs.LG", "cs.CL", "cs.AI", "cs.CV"];
  const LINK_KEYWORD_TOPIC = "genai_keywords";

  /** 某个月（YYYY-MM）的 UTC 日期区间：首日到当月最后一日（含闰年二月）。 */
  function monthBounds(month) {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(month || ""));
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    return { from: `${m[1]}-${m[2]}-01`, to: `${m[1]}-${m[2]}-${String(lastDay).padStart(2, "0")}` };
  }

  /**
   * 主题是否有等价的论文筛选能力（口径一致才开放精准联动）：
   * - all：全部论文（仅日期区间）；
   * - 四个 arXiv 分类：category 参数按 categories 任一分类匹配；
   * - genai_keywords：标题+摘要命中 E6 短语之一（后端 / 静态派生标记同口径）；
   * - E6 规则存在时校验分类表与关键词匹配字段；其余主题键不支持。
   */
  function topicSupport(topicKey, rule) {
    if (topicKey === "all") return { ok: true };
    if (topicKey === LINK_KEYWORD_TOPIC) {
      if (rule && Array.isArray(rule.keyword_phrases)) {
        const phrases = rule.keyword_phrases.filter((p) => typeof p === "string" && p.trim());
        if (!phrases.length) return { ok: false, reason: "E6 规则未记录关键词短语" };
      }
      if (rule && typeof rule.keyword_match_field === "string" && rule.keyword_match_field) {
        const field = rule.keyword_match_field;
        if (!(/title/i.test(field) && /abstract/i.test(field))) {
          return { ok: false, reason: "E6 关键词匹配字段不是标题+摘要" };
        }
      }
      return { ok: true };
    }
    if (LINK_CATEGORY_TOPICS.includes(topicKey)) {
      if (rule && Array.isArray(rule.categories) && !rule.categories.includes(topicKey)) {
        return { ok: false, reason: "E6 分类口径不包含该主题" };
      }
      return { ok: true };
    }
    return { ok: false, reason: "该主题没有等价的论文筛选能力" };
  }

  function parseCell(value) {
    const parts = String(value == null ? "" : value).split("~").map((s) => s.trim());
    if (parts.length !== 2) return null;
    const allowed = [...LINK_CATEGORY_TOPICS, LINK_KEYWORD_TOPIC];
    if (!parts.every((k) => allowed.includes(k))) return null;
    const uniq = canonicalTopicOrder([...new Set(parts)]);
    return uniq.length === 1 ? `${uniq[0]}~${uniq[0]}` : `${uniq[0]}~${uniq[1]}`;
  }

  function snapshotParams(snapshot) {
    if (!snapshot || !snapshot.dataset_sha256 || !snapshot.e6_run_dir) return {};
    return { snap: String(snapshot.dataset_sha256).slice(0, 12), run: String(snapshot.e6_run_dir) };
  }

  /**
   * 生成「研究总览 → 论文探索」联动参数（交给 PS.router.buildHash 统一校验/序列化）。
   * expect 为图表上该月/主题的命中数；缺失（null）时返回 null（不生成链接）。
   * Phase 2B-1：显式记录 origin_series（点的是哪条系列：all / 分类 / genai_keywords）
   * 与非敏感快照标识 snap/run，刷新后不再用当前筛选反推原图系列。
   */
  function discoveryParams({ month, topicKey, contextTopic, metric, expect, partial, snapshot }) {
    const bounds = monthBounds(month);
    if (!bounds || expect == null) return null;
    const params = {};
    if (topicKey === LINK_KEYWORD_TOPIC) params.genai_keywords = "1";
    else if (topicKey && topicKey !== "all") params.category = topicKey;
    params.date_from = bounds.from;
    params.date_to = bounds.to;
    params.from = "overview";
    params.topic = topicKey === "all" ? (contextTopic || "") : topicKey;
    params.metric = metric === "share" ? "share" : "count";
    params.month = month;
    params.expect = String(expect);
    if (partial) params.partial = "1";
    params.origin_series = topicKey || "all";
    Object.assign(params, snapshotParams(snapshot));
    return params;
  }

  function canonicalTopicOrder(keys) {
    const order = [...LINK_CATEGORY_TOPICS, LINK_KEYWORD_TOPIC];
    return order.filter((key) => keys.includes(key));
  }

  /**
   * 生成「主题交叉分析 → 论文探索」联动参数：
   * - scope=pair（交集，cell=A~B）/ group（该组全部）/ only（仅该组）/ multi（该组且至少另一组）；
   * - 组合筛选 groups + group_mode 与日期区间（可被表单/URL 共用校验）；
   * - 来源上下文 from=analytics、topic（返回时选中的主题）、month、scope、cell、range、matrix、
   *   expect、partial、snap、run。expect 缺失（null）时不生成链接。
   */
  function analyticsDiscoveryParams({
    month, scope, cell, returnCell, topic, range, matrix, expect, partial, snapshot,
  }) {
    const bounds = monthBounds(month);
    if (!bounds || expect == null) return null;
    const parts = String(cell || "").split("~").map((s) => s.trim()).filter(Boolean);
    if (parts.length !== 2) return null;
    const allowed = [...LINK_CATEGORY_TOPICS, LINK_KEYWORD_TOPIC];
    if (!parts.every((k) => allowed.includes(k))) return null;
    const uniq = canonicalTopicOrder([...new Set(parts)]);
    const ordered = uniq.length === 1 ? [uniq[0], uniq[0]] : uniq;
    const cellCanon = `${ordered[0]}~${ordered[1]}`;
    const a = ordered[0];
    let groups;
    let mode = "all";
    if (scope === "pair") groups = uniq;
    else if (scope === "group") { if (ordered[0] !== ordered[1]) return null; groups = [a]; }
    else if (scope === "only" || scope === "multi") {
      if (ordered[0] !== ordered[1]) return null;
      groups = [a];
      mode = scope;
    } else return null;
    const params = { groups: groups.join(",") };
    if (mode !== "all") params.group_mode = mode;
    params.date_from = bounds.from;
    params.date_to = bounds.to;
    params.from = "analytics";
    params.topic = topic || a;
    params.month = month;
    params.scope = scope;
    params.cell = cellCanon;
    if (returnCell && parseCell(returnCell) && parseCell(returnCell) !== cellCanon) {
      params.return_cell = parseCell(returnCell);
    }
    if (range) params.range = range;
    if (matrix === "jaccard") params.matrix = "jaccard";
    params.expect = String(expect);
    if (partial) params.partial = "1";
    Object.assign(params, snapshotParams(snapshot));
    return params;
  }

  /** 从论文探索的联动上下文生成「返回分析」的 overview 参数（主题 / 指标 / 月份）。 */
  function overviewReturnParams(ctx) {
    if (!ctx || ctx.from !== "overview" || !ctx.topic) return {};
    const params = { topic: ctx.topic };
    if (ctx.metric === "share") params.metric = "share";
    if (ctx.month) params.month = ctx.month;
    params.from = "discovery";
    return params;
  }

  /** 从论文探索的联动上下文生成「返回分析」的 analytics 参数（主题 / 比较范围 / 矩阵指标 / 单元格）。 */
  function analyticsReturnParams(ctx) {
    if (!ctx) return {};
    if (ctx.from === "keywords") {
      const KW = typeof PS !== "undefined" ? PS.keywordChange : null;
      return KW && typeof KW.keywordReturnParams === "function" ? KW.keywordReturnParams(ctx) : {};
    }
    if (ctx.from !== "analytics" || !ctx.topic) return {};
    const params = { topic: ctx.topic };
    if (ctx.range) params.range = ctx.range;
    if (ctx.matrix === "jaccard") params.matrix = "jaccard";
    if (ctx.cell) params.cell = ctx.returnCell || ctx.cell;
    params.from = "discovery";
    return params;
  }

  /* ---------- 联动来源核验（Phase 2B-1 修复 A/B：与当前 E6 / 主题交叉证据核对） ---------- */
  function membershipOf(f) {
    const source = f || {};
    const rawGroups = String(source.groups || "").split(",").map((s) => s.trim()).filter(Boolean);
    const groups = rawGroups.length ? canonicalTopicOrder([...new Set(rawGroups)]) : [];
    const mode = source.group_mode === "only" || source.group_mode === "multi" ? source.group_mode : "all";
    // Phase 2B-2：精确词元 / 短语筛选（关键词变化联动）纳入生效条件；
    // 规范化与路由 / 静态筛选共用 keyword_change.js 的 normalizeTerm / normalizePhrase。
    let term = "";
    let phrase = "";
    let kwField = "";
    const KW = typeof PS !== "undefined" ? PS.keywordChange : null;
    if (KW) {
      if (source.term) term = KW.normalizeTerm(String(source.term)) || "";
      if (!term && source.phrase) phrase = KW.normalizePhrase(String(source.phrase)) || "";
      if (term) kwField = source.kw_field === "title" ? "title" : "title_plus_abstract";
    }
    return {
      q: String(source.q || ""),
      title: source.title || "", author: source.author || "", paper_id: source.paper_id || "",
      category: String(source.category || ""),
      date_from: String(source.date_from || ""),
      date_to: String(source.date_to || ""),
      genai_keywords: !!source.genai_keywords,
      groups: groups.join(","),
      group_mode: groups.length ? mode : "all",
      term,
      phrase,
      kw_field: kwField,
    };
  }
  function membershipEquals(a, b) {
    return a.q === b.q && a.category === b.category && a.date_from === b.date_from
      && ["title", "author", "paper_id"].every(key => (a[key] || "") === (b[key] || ""))
      && a.date_to === b.date_to && a.genai_keywords === b.genai_keywords
      && a.groups === b.groups && a.group_mode === b.group_mode
      && String(a.term || "") === String(b.term || "")
      && String(a.phrase || "") === String(b.phrase || "")
      && String(a.kw_field || "") === String(b.kw_field || "");
  }
  /** 旧链接（无 origin_series 且未标 adjusted）的原图系列推断：仅在筛选等价于单一图表系列时成立。 */
  function inferLegacyOriginSeries(filters) {
    const m = membershipOf(filters);
    if (m.q || m.groups || m.title || m.author || m.paper_id) return null;
    if (m.genai_keywords && m.category) return null;
    if (m.genai_keywords) return LINK_KEYWORD_TOPIC;
    if (m.category) return LINK_CATEGORY_TOPICS.includes(m.category) ? m.category : null;
    return "all";
  }
  /**
   * 链接来源对应的「原图筛选定义」（用于与当前筛选比对，以及读取当前证据的期望值）。
   * 返回 null 表示原图条件不完整（无法确定系列/月份/单元格）。
   */
  function sourceTarget(ctx) {
    if (!ctx || !ctx.month) return null;
    const bounds = monthBounds(ctx.month);
    if (!bounds) return null;
    if (ctx.from === "keywords") {
      const KW = typeof PS !== "undefined" ? PS.keywordChange : null;
      return KW && typeof KW.keywordSourceTarget === "function" ? KW.keywordSourceTarget(ctx) : null;
    }
    if (ctx.from === "overview") {
      const series = ctx.originSeries;
      if (!series) return null;
      const membership = {
        q: "", category: "", date_from: bounds.from, date_to: bounds.to,
        genai_keywords: false, groups: "", group_mode: "all",
      };
      if (series === LINK_KEYWORD_TOPIC) membership.genai_keywords = true;
      else if (series !== "all") {
        if (!LINK_CATEGORY_TOPICS.includes(series)) return null;
        membership.category = series;
      }
      return { kind: "overview", month: ctx.month, series, cell: null, scope: null, membership };
    }
    if (ctx.from === "analytics") {
      if (!ctx.scope || !ctx.cell) return null;
      const parts = String(ctx.cell).split("~");
      if (parts.length !== 2) return null;
      const allowed = [...LINK_CATEGORY_TOPICS, LINK_KEYWORD_TOPIC];
      if (!parts.every((k) => allowed.includes(k))) return null;
      const uniq = canonicalTopicOrder([...new Set(parts)]);
      const ordered = uniq.length === 1 ? [uniq[0], uniq[0]] : uniq;
      const [a, b] = ordered;
      let groups; let mode = "all";
      if (ctx.scope === "pair") groups = uniq;
      else if (ctx.scope === "group") { if (a !== b) return null; groups = [a]; }
      else if (ctx.scope === "only" || ctx.scope === "multi") {
        if (a !== b) return null;
        groups = [a]; mode = ctx.scope;
      } else return null;
      const membership = {
        q: "", category: "", date_from: bounds.from, date_to: bounds.to,
        genai_keywords: false, groups: groups.join(","), group_mode: mode,
      };
      return {
        kind: "analytics", month: ctx.month, series: null, scope: ctx.scope,
        cell: `${a}~${b}`, pair: [a, b], groups, group_mode: mode, membership,
      };
    }
    return null;
  }
  function findPair(entry, a, b) {
    if (!entry || !Array.isArray(entry.pairs)) return null;
    const uniq = canonicalTopicOrder([...new Set([a, b])]);
    const first = uniq[0]; const second = uniq.length === 1 ? uniq[0] : uniq[1];
    return entry.pairs.find((p) => (p.a === first && p.b === second) || (p.a === second && p.b === first)) || null;
  }
  /**
   * 核验联动链接的来源与当前证据（纯函数，供 discovery 视图与 Node 回归共用）。
   * 返回事实集合，不拼 UI 文案：
   * { target, adjusted, conflictUnflagged, evidenceState, evidenceLabel, sourceKind,
   *   currentExpected, expectedError, currentPartial, currentSha, currentRun,
   *   snapshotStatus, urlExpect, oldExpectDiffers, oldPartialDiffers }
   * evidenceState：verified / mismatch / unverified / unavailable / missing。
   * snapshotStatus：bound（已绑定当前快照）/ different（来自另一快照）/ unbound（未绑定）。
   */
  function evaluateLinkSource({ ctx, filters, evidence, meta }) {
    const target = sourceTarget(ctx);
    const current = membershipOf(filters);
    const matches = !!(target && membershipEquals(current, target.membership));
    // 状态判断根据当前集合重新计算，不只信 URL 的 adjusted 标记：目标（原图条件）完整时
    // adjusted = 当前筛选是否偏离原图条件（改回原条件即未调整）；仅目标不完整（旧链接）时
    // 沿用链接标记 adjusted=1 的「原图条件不完整」语义。
    const adjusted = target ? !matches : !!ctx.adjusted;
    const conflictUnflagged = !!(target && !matches && !ctx.adjusted);
    const urlExpect = ctx.expect != null && Number.isFinite(Number(ctx.expect)) ? Number(ctx.expect) : null;
    if (ctx && ctx.from === "keywords") {
      // Phase 2B-2：关键词变化来源 → 与当前关键词分析证据（lookup 月度 DF）核对。
      const KW = typeof PS !== "undefined" ? PS.keywordChange : null;
      if (!KW || typeof KW.evaluateKeywordSource !== "function") {
        return {
          target, matches, adjusted, conflictUnflagged, evidenceState: "unavailable",
          evidenceLabel: "关键词变化分析数据不可用（前端未加载 keyword_change.js）", sourceKind: "keywords",
          currentExpected: null, expectedError: null, currentPartial: null, currentSha: null, currentRun: null,
          snapshotStatus: "unbound", urlExpect, oldExpectDiffers: false, oldPartialDiffers: false,
        };
      }
      return KW.evaluateKeywordSource({
        ctx, filters, evidence, meta, target, matches, adjusted, conflictUnflagged, urlExpect,
      });
    }
    const cap = (meta && meta.capabilities) || {};
    const metaDatasetSha = (meta && meta.dataset && meta.dataset.sha256) || null;
    const metaE6 = (meta && meta.provenance && meta.provenance.e6) || null;
    let evidenceState = "missing";
    let evidenceLabel = "缺少来源证据";
    let currentExpected = null;
    let expectedError = null;
    let currentPartial = null;
    let currentSha = null;
    let currentRun = null;
    let sourceKind = ctx.from;

    if (ctx.from === "overview") {
      sourceKind = "E6";
      const e6 = evidence && evidence.kind === "overview" ? evidence.e6 : null;
      const prov = (e6 && e6.provenance) || (evidence && evidence.metaProv) || metaE6 || null;
      currentRun = (e6 && e6.run_dir) || (prov && prov.run_dir) || null;
      currentSha = (prov && prov.dataset_sha256) || metaDatasetSha || null;
      if (!e6) {
        evidenceState = "unavailable";
        evidenceLabel = "E6 运行产物不可用";
      } else {
        let state = (prov && prov.state) || "unverified";
        let label = (prov && prov.label) || "";
        if (metaDatasetSha && prov && prov.dataset_sha256 && metaDatasetSha !== prov.dataset_sha256) {
          state = "unverified"; label = "E6 来源核验与当前数据集摘要不一致";
        }
        if (state === "verified" && target) {
          const support = topicSupport(target.series, e6.topic_distribution && e6.topic_distribution.topic_assignment_rule);
          if (!support.ok) { state = "unverified"; label = support.reason || "当前 E6 规则不支持该主题口径"; }
          if (target.series === LINK_KEYWORD_TOPIC && cap.genai_keywords_filter !== true) {
            state = "unverified"; label = "当前构建包不含 genai_keywords 派生标记，无法核对关键词组";
          }
        }
        if (state === "verified" && target) {
          const parsed = parseSeries(e6.monthly_trends || [], "month");
          if (!parsed.periods.includes(target.month)) {
            evidenceState = "unavailable";
            evidenceLabel = `当前 E6 月度表未包含 ${target.month}`;
          } else {
            const topicKey = target.series === "all" ? "all" : target.series;
            const value = seriesCell(parsed, target.month, topicKey);
            if (value == null) {
              evidenceState = "unavailable";
              evidenceLabel = `当前 E6 月度表暂无 ${target.month} · ${topicKey} 数据`;
            } else {
              evidenceState = "verified";
              evidenceLabel = "E6 来源已核验";
              currentExpected = value;
            }
            currentPartial = computePartialPeriods(
              parsed.periods, e6.topic_distribution && e6.topic_distribution.data_window, "month",
              (meta && meta.coverage) || null
            ).partial[target.month];
          }
        } else {
          evidenceState = state;
          evidenceLabel = label || ({ mismatch: "E6 为历史快照", unverified: "E6 来源未核验", unavailable: "E6 运行产物不可用" }[state] || "E6 来源不可用");
          if (state === "mismatch" || state === "unverified" || state === "unavailable") {
            // 仍可给出边界月状态（仅用于旧链接 partial 差异提示），但期望值不可核对
            const parsed = parseSeries(e6.monthly_trends || [], "month");
            if (target && parsed.periods.includes(target.month)) {
              currentPartial = computePartialPeriods(
                parsed.periods, e6.topic_distribution && e6.topic_distribution.data_window, "month",
                (meta && meta.coverage) || null
              ).partial[target.month];
            }
          }
        }
      }
      if (!currentSha && evidence && evidence.metaDatasetSha) currentSha = evidence.metaDatasetSha;
      if (!currentRun && metaE6 && metaE6.run_dir) currentRun = metaE6.run_dir;
    } else if (ctx.from === "analytics") {
      sourceKind = "topic_cross";
      const payload = evidence && evidence.kind === "analytics" ? evidence.payload : null;
      if (!payload) {
        evidenceState = "unavailable";
        evidenceLabel = "主题交叉分析数据不可用（旧版静态包或接口缺失）";
      } else {
        currentSha = (payload.dataset && payload.dataset.sha256) || null;
        currentRun = (payload.e6 && payload.e6.run_dir) || (payload.snapshot && payload.snapshot.e6_run_dir) || null;
        let state = (payload.e6 && payload.e6.state) || "unverified";
        let label = (payload.e6 && payload.e6.label) || "";
        const rule = payload.rule || {};
        const snap = payload.snapshot || {};
        if (metaDatasetSha && currentSha && metaDatasetSha !== currentSha) {
          state = "unverified"; label = "主题交叉数据与当前数据集摘要不一致";
        }
        if (metaE6 && (metaE6.state !== state || (metaE6.run_dir && currentRun && metaE6.run_dir !== currentRun))) {
          state = "unverified"; label = "主题交叉数据来源与当前 E6 不一致";
        }
        if (state === "verified" && !(rule.source === "e6" && rule.run_dir && rule.run_dir === currentRun && snap.e6_run_dir === currentRun)) {
          state = "unverified"; label = "主题口径与当前 E6 运行不一致";
        }
        if (state === "verified" && cap.topic_cross !== true) {
          state = "unverified"; label = "当前构建包不支持主题交叉口径";
        }
        if (state === "verified" && target) {
          const months = Array.isArray(payload.months) ? payload.months : [];
          const entry = months.find((m) => m && m.month === target.month) || null;
          if (!entry) {
            evidenceState = "unavailable";
            evidenceLabel = `当前主题交叉数据无 ${target.month}`;
          } else {
            if (target.scope === "pair") {
              const pair = findPair(entry, target.pair[0], target.pair[1]);
              currentExpected = pair ? pair.both : null;
            } else if (target.scope === "only") currentExpected = entry.only ? entry.only[target.pair[0]] : null;
            else if (target.scope === "multi") currentExpected = entry.multi ? entry.multi[target.pair[0]] : null;
            else currentExpected = entry.groups ? entry.groups[target.pair[0]] : null;
            if (currentExpected == null || !Number.isFinite(Number(currentExpected))) {
              currentExpected = null;
              evidenceState = "unavailable";
              evidenceLabel = `当前主题交叉数据无法给出 ${target.month} 的期望篇数`;
            } else {
              evidenceState = "verified";
              evidenceLabel = "主题交叉分析来源已核验（E6 同口径）";
            }
            const periods = months.map((m) => m.month).sort();
            currentPartial = computePartialPeriods(periods, payload.data_window, "month", (meta && meta.coverage) || null).partial[target.month];
          }
        } else {
          evidenceState = state;
          evidenceLabel = label || ({ mismatch: "E6 为历史快照", unverified: "来源未核验", unavailable: "来源不可用" }[state] || "来源不可用");
        }
      }
    }

    let snapshotStatus = "unbound";
    if (ctx.snap || ctx.run) {
      const shaOk = !ctx.snap || (currentSha && String(currentSha).slice(0, 12) === ctx.snap);
      const runOk = !ctx.run || (currentRun && currentRun === ctx.run);
      snapshotStatus = shaOk && runOk ? "bound" : "different";
    }
    const oldExpectDiffers = urlExpect != null && currentExpected != null && urlExpect !== currentExpected;
    const oldPartialDiffers = ctx.partial != null && currentPartial != null && !!ctx.partial !== !!currentPartial;
    return {
      target, matches, adjusted, conflictUnflagged,
      evidenceState, evidenceLabel, sourceKind,
      currentExpected, expectedError,
      currentPartial, currentSha, currentRun,
      snapshotStatus, urlExpect, oldExpectDiffers, oldPartialDiffers,
    };
  }

  const RUN_REASON_TEXT = {
    run_summary_missing: "未找到与当前 clean 文件同目录的增量运行摘要（run_summary.json）。",
    run_summary_unreadable: "增量运行摘要 run_summary.json 无法解析。",
    not_incremental_run: "同目录的 run_summary.json 不是增量合并（incremental）运行记录。",
    incomplete_fields: "增量运行摘要缺少必要的计数字段（缺失项不按 0 处理）。",
    invalid_counts: "增量运行摘要含非法计数（负数、布尔值或非整数），已拒绝关联。",
    run_not_completed: "增量合并运行状态不是 completed。",
    run_status_missing: "增量运行摘要缺少运行状态（status），无法确认运行完成。",
    record_count_mismatch: "增量合并输出的条数与当前已加载数据集不一致。",
    identity_check_failed: "增量计数恒等式未通过（原始=有效+无效+读取错误；有效−重复=新增+更新+合并重复；基线+新增=最终）。",
    output_digest_mismatch: "增量报告记录的输出摘要与当前 clean 不一致，已拒绝关联。",
  };
  /** 连线 / 徽章用的短原因（完整说明仍由 reasonText 给出，放在提示条与展开区）。 */
  const RUN_REASON_SHORT = {
    run_summary_missing: "缺少运行摘要",
    run_summary_unreadable: "运行摘要无法解析",
    not_incremental_run: "不是增量运行记录",
    incomplete_fields: "计数缺字段",
    invalid_counts: "含非法计数",
    run_not_completed: "运行未完成",
    run_status_missing: "缺少运行状态",
    record_count_mismatch: "最终条数不一致",
    identity_check_failed: "计数恒等式未通过",
    output_digest_mismatch: "输出摘要失配",
  };
  function reasonText(code) {
    return RUN_REASON_TEXT[code] || "未建立可验证的关联。";
  }
  function reasonShort(code) {
    return RUN_REASON_SHORT[code] || "未建立关联";
  }

  PS.esc = esc;
  PS.fmtNum = fmtNum;
  PS.fmtPct = fmtPct;
  PS.fmtShare = fmtShare;
  PS.shortDate = shortDate;
  PS.firstAuthors = firstAuthors;
  PS.runDate = runDate;
  PS.checkMark = checkMark;
  PS.reasonText = reasonText;
  PS.reasonShort = reasonShort;
  PS.roleLabel = roleLabel;
  PS.parseCount = parseCount;
  PS.incrementalState = incrementalState;
  PS.LINK_STATUS_LABEL = LINK_STATUS_LABEL;
  PS.FILE_VERIFY_LABEL = FILE_VERIFY_LABEL;
  PS.ARITH_LABEL = ARITH_LABEL;
  PS.caliber = {
    parseSeries,
    cell: seriesCell, monthlyHeat,
    parseIso,
    periodRange,
    computePartialPeriods,
    isMultiYear,
    periodAxisLabel,
    periodFullLabel,
  };
  PS.linkage = {
    monthBounds,
    topicSupport,
    discoveryParams,
    analyticsDiscoveryParams,
    overviewReturnParams,
    analyticsReturnParams,
    snapshotParams,
    membershipOf,
    membershipEquals,
    inferLegacyOriginSeries,
    sourceTarget,
    findPair,
    parseCell,
    evaluateLinkSource,
    categoryTopics: LINK_CATEGORY_TOPICS,
    keywordTopic: LINK_KEYWORD_TOPIC,
    keywordDiscoveryParams: (opts) => {
      const KW = typeof PS !== "undefined" ? PS.keywordChange : null;
      return KW && typeof KW.keywordDiscoveryParams === "function" ? KW.keywordDiscoveryParams(opts) : null;
    },
  };
})();
