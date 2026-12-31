/* PaperScope · hash 路由与路由参数白名单（Phase 2A）。
 * 10 条路由：#/overview #/discovery #/semantic #/analytics #/hypothesis #/reports #/library #/governance #/pipeline #/experiments
 * 5 个旧别名（#overview #browse #analysis #library #experiments）用 history.replaceState 归一化；
 * 浏览器前进/后退/刷新/直接改 hash 均通过 hashchange 触发，每次跳转只渲染一次。
 * viewToken 防止快速切换时旧请求覆盖新视图。
 *
 * 路由参数：统一由本文件解析、校验与序列化（白名单），视图只读 currentRoute().params：
 * - discovery 筛选：q、category、date_from、date_to、sort、page、page_size、genai_keywords；
 * - discovery 来源上下文（研究总览联动）：from=overview、topic、metric、month、expect、partial、
 *   adjusted（仅用于「返回分析」恢复主题/指标/位置与展示差异；不参与 API 筛选）；
 * - overview：topic、metric、month、from=discovery；
 * - hypothesis：实验条件整体校验，不允许只恢复一部分条件。
 * - 只接受白名单参数；演示身份、密钥、本地路径等不会写入链接。
 */
(function () {
  "use strict";
  const PS = window.PS;
  const { esc } = PS;

  const ROUTES = [
    { name: "overview", en: "Overview", zh: "研究总览", group: "workspace", icon: "home" },
    { name: "discovery", en: "Discovery", zh: "论文探索", group: "workspace", icon: "search" },
    { name: "semantic", en: "AI Assistant", zh: "AI 研读", group: "workspace", icon: "semantic" },
    { name: "analytics", en: "Analytics", zh: "科研分析", group: "workspace", icon: "graph" },
    { name: "hypothesis", en: "Hypothesis Lab", zh: "假设实验室", group: "workspace", icon: "layers" },
    { name: "reports", en: "Reports", zh: "科研周报", group: "workspace", icon: "doc" },
    { name: "library", en: "My Library", zh: "我的文献", group: "workspace", icon: "book" },
    { name: "governance", en: "Governance", zh: "数据治理", group: "methods", icon: "db" },
    { name: "pipeline", en: "Pipeline", zh: "运行台账", group: "methods", icon: "pipe" },
    { name: "experiments", en: "Experiments", zh: "实验中心", group: "methods", icon: "lab" },
  ];
  const GROUPS = {
    workspace: { label: "研究工作台", caption: "工作台 · WORKSPACE" },
    methods: { label: "数据与方法", caption: "数据与方法 · DATA & METHODS" },
  };
  const ALIASES = {
    "#overview": "#/overview",
    "#browse": "#/discovery",
    "#analysis": "#/analytics",
    "#library": "#/library",
    "#experiments": "#/experiments",
  };

  const DEFAULT_TOPICS = ["cs.LG", "cs.CL", "cs.AI", "cs.CV", "genai_keywords"];
  const PARAM_ORDER = {
    discovery: [
      "q", "include_abstract", "title", "author", "paper_id", "detail", "category", "date_from", "date_to", "groups", "group_mode", "sort", "page", "page_size",
      "genai_keywords", "from", "topic", "metric", "month", "expect", "partial", "adjusted",
      "origin_series", "origin_term", "origin_phrase", "scope", "cell", "return_cell", "matrix", "range", "snap", "run",
      "kw_scope", "kw_field", "term", "phrase", "threshold", "radar", "trail",
    ],
    overview: ["topic", "metric", "month", "from", "radar"],
    hypothesis: ["v","snap","month","mode","scope","first","second","tab","subset","rule","page","direction"],
    experiments: ["exp", "run"],
    pipeline: ["stage", "status", "run"],
    semantic: ["q", "paper_id", "cluster", "page", "browse"],
    reports: ["week","until","groups","snap"],
    analytics: ["topic", "range", "matrix", "cell", "from", "view", "kw_scope", "kw_field", "threshold", "term", "phrase",
      "neighbor", "month", "snap", "run", "pair_sort"],
  };
  const LINKAGE_KEYS = [
    "from", "topic", "metric", "month", "expect", "partial", "adjusted",
    "origin_series", "origin_term", "origin_phrase", "scope", "cell", "return_cell", "matrix", "range", "snap", "run",
    "kw_scope", "threshold",
  ];
  const LINKAGE_FILTER_KEYS = [
    "q", "category", "date_from", "date_to", "genai_keywords", "groups", "group_mode",
    "kw_field", "term", "phrase", "title", "author", "paper_id",
  ];
  const KW_VIEWS = ["cross", "keywords", "stats", "time"];
  const KW_THRESHOLDS = ["10", "20", "50"];

  function topicKeys() {
    return Array.isArray(PS.TOPIC_ORDER) && PS.TOPIC_ORDER.length ? PS.TOPIC_ORDER : DEFAULT_TOPICS;
  }
  function canonicalOrder(keys) {
    const order = topicKeys();
    return order.filter((key) => keys.includes(key));
  }
  function parseGroupList(raw) {
    const parts = String(raw == null ? "" : raw).split(",").map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return null;
    const allowed = topicKeys();
    if (parts.some((key) => !allowed.includes(key))) return null;
    return canonicalOrder([...new Set(parts)]);
  }
  function parseCell(raw) {
    const parts = String(raw == null ? "" : raw).split("~").map((s) => s.trim());
    if (parts.length !== 2) return null;
    const allowed = topicKeys();
    if (!parts.every((key) => allowed.includes(key))) return null;
    const ordered = canonicalOrder([...new Set(parts)]);
    if (ordered.length === 1) return `${ordered[0]}~${ordered[0]}`;
    return `${ordered[0]}~${ordered[1]}`;
  }
  function parseRange(raw) {
    const value = String(raw == null ? "" : raw).trim();
    const single = /^(\d{4}-(?:0[1-9]|1[0-2]))$/.exec(value);
    if (single) return { value: single[1], prev: null, curr: single[1] };
    const pair = /^(\d{4}-(?:0[1-9]|1[0-2]))\.\.(\d{4}-(?:0[1-9]|1[0-2]))$/.exec(value);
    if (!pair) return null;
    if (pair[1] > pair[2]) return null;
    return { value: `${pair[1]}..${pair[2]}`, prev: pair[1], curr: pair[2] };
  }

  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split("-").map(Number);
    if (y < 1900 || y > 2200 || m < 1 || m > 12) return false;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return d >= 1 && d <= last;
  }
  function validMonth(value) {
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && Number(value.slice(0, 4)) >= 1900 && Number(value.slice(0, 4)) <= 2200;
  }
  function validCategory(value) {
    return value.length <= 40 && /^[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)*$/.test(value);
  }

  /** 校验并归一化单条参数；返回 { ok, value } 或 { ok:false, code, raw }。 */
  function validateParam(routeName, key, rawValue) {
    const value = String(rawValue == null ? "" : rawValue).trim();
    if (!value) return { ok: false, skip: true };
    if (key === "radar") {
      return ["rising", "falling", "new", "example"].includes(value)
        ? {ok:true, value} : {ok:false, code:"invalid_radar"};
    }
    if (routeName === "semantic" && key === "browse") {
      return value === "clusters" ? {ok:true, value} : {ok:false, code:"invalid_cluster"};
    }
    if (routeName === "reports" && key === "week") {
      return validDate(value) && new Date(value+"T00:00:00Z").getUTCDay()===1
        ? {ok:true,value} : {ok:false,code:"invalid_week"};
    }
    if (routeName === "semantic" && key === "cluster") {
      return /^[1-9]\d{0,2}$/.test(value) ? {ok:true,value} : {ok:false,code:"invalid_cluster"};
    }
    if (routeName === "pipeline") {
      const valid = key === "stage" ? /^(collect|clean|batch|incremental|experiment|unknown)$/.test(value)
        : key === "status" ? /^(completed|failed|empty|partial|probe_only|running|incomplete|unavailable|attention)$/.test(value)
        : /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);
      return valid ? {ok:true,value} : {ok:false,code:"invalid_run",raw:value.slice(0,40)};
    }
    if (routeName === "experiments") {
      const valid = key === "exp" ? /^E[1-6]$/.test(value) : /^\d{8}_\d{6}_e[1-6]$/.test(value);
      return valid ? {ok: true, value} : {ok: false, code: "invalid_experiment", raw: value.slice(0, 40)};
    }
    if (key === "paper_id" || key === "detail") {
      return /^[A-Za-z0-9][A-Za-z0-9.-]{0,99}$/.test(value) || /^[A-Za-z][A-Za-z0-9.-]{0,90}\/\d{7}$/.test(value)
        ? {ok:true, value} : {ok:false, code:"invalid_paper_id", raw:value.slice(0,40)};
    }
    if (key === "q" || key === "author" || key === "title") {
      return value.length <= 200
        ? { ok: true, value }
        : { ok: false, code: "invalid_q", raw: value.slice(0, 80), length: value.length };
    }
    if (key === "category") {
      return validCategory(value) ? { ok: true, value } : { ok: false, code: "invalid_category", raw: value.slice(0, 40) };
    }
    if (key === "date_from" || key === "date_to") {
      return validDate(value) ? { ok: true, value } : { ok: false, code: "invalid_date", raw: value.slice(0, 40) };
    }
    if (key === "sort") {
      if (value === "file" || value === "published_desc" || value === "published_asc" || value === "relevance") {
        return { ok: true, value: value === "published_desc" ? null : value };
      }
      return { ok: false, code: "invalid_sort", raw: value.slice(0, 40) };
    }
    if (key === "page") {
      if (!/^[1-9]\d{0,8}$/.test(value)) return { ok: false, code: "invalid_page", raw: value.slice(0, 40) };
      return { ok: true, value: value === "1" ? null : value };
    }
    if (key === "page_size") {
      if (!["10", "20", "50"].includes(value)) return { ok: false, code: "invalid_page_size", raw: value.slice(0, 40) };
      return { ok: true, value: value === "20" ? null : value };
    }
    if (key === "genai_keywords" || key === "include_abstract") {
      if (value === "1") return { ok: true, value: "1" };
      if (value === "0") return { ok: false, skip: true };
      return { ok: false, code: "invalid_genai", raw: value.slice(0, 40) };
    }
    if (key === "groups") {
      const list = parseGroupList(value);
      return list ? { ok: true, value: list.join(",") } : { ok: false, code: "invalid_groups", raw: value.slice(0, 60) };
    }
    if (key === "group_mode") {
      if (value === "only" || value === "multi") return { ok: true, value };
      if (value === "all") return { ok: false, skip: true };
      return { ok: false, code: "invalid_group_mode", raw: value.slice(0, 40) };
    }
    if (key === "from") {
      const allowed = routeName === "discovery" ? ["overview", "analytics", "keywords"] : ["discovery"];
      return allowed.includes(value) ? { ok: true, value } : { ok: false, code: "invalid_from", raw: value.slice(0, 40) };
    }
    if (key === "view") {
      if (!KW_VIEWS.includes(value)) return { ok: false, code: "invalid_view", raw: value.slice(0, 20) };
      return value === "cross" ? { ok: false, skip: true } : { ok: true, value };
    }
    if (key === "kw_scope") {
      const allowed = ["all", ...topicKeys()];
      return allowed.includes(value) ? { ok: true, value } : { ok: false, code: "invalid_kw_scope", raw: value.slice(0, 40) };
    }
    if (key === "kw_field") {
      return value === "title" || value === "title_plus_abstract"
        ? { ok: true, value }
        : { ok: false, code: "invalid_kw_field", raw: value.slice(0, 40) };
    }
    if (key === "term") {
      const normalized = PS.keywordChange && PS.keywordChange.normalizeTerm
        ? PS.keywordChange.normalizeTerm(value) : null;
      return normalized ? { ok: true, value: normalized } : { ok: false, code: "invalid_term", raw: value.slice(0, 60) };
    }
    if (key === "phrase") {
      const normalized = PS.keywordChange && PS.keywordChange.normalizePhrase
        ? PS.keywordChange.normalizePhrase(value) : null;
      return normalized ? { ok: true, value: normalized } : { ok: false, code: "invalid_phrase", raw: value.slice(0, 60) };
    }
    if (key === "origin_term") {
      const normalized = PS.keywordChange && PS.keywordChange.normalizeTerm
        ? PS.keywordChange.normalizeTerm(value) : null;
      return normalized ? { ok: true, value: normalized } : { ok: false, code: "invalid_origin_term", raw: value.slice(0, 60) };
    }
    if (key === "origin_phrase") {
      const normalized = PS.keywordChange && PS.keywordChange.normalizePhrase
        ? PS.keywordChange.normalizePhrase(value) : null;
      return normalized ? { ok: true, value: normalized } : { ok: false, code: "invalid_origin_phrase", raw: value.slice(0, 60) };
    }
    if (key === "threshold") {
      if (!KW_THRESHOLDS.includes(value)) return { ok: false, code: "invalid_threshold", raw: value.slice(0, 20) };
      return value === "10" ? { ok: false, skip: true } : { ok: true, value };
    }
    if (key === "origin_series") {
      return value === "all" || topicKeys().includes(value)
        ? { ok: true, value }
        : { ok: false, code: "invalid_origin_series", raw: value.slice(0, 40) };
    }
    if (key === "scope") {
      return ["pair", "only", "multi", "group"].includes(value)
        ? { ok: true, value }
        : { ok: false, code: "invalid_scope", raw: value.slice(0, 40) };
    }
    if (key === "cell" || key === "return_cell") {
      const cell = parseCell(value);
      return cell ? { ok: true, value: cell } : { ok: false, code: "invalid_cell", raw: value.slice(0, 60) };
    }
    if (key === "matrix") {
      if (value === "jaccard") return { ok: true, value };
      if (value === "count") return { ok: false, skip: true };
      return { ok: false, code: "invalid_matrix", raw: value.slice(0, 20) };
    }
    if (key === "range") {
      const range = parseRange(value);
      return range ? { ok: true, value: range.value } : { ok: false, code: "invalid_range", raw: value.slice(0, 40) };
    }
    if (key === "neighbor") {
      const term = PS.keywordChange?.normalizeTerm(value);
      return term ? { ok: true, value: term } : { ok: false, code: "invalid_term" };
    }
    if (key === "pair_sort") {
      return ["common", "jaccard"].includes(value) ? { ok: true, value } : { ok: false, code: "invalid_sort" };
    }
    if (key === "snap") {
      return /^[0-9a-f]{8,16}$/.test(value)
        ? { ok: true, value }
        : { ok: false, code: "invalid_snap", raw: value.slice(0, 20) };
    }
    if (key === "run") {
      return /^[A-Za-z0-9_.-]{1,80}$/.test(value)
        ? { ok: true, value }
        : { ok: false, code: "invalid_run", raw: value.slice(0, 40) };
    }
    if (key === "topic") {
      return topicKeys().includes(value) ? { ok: true, value } : { ok: false, code: "invalid_topic", raw: value.slice(0, 40) };
    }
    if (key === "metric") {
      if (value !== "count" && value !== "share") return { ok: false, code: "invalid_metric", raw: value.slice(0, 40) };
      return { ok: true, value: value === "count" ? null : value };
    }
    if (key === "month") {
      return validMonth(value) ? { ok: true, value } : { ok: false, code: "invalid_month", raw: value.slice(0, 40) };
    }
    if (key === "expect") {
      return /^\d{1,9}$/.test(value) ? { ok: true, value } : { ok: false, code: "invalid_expect", raw: value.slice(0, 40) };
    }
    if (key === "partial" || key === "adjusted") {
      if (value === "1") return { ok: true, value: "1" };
      if (value === "0") return { ok: false, skip: true };
      return { ok: false, code: "invalid_flag", raw: value.slice(0, 20) };
    }
    return { ok: false, code: "unknown_param", raw: value.slice(0, 60) };
  }

  function parseParams(routeName, rawQuery) {
    const order = PARAM_ORDER[routeName] || [];
    const params = {};
    const issues = [];
    let pairs = [];
    try {
      pairs = [...new URLSearchParams(rawQuery).entries()];
    } catch (_) {
      pairs = [];
    }
    if (routeName === "reports" && rawQuery) {
      const p=Object.fromEntries(pairs);
      const monday = s=>validDate(s) && new Date(s+"T00:00:00Z").getUTCDay()===1;
      if (pairs.length===1 && monday(p.week)) return {params:p,issues};
      const groups = parseGroupList(p.groups);
      if (pairs.length===order.length && order.every(k=>Object.hasOwn(p,k)) &&
          monday(p.week) && monday(p.until) && p.week<=p.until && /^[a-f0-9]{64}$/.test(p.snap) &&
          groups && groups.length===p.groups.split(",").length)
        return {params:{...p,groups:groups.join(",")},issues};
      return {params:{week:"invalid"},issues:[{code:"invalid_week"}]};
    }
    if (routeName === "discovery" && pairs.some(([key])=>key==="trail")) {
      const p = Object.fromEntries(pairs);
      if (pairs.length !== 2 || !PS.reading.valid(p))
        return {params:{trail:"invalid"}, issues:[{code:"invalid_trail"}]};
      return {params:p, issues};
    }
    if (routeName === "hypothesis" && rawQuery) {
      // 拒绝缺项、重复项与未知参数。保留固定错误标记，刷新也不能把坏链接当作默认实验。
      const p = Object.fromEntries(pairs);
      const keys = Object.hasOwn(p,"direction") ? order : order.filter(k=>k!=="direction");
      if (pairs.length !== keys.length || !keys.every(k=>Object.hasOwn(p,k)) ||
          (Object.hasOwn(p,"direction") && !["higher","lower"].includes(p.direction)) ||
          p.v !== "1" || !/^[a-f0-9]{64}$/.test(p.snap) || !validMonth(p.month) ||
          !["token","field"].includes(p.mode) || !["all","cs.AI","cs.LG","cs.CV","cs.CL"].includes(p.scope) ||
          ![p.first,p.second].every(t=>PS.keywordChange?.normalizeTerm(t)===t) || p.first===p.second ||
          !["both","base","all","hits","den","counter"].includes(p.tab) ||
          !["changes","added","removed","common"].includes(p.subset) ||
          (!["both","base"].includes(p.tab) && p.subset!=="changes") ||
          !["0","1"].includes(p.rule) || !/^[1-9]\d{0,5}$/.test(p.page)) {
        return {params:{v:"invalid"},issues:[{code:"invalid_lab"}]};
      }
      return {params:p,issues};
    }
    for (const [key, rawValue] of pairs) {
      if (!order.includes(key)) {
        issues.push({ param: key.slice(0, 40), code: "unknown_param", raw: String(rawValue).slice(0, 60) });
        continue;
      }
      const result = validateParam(routeName, key, rawValue);
      if (result.ok) {
        if (result.value != null) params[key] = result.value;
      } else if (!result.skip) {
        issues.push({ param: key, code: result.code, raw: result.raw });
      }
    }
    if (routeName === "discovery") {
      if (params.date_from && params.date_to && params.date_from > params.date_to) {
        issues.push({ param: "date_range", code: "reversed_range", from: params.date_from, to: params.date_to });
      }
      if (params.group_mode === "only" || params.group_mode === "multi") {
        const list = params.groups ? params.groups.split(",") : [];
        if (list.length !== 1) {
          issues.push({ param: "group_mode", code: "invalid_group_mode", raw: params.group_mode });
          delete params.group_mode;
        }
      }
      if (params.scope && params.cell) {
        const [a, b] = params.cell.split("~");
        if (params.scope !== "pair" && a !== b) {
          issues.push({ param: "cell", code: "invalid_cell", raw: `${a}~${b}` });
          delete params.cell;
        }
      }
      // Phase 2B-2：term / phrase 互斥；Phase 2B-2.1：来源精确条件 origin_term / origin_phrase
      // 与当前活动筛选独立保存（清除精确筛选后来源仍完整，adjusted 链接可刷新/分享直达）。
      if (params.term && params.phrase) {
        issues.push({ param: "phrase", code: "term_phrase_conflict", raw: params.phrase.slice(0, 40) });
        delete params.phrase;
      }
      if (params.origin_term && params.origin_phrase) {
        issues.push({ param: "origin_phrase", code: "origin_term_phrase_conflict", raw: params.origin_phrase.slice(0, 40) });
        delete params.origin_phrase;
      }
      const kwSourceCandidate = params.from === "keywords"
        && !!(params.month && params.kw_scope && params.kw_field
          && (params.term || params.phrase || params.origin_term || params.origin_phrase));
      // kw_field 仅在以下情况有效：活动词元筛选（term），或关键词变化来源上下文（来源字段）
      if (params.kw_field && !params.term && !params.phrase && !kwSourceCandidate) {
        issues.push({ param: "kw_field", code: "invalid_kw_field", raw: params.kw_field });
        delete params.kw_field;
      }
      if (params.term && !params.kw_field) params.kw_field = "title_plus_abstract";
      const hasLinkage = LINKAGE_KEYS.some((key) => Object.prototype.hasOwnProperty.call(params, key))
        || params.from === "keywords" || !!params.origin_term || !!params.origin_phrase;
      if (hasLinkage) {
        // 来自关键词变化分析的链接：month + kw_scope + kw_field + (term | phrase | origin_term | origin_phrase)；
        // 来源不完整时整组来源参数丢弃，按普通探索处理（筛选条件 term/phrase/kw_field 等保留）。
        // 来自主题交叉分析的链接还必须有 scope + cell + month；研究总览联动需 from + topic。
        const commonOk = params.from === "keywords"
          ? !!(params.month && params.kw_scope && params.kw_field
            && (params.term || params.phrase || params.origin_term || params.origin_phrase))
          : !!(params.from && params.topic);
        const analyticsOk = params.from !== "analytics" || !!(params.scope && params.cell && params.month);
        if (!commonOk || !analyticsOk) {
          for (const key of LINKAGE_KEYS) delete params[key];
          issues.push({ param: "from", code: "incomplete_linkage", raw: "" });
        }
      }
    }
    if (routeName === "analytics") {
      const pairKeys = ["neighbor", "month", "snap", "run", "pair_sort"];
      if (pairKeys.some(k => params[k]) && (params.view !== "keywords" || !params.term ||
          !params.neighbor || params.term === params.neighbor || !params.kw_scope || !params.kw_field ||
          !params.range || !params.month || !params.snap || issues.length)) {
        issues.push({param: "neighbor", code: "incomplete_pair"});
        for (const key of pairKeys) delete params[key];
      }
      // 关键词变化视图：kw_field 是榜单/查词的字段参数（无需配合 term，也可独立存在）；
      // term 与 phrase 互斥；指定 term 但未给 kw_field 时默认 title_plus_abstract。
      if (params.term && params.phrase) {
        issues.push({ param: "phrase", code: "term_phrase_conflict", raw: params.phrase.slice(0, 40) });
        delete params.phrase;
      }
      if (params.term && !params.kw_field) params.kw_field = "title_plus_abstract";
    }
    return { params, issues };
  }

  /**
   * 表单与 URL 共用的 discovery 筛选校验/归一化（Phase 2B-1 修复 C）。
   * 输入表单原始字段 { q, category, date_from, date_to, sort, page_size, genai_keywords,
   * groups?, group_mode? }；返回 { ok, fields, issues }：
   * - fields 为规范化后的生效条件（q 去首尾空白、category 去空白、日期合法串、sort 默认
   *   published_desc、page_size 默认 20、genai_keywords 布尔、groups 规范化、group_mode）；
   * - issues 与 URL 解析同源（同一 validateParam / 同一 reversed_range 判定），任一 issue
   *   则 ok=false（表单不应用、不发请求、不改地址）。
   */
  function validateDiscoveryFilters(input) {
    const raw = input || {};
    const issues = [];
    const fields = {
      q: "", category: "", date_from: "", date_to: "", genai_keywords: false,
      sort: "published_desc", page_size: 20, groups: "", group_mode: "all",
      term: "", phrase: "", kw_field: "",
    };
    const check = (key, value) => {
      const result = validateParam("discovery", key, value == null ? "" : String(value));
      if (result.ok) return { ok: true, value: result.value };
      if (result.skip) return { ok: true, value: null };
      issues.push({ param: key, code: result.code, raw: result.raw, ...(result.length != null ? { length: result.length } : {}) });
      return { ok: false, value: null };
    };
    const q = check("q", raw.q);
    for (const key of ["title", "author", "paper_id"]) fields[key] = check(key, raw[key]).value || "";
    if (q.ok) fields.q = q.value || "";
    const category = check("category", raw.category);
    if (category.ok) fields.category = category.value || "";
    const from = check("date_from", raw.date_from);
    if (from.ok) fields.date_from = from.value || "";
    const to = check("date_to", raw.date_to);
    if (to.ok) fields.date_to = to.value || "";
    if (raw.sort === "") {
      fields.sort = ""; // 表单下拉的「文件顺序」（value=""）
    } else {
      const sort = check("sort", raw.sort);
      if (sort.ok) fields.sort = sort.value || "published_desc";
    }
    const size = check("page_size", raw.page_size == null ? "" : String(raw.page_size));
    if (size.ok) fields.page_size = size.value ? Number(size.value) : 20;
    const genaiRaw = raw.genai_keywords === true || raw.genai_keywords === "1" || raw.genai_keywords === "true";
    if (genaiRaw) fields.genai_keywords = true;
    const groups = check("groups", raw.groups);
    if (groups.ok) fields.groups = groups.value || "";
    const mode = check("group_mode", raw.group_mode);
    if (mode.ok) fields.group_mode = mode.value || "all";
    if (fields.date_from && fields.date_to && fields.date_from > fields.date_to) {
      issues.push({ param: "date_range", code: "reversed_range", from: fields.date_from, to: fields.date_to });
    }
    if ((fields.group_mode === "only" || fields.group_mode === "multi")) {
      const list = fields.groups ? fields.groups.split(",") : [];
      if (list.length !== 1) {
        issues.push({ param: "group_mode", code: "invalid_group_mode", raw: fields.group_mode });
      }
    }
    // Phase 2B-2：精确词元 / 短语筛选（与 URL 同一校验与规范化）
    const term = check("term", raw.term);
    if (term.ok && term.value) fields.term = term.value;
    const phrase = check("phrase", raw.phrase);
    if (phrase.ok && phrase.value) fields.phrase = phrase.value;
    const kwField = check("kw_field", raw.kw_field);
    if (kwField.ok && kwField.value) fields.kw_field = kwField.value;
    if (fields.term && fields.phrase) {
      issues.push({ param: "phrase", code: "term_phrase_conflict", raw: fields.phrase.slice(0, 40) });
      fields.phrase = "";
    }
    if (fields.kw_field && !fields.term && !fields.phrase) {
      issues.push({ param: "kw_field", code: "invalid_kw_field", raw: fields.kw_field });
      fields.kw_field = "";
    }
    if (fields.term && !fields.kw_field) fields.kw_field = "title_plus_abstract";
    return { ok: issues.length === 0, fields, issues };
  }

  /** 参数 issue 的统一提示文字（URL 直接打开与表单校验共用同一来源）。 */
  function issueText(issue, mode) {
    const raw = issue && issue.raw ? `「${issue.raw}」` : "";
    const form = mode === "form";
    switch (issue && issue.code) {
      case "invalid_date":
        return form
          ? `参数 ${issue.param}${raw} 不是合法日期（需 YYYY-MM-DD）：请修正后再搜索。`
          : `参数 ${issue.param}${raw} 不是合法日期（需 YYYY-MM-DD），已忽略该条件；结果未按此日期限制。`;
      case "reversed_range":
        return form
          ? `发布日期区间反向（开始 ${issue.from} 晚于结束 ${issue.to}）：请修正日期后再搜索。`
          : `发布日期区间反向（开始 ${issue.from} 晚于结束 ${issue.to}）：按原区间筛选将得到 0 条结果，不会自动扩大范围。`;
      case "invalid_page":
        return `参数 page${raw} 不是合法正整数，已按第 1 页处理。`;
      case "invalid_page_size":
        return form
          ? `每页条数${raw} 不在允许值（10 / 20 / 50）内：请重新选择。`
          : `参数 page_size${raw} 不在允许值（10 / 20 / 50）内，已按每页 20 条处理。`;
      case "invalid_paper_id":
        return "请输入语料中的完整 arXiv 编号，例如 2610.12345。";
      case "invalid_sort":
        return form
          ? `排序方式${raw} 不受支持：请重新选择。`
          : `参数 sort${raw} 不受支持，已按「发布时间 ↓」处理。`;
      case "invalid_category":
        return form
          ? `分类${raw} 不是合法分类标识：请重新选择。`
          : `参数 category${raw} 不是合法分类标识，已忽略。`;
      case "invalid_genai":
        return `参数 genai_keywords${raw} 无效（仅支持 1），已忽略。`;
      case "invalid_q": {
        const len = issue.length != null ? issue.length : (issue.raw || "").length;
        return form
          ? `关键词过长（最多 200 字符，当前 ${len} 字符）：请缩短后再搜索。`
          : "关键词参数过长（最多 200 字符），已忽略。";
      }
      case "invalid_groups":
        return form
          ? `主题组合${raw} 含未知或非法主题键：请修正后再搜索。`
          : `参数 groups${raw} 含未知或非法主题键，已忽略。`;
      case "invalid_group_mode":
        return form
          ? "主题组合模式无效（仅支持 all / only / multi，且 only / multi 需恰好一个主题组）：请修正后再搜索。"
          : "参数 group_mode 无效（仅支持 all / only / multi，且 only / multi 需恰好一个主题组），已忽略。";
      case "invalid_flag":
        return `参数 ${issue.param}${raw} 无效（仅支持 0 / 1），已忽略。`;
      case "invalid_from":
        return form ? "来源参数无效：请返回分析页重新进入。" : `参数 ${issue.param}${raw} 的值无效，已忽略。`;
      case "invalid_topic": case "invalid_metric":
      case "invalid_month": case "invalid_expect":
        return `参数 ${issue.param}${raw} 的值无效，已忽略。`;
      case "incomplete_linkage":
        return "链接中的来源信息不完整（需 from 与合法 topic / 主题交叉 scope、cell、month / 关键词变化 month、kw_scope、kw_field 及 term、phrase、origin_term 或 origin_phrase），已忽略来源参数；「返回分析」将回到研究总览默认视图。";
      case "invalid_view":
        return `参数 view${raw} 无效（仅支持 cross / keywords / stats / time），已显示主题交叉视图。`;
      case "invalid_kw_scope":
        return `参数 kw_scope${raw} 不是合法范围（all / 四个分类 / genai_keywords），已忽略。`;
      case "invalid_kw_field":
        return form
          ? `词元字段${raw} 无效（仅支持 title / title_plus_abstract，且需配合词元使用）：请修正后再搜索。`
          : `参数 kw_field${raw} 无效（仅支持 title / title_plus_abstract，且需配合 term 使用或作为关键词来源字段），已忽略。`;
      case "invalid_term":
        return form
          ? `词元${raw} 无效：仅支持单个规范化词元（小写字母开头，可含数字与连字符，非停用词，长度 2–80 字符）；短语请使用「跟踪短语」或手动查词。`
          : `参数 term${raw} 无效（需为单个规范化词元，长度 2–80 字符），已忽略。`;
      case "invalid_origin_term":
        return `参数 origin_term${raw} 无效（来源词元需为单个规范化词元，长度 2–80 字符），已忽略。`;
      case "invalid_origin_phrase":
        return `参数 origin_phrase${raw} 无效（来源短语需为 1–80 个字符且包含字母或数字），已忽略。`;
      case "origin_term_phrase_conflict":
        return "参数 origin_term 与 origin_phrase 只能记录一种来源精确条件；已保留 origin_term 并忽略 origin_phrase。";
      case "invalid_phrase":
        return form
          ? `短语${raw} 无效：需为 1–80 个字符且包含字母或数字。`
          : `参数 phrase${raw} 无效（需为 1–80 个字符且包含字母或数字的短语），已忽略。`;
      case "incomplete_pair":
        return "共现链接的两个词元、字段、范围、月份或快照不完整，已取消加载词对。";
      case "invalid_threshold":
        return `参数 threshold${raw} 无效（仅支持 10 / 20 / 50，默认 10），已按 10 处理。`;
      case "term_phrase_conflict":
        return "参数 term（词元）与 phrase（短语）只能使用一种精确检索；已保留 term 并忽略 phrase。";
      case "unknown_param":
        return `已忽略不支持的链接参数：${issue.param}。`;
      default:
        return form
          ? `参数 ${issue.param || ""} 的值无效：请修正后再搜索。`
          : `链接参数 ${issue.param || ""} 无效，已忽略。`;
    }
  }

  function serializeQuery(routeName, params) {
    const order = PARAM_ORDER[routeName] || [];
    const parts = [];
    for (const key of order) {
      if (!Object.prototype.hasOwnProperty.call(params, key)) continue;
      const value = params[key];
      if (value == null || value === "") continue;
      parts.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(value)));
    }
    return parts.length ? "?" + parts.join("&") : "";
  }

  /** 解析任意 hash：返回 { route, routeName, params, issues, raw, canonical }。未知路由 route=null。 */
  function parseHash(rawHash) {
    const raw = rawHash || "";
    const qIdx = raw.indexOf("?");
    const rawPath = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
    const rawQuery = qIdx >= 0 ? raw.slice(qIdx + 1) : "";
    let canonPath = null;
    if (Object.prototype.hasOwnProperty.call(ALIASES, rawPath)) canonPath = ALIASES[rawPath];
    else if (rawPath.startsWith("#/")) {
      const name = rawPath.slice(2).replace(/\/+$/, "");
      if (ROUTES.some((r) => r.name === name)) canonPath = "#/" + name;
    }
    if (!canonPath) {
      return { route: null, routeName: null, params: {}, issues: [], raw, canonical: raw };
    }
    const route = ROUTES.find((r) => "#/" + r.name === canonPath) || null;
    const routeName = route.name;
    const { params, issues } = parseParams(routeName, rawQuery);
    return {
      route, routeName, params, issues, raw,
      canonical: canonPath + serializeQuery(routeName, params),
    };
  }

  /** 由视图用已校验参数构造规范 hash（白名单 + 固定顺序 + 省略默认值），并再次校验。 */
  function buildHash(routeName, params) {
    if (!PARAM_ORDER[routeName]) return "#/" + routeName;
    const parts = [];
    for (const [key, value] of Object.entries(params || {})) {
      if (value == null || value === "") continue;
      parts.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(value)));
    }
    return parseHash("#/" + routeName + (parts.length ? "?" + parts.join("&") : "")).canonical;
  }

  function canonicalHash(rawHash) {
    const parsed = parseHash(rawHash);
    return parsed.route ? parsed.canonical : (rawHash || "");
  }

  function routeFromHash(rawHash) {
    const parsed = parseHash(rawHash != null ? rawHash : (location.hash || ""));
    return parsed.route;
  }

  // current 保存本次导航的原始解析结果（含 issues，供视图显示可见提示）；
  // currentLocation 记录归一化后的 location.hash，避免 render() 重解析丢掉 issues。
  const router = { token: 0, cleanups: [], started: false, current: null, currentLocation: null };

  function stale(token) { return token !== router.token; }

  function onCleanup(fn) { router.cleanups.push(fn); }
  function runCleanups() {
    while (router.cleanups.length) {
      const fn = router.cleanups.pop();
      try { fn(); } catch (_) { /* 清理失败不影响导航 */ }
    }
  }

  function setActiveNav(name) {
    document.querySelectorAll(".nav-item").forEach((link) => {
      const on = link.dataset.route === name;
      link.classList.toggle("active", on);
      if (on) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  }

  function updateHeader(route) {
    const groupEl = document.getElementById("crumb-group");
    const pageEl = document.getElementById("crumb-page");
    if (route) {
      if (groupEl) groupEl.textContent = (GROUPS[route.group] || {}).label || "";
      if (pageEl) pageEl.textContent = `${route.en} ${route.zh}`;
      document.title = `${route.zh} · PaperScope`;
    } else {
      if (groupEl) groupEl.textContent = "PaperScope";
      if (pageEl) pageEl.textContent = "未知地址";
      document.title = "未知地址 · PaperScope";
    }
  }

  function unknownView(raw) {
    return `<header class="page-head">
      <div class="page-head-main">
        <div class="eyebrow">未找到页面</div>
        <h1>未知地址</h1>
        <p class="page-sub">没有与 <code>${esc(raw || "（空）")}</code> 对应的页面。</p>
      </div>
    </header>
    <div class="card"><div class="card-body-plain">
      <p>可以使用以下入口继续浏览：</p>
      <div class="page-actions">
        <a class="btn primary" href="#/overview">返回研究总览</a>
        <a class="btn" href="#/discovery">前往论文探索</a>
        <a class="btn" href="#/experiments">实验中心</a>
      </div>
    </div></div>`;
  }

  function errorView(err) {
    if (err && err.status === 403) {
      const role = (PS.identity && PS.identity.role) || "readonly";
      const roleName = PS.roleLabel ? PS.roleLabel(role) : role;
      return `<div class="note danger"><strong>访问被拒绝：</strong>当前演示身份「${esc(roleName)}」（<code>${esc(role)}</code>）无此权限。
        ${PS.STATIC ? "静态只读快照不提供写入或受限接口。" : "请在右上角切换演示角色（读者 / 管理员），或检查请求头。"}</div>`;
    }
    return `<div class="note danger"><strong>加载失败：</strong>${esc((err && err.message) || "未知错误")}</div>`;
  }

  function render() {
    const token = ++router.token;
    runCleanups();
    PS.charts.disposeCharts();
    PS.ui.closeDialog();
    PS.ui.closeDrawer(false);
    const raw = location.hash || "";
    const current = router.current && router.currentLocation === raw ? router.current : parseHash(raw);
    const route = current.route;
    setActiveNav(route ? route.name : null);
    updateHeader(route);
    const main = document.getElementById("main");
    if (!main) return;
    if (!route) {
      main.innerHTML = unknownView(raw);
      window.scrollTo(0, 0);
      return;
    }
    const renderer = PS.views[route.name];
    if (typeof renderer !== "function") {
      main.innerHTML = `<div class="note danger">视图未注册：${esc(route.name)}</div>`;
      return;
    }
    main.innerHTML = `<p class="spin" role="status">加载中…</p>`;
    window.scrollTo(0, 0);
    Promise.resolve()
      .then(async () => {
        if (["overview","analytics"].includes(route.name)) await PS.charts.load?.();
        if (!stale(token)) return renderer(main, token);
      })
      .catch((err) => {
        if (stale(token)) return;
        main.innerHTML = errorView(err);
      });
  }

  /** 解析当前地址并把非规范 hash 归一化为规范形式（replaceState 不触发 hashchange）。 */
  function adoptCurrentHash() {
    const raw = location.hash || "";
    const parsed = parseHash(raw);
    if (parsed.route && parsed.canonical !== raw) {
      try { history.replaceState(null, "", parsed.canonical); } catch (_) { /* 忽略 */ }
    }
    router.current = parsed;
    router.currentLocation = location.hash || "";
    return parsed;
  }

  function onHashChange() {
    adoptCurrentHash();
    render();
  }

  function start() {
    if (router.started) return;
    router.started = true;
    window.addEventListener("hashchange", onHashChange);
    if (!location.hash) {
      try { history.replaceState(null, "", "#/overview"); } catch (_) { location.hash = "#/overview"; }
    }
    adoptCurrentHash();
    render();
  }

  /** 当前路由原地重渲染（身份切换、用户态变更后调用；不新增历史记录）。 */
  function refresh() {
    router.current = parseHash(location.hash || "");
    router.currentLocation = location.hash || "";
    render();
  }

  /** 视图内更新地址栏（不触发 hashchange / 不重复渲染）：pushState 用于用户筛选/翻页，replaceState 用于修正。 */
  function setHash(hash, options = {}) {
    const parsed = parseHash(hash);
    const target = parsed.route ? parsed.canonical : hash;
    if (target === (location.hash || "")) return target;
    try {
      if (options.replace) history.replaceState(null, "", target);
      else history.pushState(null, "", target);
      if (parsed.routeName === "hypothesis") {
        router.current = parsed;
        router.currentLocation = target;
      }
    } catch (_) { /* 非浏览器环境或安全限制：仅保留内存状态 */ }
    return target;
  }

  function currentRoute() {
    if (router.current) return router.current;
    return parseHash(location.hash || "");
  }

  PS.ROUTES = ROUTES;
  PS.GROUPS = GROUPS;
  PS.ALIASES = ALIASES;
  PS.VIEW_LABELS = {
    overview: "研究总览", discovery: "论文探索", analytics: "科研分析", hypothesis: "假设实验室", reports: "科研周报", library: "我的文献",
    governance: "数据治理", pipeline: "运行台账", experiments: "实验中心", semantic: "AI 研读",
  };
  PS.router = {
    start, refresh, stale, onCleanup, canonicalHash, errorView,
    parseHash, buildHash, setHash, currentRoute,
    validateDiscoveryFilters, issueText, parseCell, parseRange, parseGroupList, topicKeys,
    currentName: () => { const r = currentRoute(); return r ? r.routeName : null; },
  };
})();
