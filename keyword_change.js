/* PaperScope · 关键词升降分析口径与前端纯函数（Phase 2B-2，原生 JS，无外部依赖）。
 *
 * 两部分职责：
 * 1. 分词与静态适配层：与后端 analysis/keyword_change.py 同一规则（kw-tokenize-v2：
 *    [A-Za-z][A-Za-z0-9-]*、小写、长度 2–80 字符（超长整词元忽略、不截断）、
 *    停用词 = E6 STOPWORDS + 扩展停用词、不做词干化；标题与摘要分别分词后取集合并集）。用于静态只读版的
 *    /api/analysis/keyword-change 与 /api/papers?term/phrase 精确筛选、以及 URL 参数校验。
 * 2. 展示与联动纯函数：升降榜行/手动查词/短语追踪的格式化、UTF-8 BOM CSV、
 *    关键词变化 → 论文探索 的链接参数、返回分析参数与来源核验（由 format.js 委托调用）。
 *
 * 所有数字来自 /api/analysis/keyword-change（动态）或构建期生成的 data/keyword_change.json
 * （静态按需加载），不在前端硬编码任何验收样例数字。
 */
(function () {
  "use strict";
  const PS = (window.PS = window.PS || {});

  const TOKENIZER_VERSION = "kw-tokenize-v2";
  const MIN_TERM_LENGTH = 2;
  const MAX_TERM_LENGTH = 80;
  const TERM_ERROR = "term 必须是分词规则下的单个完整词元（小写字母开头，可含数字与连字符，非停用词，长度 2–80 字符）；短语请使用 phrase 参数。";
  // 与 analysis/keyword_change.py 的 KEYWORD_STOPWORDS 完全一致（测试会逐项比对）。
  const STOPWORDS = [
    "a", "about", "above", "across", "after", "again", "against", "all", "also", "although",
    "among", "an", "and", "any", "approach", "approaches", "are", "around", "arxiv", "as", "at",
    "based", "be", "been", "before", "being", "below", "between", "both", "but", "by", "can",
    "com", "could", "did", "do", "does", "doi", "doing", "done", "down", "during", "each",
    "even", "every", "few", "first", "five", "for", "four", "from", "further", "github", "had",
    "has", "have", "having", "he", "her", "here", "him", "his", "how", "however", "html", "http",
    "https", "if", "in", "into", "introduce", "introduced", "introduces", "is", "it", "its",
    "just", "may", "method", "methods", "might", "more", "most", "much", "must", "new", "no",
    "nor", "not", "novel", "now", "of", "off", "often", "on", "once", "one", "only", "or", "org",
    "other", "our", "out", "over", "own", "paper", "papers", "pdf", "per", "present", "presented",
    "presents", "propose", "proposed", "proposes", "rather", "result", "results", "same", "second",
    "shall", "she", "should", "show", "shown", "shows", "so", "some", "studies", "study", "such",
    "than", "that", "the", "their", "them", "then", "there", "these", "they", "third", "this",
    "those", "three", "through", "thus", "to", "too", "toward", "towards", "two", "under", "up",
    "us", "use", "used", "using", "very", "via", "was", "we", "well", "were", "what", "when",
    "where", "whether", "which", "while", "who", "whom", "why", "will", "with", "within",
    "without", "work", "would", "www", "yet", "you",
  ];
  const STOPWORD_SET = new Set(STOPWORDS);
  const FIELD_LABELS = { title: "仅标题", title_plus_abstract: "标题+摘要" };
  const THRESHOLD_OPTIONS = [10, 20, 50];
  const THRESHOLD_DEFAULT = 10;
  const DEFAULT_LIMIT = 20;
  const MAX_LIMIT = 50;
  const SCOPE_ALL = "all";
  const KEYWORD_TOPIC = "genai_keywords";

  /* ---------- 分词（与后端 tokenize_keyword_text 等价；kw-tokenize-v2 长度 2–80） ---------- */
  function tokenizeText(text) {
    const lowered = String(text == null ? "" : text).toLowerCase();
    const out = [];
    const re = /[A-Za-z][A-Za-z0-9-]*/g;
    let m;
    while ((m = re.exec(lowered))) {
      const token = m[0];
      if (token.length >= MIN_TERM_LENGTH && token.length <= MAX_TERM_LENGTH && !STOPWORD_SET.has(token)) out.push(token);
    }
    return out;
  }
  function normalizeTerm(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim().toLowerCase();
    if (text.length < MIN_TERM_LENGTH || text.length > MAX_TERM_LENGTH) return null;
    if (!/^[a-z][a-z0-9-]*$/.test(text)) return null;
    if (STOPWORD_SET.has(text)) return null;
    const toks = tokenizeText(text);
    return toks.length === 1 && toks[0] === text ? text : null;
  }
  function normalizePhrase(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim().replace(/\s+/g, " ").toLowerCase();
    if (!text || text.length > 80) return null;
    if (!/[a-z0-9]/.test(text)) return null;
    return text;
  }

  /* ---------- 展示辅助 ---------- */
  function monthLabel(month) {
    if (!month) return "—";
    return `${String(month).slice(0, 4)} 年 ${Number(String(month).slice(5, 7))} 月`;
  }
  function monthShort(month) {
    return `${Number(String(month).slice(5, 7))} 月`;
  }
  function fmtRate(value) {
    if (value == null || Number.isNaN(Number(value))) return "暂无数据";
    return Number(value).toFixed(2);
  }
  function signedRate(value) {
    if (value == null || Number.isNaN(Number(value))) return "—";
    const v = Number(value);
    return (v > 0 ? "+" : "") + v.toFixed(2);
  }
  function signedInt(n) {
    if (n == null || Number.isNaN(Number(n))) return "—";
    const v = Number(n);
    return (v > 0 ? "+" : "") + PS.fmtNum(v);
  }
  function fieldLabel(field) { return FIELD_LABELS[field] || field; }
  function scopeDef(payload, key) {
    const list = (payload && Array.isArray(payload.scopes)) ? payload.scopes : [];
    return list.find((s) => s && s.key === key) || null;
  }
  function scopeLabel(payload, key) {
    const def = scopeDef(payload, key);
    if (def && def.label) return def.label;
    if (key === SCOPE_ALL) return "全样本";
    if (key === KEYWORD_TOPIC) return "生成式 AI 关键词组";
    if (typeof PS.topicLabel === "function") return PS.topicLabel(key);
    return key;
  }
  function scopeKind(payload, key) {
    const def = scopeDef(payload, key);
    if (def && def.kind) return def.kind;
    return key === KEYWORD_TOPIC ? "keywords" : (key === SCOPE_ALL ? "all" : "category");
  }

  /* ---------- 指标计算（与后端 _pair_rows / _lookup_from_series 同一公式） ---------- */
  function pairRow(term, prevDf, currDf, prevDen, currDen) {
    const numerator = currDf * prevDen - prevDf * currDen;
    return {
      term,
      prev_df: prevDf,
      curr_df: currDf,
      prev_rate: 1000 * prevDf / prevDen,
      curr_rate: 1000 * currDf / currDen,
      delta: 1000 * numerator / (prevDen * currDen),
      prev_zero: prevDf === 0 && currDf > 0,
    };
  }
  function lookupFromSeries({ kind, term, phrase, scope, field, series, query, supported, reason, found }) {
    const byMonth = {};
    for (const item of series || []) byMonth[item.month] = item;
    const prev = query.prev || null;
    const curr = query.curr || null;
    const single = !!query.single;
    const prevItem = prev && byMonth[prev] ? byMonth[prev] : null;
    const currItem = curr && byMonth[curr] ? byMonth[curr] : null;
    const prevDf = prevItem ? prevItem.df : null;
    const currDf = currItem ? currItem.df : null;
    const prevDen = prevItem ? prevItem.denominator : null;
    const currDen = currItem ? currItem.denominator : null;
    const prevRate = prevItem ? prevItem.rate : null;
    const currRate = currItem ? currItem.rate : null;
    let delta = null;
    let prevZero = null;
    if (!single && prevDf != null && currDf != null && prevDen > 0 && currDen > 0) {
      const numerator = currDf * prevDen - prevDf * currDen;
      delta = 1000 * numerator / (prevDen * currDen);
      prevZero = prevDf === 0 && currDf > 0;
    }
    const threshold = query.threshold || THRESHOLD_DEFAULT;
    let inRanking = false;
    if (supported !== false) {
      inRanking = single
        ? (currDf != null && currDf >= threshold)
        : (prevDf != null && currDf != null && (prevDf + currDf) >= threshold);
    }
    const isFound = found != null ? found : (series || []).some((item) => (item.df || 0) > 0);
    return {
      kind, term: term || null, phrase: phrase || null, scope, field,
      supported: supported !== false,
      found: !!isFound,
      series: series || [],
      prev, curr, single,
      prev_df: prevDf, curr_df: currDf,
      prev_rate: prevRate, curr_rate: currRate,
      delta, prev_zero: prevZero,
      in_ranking: !!inRanking,
      note: prevZero ? "上月未出现" : null,
      reason: reason || null,
    };
  }
  function seriesFromTotals(months, totalsOfScope, dfAt) {
    return months.map((m) => {
      const df = dfAt(m.month);
      const den = totalsOfScope(m.month);
      return {
        month: m.month,
        df,
        denominator: den,
        rate: (df != null && den > 0) ? 1000 * df / den : null,
        partial: !!m.partial,
      };
    });
  }

  /* ---------- 查询参数校验（静态适配层与后端同一约定） ---------- */
  function queryError(message) { return new Error(message); }
  function resolveQuery(payload, raw) {
    const input = raw || {};
    const periods = (payload && payload.periods) || { pairs: [], months: [], single_month: null };
    const scopes = ((payload && payload.scopes) || []).map((s) => s.key);
    const fields = ((payload && payload.fields) || []).map((f) => f.key);
    const thresholds = (payload && payload.threshold && payload.threshold.options) || THRESHOLD_OPTIONS;
    const defaultThreshold = (payload && payload.threshold && payload.threshold.default) || THRESHOLD_DEFAULT;

    let scope = String(input.scope == null ? "" : input.scope).trim() || SCOPE_ALL;
    if (!scopes.includes(scope)) {
      throw queryError(`scope 含未知范围：${scope}；允许值：${scopes.join(", ")}。`);
    }
    let field = String(input.field == null ? "" : input.field).trim() || "title_plus_abstract";
    if (!fields.includes(field)) throw queryError(`field 仅支持 ${fields.join(" / ")}。`);
    let threshold = defaultThreshold;
    if (input.threshold != null && String(input.threshold).trim() !== "") {
      const text = String(input.threshold).trim();
      threshold = /^\d+$/.test(text) ? Number(text) : NaN;
      if (!thresholds.includes(threshold)) {
        throw queryError(`threshold 仅支持 ${thresholds.join(" / ")}。`);
      }
    }
    let limit = DEFAULT_LIMIT;
    if (input.limit != null && String(input.limit).trim() !== "") {
      const text = String(input.limit).trim();
      limit = /^\d+$/.test(text) ? Number(text) : NaN;
      if (!(limit >= 1 && limit <= MAX_LIMIT)) throw queryError(`limit 需为 1–${MAX_LIMIT} 的整数。`);
    }
    const pairs = Array.isArray(periods.pairs) ? periods.pairs : [];
    let rangeValue = input.range == null ? "" : String(input.range).trim();
    let prev = null; let curr = null; let single = false;
    if (pairs.length) {
      let selected = null;
      if (!rangeValue) selected = pairs[pairs.length - 1];
      else selected = pairs.find((p) => p.value === rangeValue) || null;
      if (!selected) {
        throw queryError(`range 不可用：${rangeValue}；可选比较范围：${pairs.map((p) => p.value).join(" / ")}。`);
      }
      prev = selected.prev; curr = selected.curr; rangeValue = selected.value;
    } else if (periods.single_month) {
      single = true;
      if (rangeValue && rangeValue !== periods.single_month) {
        throw queryError(periods.verified
          ? `无满足覆盖与日期口径条件的相邻月份，仅支持单月统计：${periods.single_month}。`
          : `当前连续有效月不足，仅支持单月统计：${periods.single_month}。`);
      }
      rangeValue = periods.single_month; curr = rangeValue;
    } else {
      if (rangeValue) throw queryError("没有可用的发布月数据，无法指定 range。");
      rangeValue = "";
    }
    let term = null; let phrase = null;
    const termRaw = input.term == null ? "" : String(input.term);
    const phraseRaw = input.phrase == null ? "" : String(input.phrase);
    if (termRaw !== "") {
      term = normalizeTerm(termRaw);
      if (!term) throw queryError(TERM_ERROR);
    }
    if (phraseRaw !== "") {
      phrase = normalizePhrase(phraseRaw);
      if (!phrase) throw queryError("phrase 需为 1–80 个字符且包含字母或数字的短语。");
    }
    if (term && phrase) throw queryError("term 与 phrase 只能使用一种精确查询。");
    return { scope, field, threshold, limit, range: rangeValue, prev, curr, single, term, phrase };
  }

  /* ---------- 静态适配层：由 data/keyword_change.json + 查询构造与动态同形的响应 ---------- */
  function docTotals(doc, scope) {
    const months = (doc && doc.periods && doc.periods.months) || [];
    return (month) => {
      const entry = months.find((m) => m.month === month);
      return entry && entry.totals && typeof entry.totals[scope] === "number" ? entry.totals[scope] : null;
    };
  }
  function comparisonFromDoc(doc, query) {
    const periods = doc.periods || {};
    const months = periods.months || [];
    const base = {
      scope: query.scope, field: query.field, threshold: query.threshold, range: query.range,
      prev: query.prev, curr: query.curr, single: query.single,
      formula: "每千篇命中数 = 1000 × DF ÷ 当月该范围内去重论文总数；每千篇差值 = 本月每千篇 − 上月每千篇",
      threshold_note: (doc.threshold && doc.threshold.note) || "",
      candidate_terms: 0, rising_count: 0, falling_count: 0, flat_count: 0,
      rising: [], falling: [], single_ranking: [],
    };
    if (!months.length) {
      return Object.assign(base, {
        available: false, status: "no_data",
        reason: "没有可用的发布月数据，无法生成关键词升降榜。",
        prev_total: null, curr_total: null,
      });
    }
    const totals = docTotals(doc, query.scope);
    const key = `${query.scope}|${query.field}`;
    if (query.single) {
      const currTotal = totals(query.curr);
      base.prev_total = null; base.curr_total = currTotal;
      if (currTotal == null) {
        return Object.assign(base, { available: false, status: "unknown_denominator", reason: "所选月份缺少数据（缺月），无法计算每千篇指标。" });
      }
      if (currTotal <= 0) {
        return Object.assign(base, { available: false, status: "unknown_denominator", reason: `${monthLabel(query.curr)} 该范围去重论文总数为 0（分母为 0），无法计算每千篇指标。` });
      }
      const boardMap = (doc.single_boards && doc.single_boards[key]) || {};
      const board = boardMap[String(query.threshold)] || { available: false, items: [], candidate_terms: 0 };
      if (board.available === false) {
        return Object.assign(base, { available: false, status: "unknown_denominator", reason: board.reason || "分母为 0，无法计算每千篇指标。" });
      }
      return Object.assign(base, {
        available: true, status: "single",
        candidate_terms: board.candidate_terms || 0,
        single_ranking: (board.items || []).slice(0, query.limit).map(([term, df]) => ({
          term, df, rate: 1000 * df / currTotal,
        })),
      });
    }
    const prevTotal = totals(query.prev);
    const currTotal = totals(query.curr);
    base.prev_total = prevTotal; base.curr_total = currTotal;
    if (prevTotal == null || currTotal == null) {
      return Object.assign(base, { available: false, status: "unknown_denominator", reason: "所选比较月份缺少数据（缺月），无法计算每千篇指标。" });
    }
    if (prevTotal <= 0 || currTotal <= 0) {
      const zero = monthLabel(prevTotal <= 0 ? query.prev : query.curr);
      return Object.assign(base, { available: false, status: "unknown_denominator", reason: `${zero} 该范围去重论文总数为 0（分母为 0），无法计算每千篇指标。` });
    }
    const pairMap = (doc.boards && doc.boards[key]) || {};
    const perThreshold = pairMap[query.range] || {};
    const board = perThreshold[String(query.threshold)] || { available: false, rising: [], falling: [] };
    if (board.available === false) {
      return Object.assign(base, { available: false, status: "unknown_denominator", reason: board.reason || "分母为 0，无法计算每千篇指标。" });
    }
    const toRow = ([term, prevDf, currDf]) => pairRow(term, prevDf, currDf, prevTotal, currTotal);
    return Object.assign(base, {
      available: true, status: "ok",
      candidate_terms: board.candidate_terms || 0,
      rising_count: board.rising_count || 0,
      falling_count: board.falling_count || 0,
      flat_count: board.flat_count || 0,
      rising: (board.rising || []).slice(0, query.limit).map(toRow),
      falling: (board.falling || []).slice(0, query.limit).map(toRow),
    });
  }
  // 在同一查询内按自然月扫描。只有审计通过且相邻月对获准才能延长窗口。
  // 至少三个月才展示多月变化，避免重复两月榜。时间和空间均为 O(月数)。
  function evolution(periods, series, scope) {
    const months = periods?.months;
    const invalid = { rows: [], windows: [], error: "月份与命中序列不一致，请重新加载快照。" };
    if (!Array.isArray(months) || !months.length || !Array.isArray(series)
        || series.length !== months.length) return invalid;
    const pairs = new Set((periods.pairs || []).map(p => p.prev + ".." + p.curr));
    const rows = [], windows = [];
    let run = [], last = -1;
    for (const [i, m] of months.entries()) {
      const x = series[i];
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m?.month) || x?.month !== m.month) return invalid;
      const index = Number(m.month.slice(0, 4)) * 12 + Number(m.month.slice(5));
      if (index <= last) return invalid;
      const den = x.denominator;
      const valid = !x.missing && Number.isSafeInteger(den) && den > 0 && den === m.totals?.[scope]
        && Number.isSafeInteger(x.df) && x.df >= 0 && x.df <= den;
      const eligible = valid && periods.verified === true && m.state === "complete"
        && m.included === true && m.partial === false && x.partial === false;
      const gap = i > 0 && index !== last + 1;
      if (!eligible || gap || !pairs.has(rows.at(-1)?.month + ".." + m.month)) run = [];
      const reason = !valid ? (den === 0 ? "分母为零" : "计数或分母未核实")
        : !periods.verified ? "覆盖未核实" : m.coverage || (eligible ? "覆盖完整" : "覆盖未通过");
      const row = { month: m.month, df: valid ? x.df : null, den,
        rate: valid ? 1000 * x.df / den : null, reason, gap, eligible };
      rows.push(row);
      if (eligible) {
        run.push(row);
        if (run.length === 3) windows.push(run);
      }
      last = index;
    }
    return { rows, windows };
  }
  function lookupFromDoc(doc, query) {
    if (!query.term && !query.phrase) return null;
    const months = (doc.periods && doc.periods.months) || [];
    const totals = docTotals(doc, query.scope);
    const monthOrder = (doc.lookup_meta && doc.lookup_meta.month_order) || months.map((m) => m.month);
    const unsupported = (kind, key, label, reason) => lookupFromSeries({
      kind, term: kind === "word" ? key : null, phrase: kind === "phrase" ? key : null,
      scope: query.scope, field: query.field, series: [], query,
      supported: false, found: false, reason,
    });
    if (query.term) {
      const entry = doc.lookup && Object.prototype.hasOwnProperty.call(doc.lookup, query.term) ? doc.lookup[query.term] : null;
      if (!entry) {
        return unsupported("word", query.term, query.term,
          `静态构建包仅收录榜单展示候选词（前 50 名）与预设短语的命中索引；词元「${query.term}」未收录，无法精确查询（不会退回普通关键词子串检索）。`);
      }
      const arr = Array.isArray(entry[`${query.scope}|${query.field}`]) ? entry[`${query.scope}|${query.field}`] : [];
      const series = months.map((m) => {
        const idx = monthOrder.indexOf(m.month);
        const df = idx >= 0 && typeof arr[idx] === "number" ? arr[idx] : 0;
        const den = totals(m.month);
        return { month: m.month, df, denominator: den, rate: den > 0 ? 1000 * df / den : null, partial: !!m.partial,
          missing: idx !== months.indexOf(m) || !Number.isInteger(arr[idx]) };
      });
      return lookupFromSeries({ kind: "word", term: query.term, phrase: null, scope: query.scope, field: query.field, series, query });
    }
    const phraseList = Array.isArray(doc.phrase_df) ? doc.phrase_df : [];
    const found = phraseList.find((item) => item && normalizePhrase(String(item.phrase)) === query.phrase);
    if (!found) {
      return unsupported("phrase", query.phrase, query.phrase,
        `静态构建包仅收录 E6 预设短语的命中索引；短语「${query.phrase}」未收录，无法精确查询（不会退回普通关键词子串检索）。`);
    }
    const arr = (found.df && Array.isArray(found.df[query.scope])) ? found.df[query.scope] : [];
    const series = months.map((m) => {
      const idx = monthOrder.indexOf(m.month);
      const df = idx >= 0 && typeof arr[idx] === "number" ? arr[idx] : 0;
      const den = totals(m.month);
      return { month: m.month, df, denominator: den, rate: den > 0 ? 1000 * df / den : null, partial: !!m.partial,
        missing: idx !== months.indexOf(m) || !Number.isInteger(arr[idx]) };
    });
    return lookupFromSeries({ kind: "phrase", term: null, phrase: query.phrase, scope: query.scope, field: query.field, series, query });
  }
  function phraseRowFromSeries(label, phrase, source, series, query) {
    const byMonth = {};
    for (const item of series || []) byMonth[item.month] = item;
    const prevItem = query.prev && byMonth[query.prev] ? byMonth[query.prev] : null;
    const currItem = query.curr && byMonth[query.curr] ? byMonth[query.curr] : null;
    const prevDf = prevItem ? prevItem.df : null;
    const currDf = currItem ? currItem.df : null;
    const prevDen = prevItem ? prevItem.denominator : null;
    const currDen = currItem ? currItem.denominator : null;
    let delta = null; let prevZero = null;
    if (!query.single && prevDf != null && currDf != null && prevDen > 0 && currDen > 0) {
      const numerator = currDf * prevDen - prevDf * currDen;
      delta = 1000 * numerator / (prevDen * currDen);
      prevZero = prevDf === 0 && currDf > 0;
    }
    return {
      phrase: phrase || null,
      label,
      source,
      prev_df: prevDf, curr_df: currDf,
      prev_rate: prevItem ? prevItem.rate : null,
      curr_rate: currItem ? currItem.rate : null,
      delta, prev_zero: prevZero,
      series: series || [],
    };
  }
  function phrasesFromDoc(doc, query) {
    const months = (doc.periods && doc.periods.months) || [];
    const totals = docTotals(doc, query.scope);
    const monthOrder = (doc.lookup_meta && doc.lookup_meta.month_order) || months.map((m) => m.month);
    const seriesFromArr = (arr) => months.map((m) => {
      const idx = monthOrder.indexOf(m.month);
      const df = Array.isArray(arr) && idx >= 0 && typeof arr[idx] === "number" ? arr[idx] : 0;
      const den = totals(m.month);
      return { month: m.month, df, denominator: den, rate: den > 0 ? 1000 * df / den : null, partial: !!m.partial };
    });
    const tracked = (Array.isArray(doc.phrase_df) ? doc.phrase_df : []).map((item) => {
      const arr = item.df && Array.isArray(item.df[query.scope]) ? item.df[query.scope] : [];
      return phraseRowFromSeries(item.phrase, item.phrase, "e6", seriesFromArr(arr), query);
    });
    const unionArr = doc.phrase_union && Array.isArray(doc.phrase_union[query.scope]) ? doc.phrase_union[query.scope] : [];
    return {
      rule: doc.phrase_rule || "",
      scope: query.scope,
      field_note: "短语追踪与 field 参数无关：E6 匹配函数使用「标题 + 空格 + 摘要」合并文本。",
      tracked,
      union: phraseRowFromSeries("关键词组合计（并集）", null, "union", seriesFromArr(unionArr), query),
      note: "短语命中按论文求并集（同一篇论文命中多条短语只计一次）；并集口径等于 E6 关键词组。",
    };
  }
  function buildStaticResponse(doc, rawParams) {
    if (!doc || !doc.periods) throw queryError("关键词聚合数据缺失或格式无效。");
    const query = resolveQuery(doc, rawParams);
    return {
      generated_at: doc.generated_at,
      dataset: doc.dataset,
      data_window: doc.data_window,
      e6: doc.e6,
      rule: doc.rule,
      snapshot: doc.snapshot,
      tokenizer: doc.tokenizer,
      fields: doc.fields,
      scopes: doc.scopes,
      threshold: doc.threshold,
      periods: doc.periods,
      defaults: doc.defaults,
      limits: doc.limits,
      query: {
        scope: query.scope, field: query.field, threshold: query.threshold, range: query.range,
        prev: query.prev, curr: query.curr, single: query.single, limit: query.limit,
        term: query.term, phrase: query.phrase,
      },
      comparison: comparisonFromDoc(doc, query),
      lookup: lookupFromDoc(doc, query),
      phrases: phrasesFromDoc(doc, query),
    };
  }

  /* ---------- 命中索引解码（静态 /api/papers 精确筛选；Phase 2B-2.1 严格校验） ----------
   * 位图按位置寻址：即使索引自带 snapshot，直接套在另一份同长度的 papers 上也会错位。
   * 因此任何损坏/截断/歧义编码都必须抛出明确错误，绝不把缺失字节解释为零命中：
   * - 编码对象必须且只能包含 b（位图 base64）或 l（升序唯一整数序号列表）之一；
   * - 位图解码后长度必须恰为 ceil(n/8)，规范 base64（可往返），末尾未使用位必须为 0；
   * - 列表元素必须为 [0, n) 内的唯一整数且严格升序（非规范/重复/越界/非整数均拒绝）。
   */
  function corruptIndex(reason) {
    const err = new Error(`关键词命中索引损坏或格式无效（${reason}）：已拒绝执行精确筛选；不会把缺失字节解释为零命中，也不会退回普通关键词子串检索。`);
    err.code = "keyword_index_corrupt";
    return err;
  }
  function decodeBase64Strict(text) {
    if (typeof text !== "string" || !text.length || text.length % 4 !== 0) return null;
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
    let raw;
    try {
      if (typeof atob === "function") raw = atob(text);
      else if (typeof Buffer !== "undefined") raw = Buffer.from(text, "base64").toString("binary");
      else return null;
    } catch (_) { return null; }
    let canonical;
    try {
      if (typeof btoa === "function") canonical = btoa(raw);
      else if (typeof Buffer !== "undefined") canonical = Buffer.from(raw, "binary").toString("base64");
      else return null;
    } catch (_) { return null; }
    if (canonical !== text) return null; // 非规范/歧义编码（多余填充位等）
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }
  function validateEncodedHit(encoded, n) {
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0) throw corruptIndex("记录数 n 非法");
    if (encoded == null || typeof encoded !== "object" || Array.isArray(encoded)) throw corruptIndex("缺少命中编码对象");
    const keys = Object.keys(encoded);
    if (keys.length !== 1 || (keys[0] !== "b" && keys[0] !== "l")) {
      throw corruptIndex("命中编码必须且只能包含 b（位图）或 l（序号列表）之一（缺字段或歧义表示）");
    }
    if (keys[0] === "b") {
      const bytes = decodeBase64Strict(encoded.b);
      if (!bytes) throw corruptIndex("位图 base64 编码损坏或非规范");
      const expectedBytes = Math.ceil(n / 8);
      if (bytes.length !== expectedBytes) {
        throw corruptIndex(`位图长度 ${bytes.length} 字节与 ceil(n/8)=${expectedBytes} 不符（文件被截断或编码版本不一致）`);
      }
      const tailBits = n % 8;
      if (tailBits && (bytes[bytes.length - 1] >> tailBits) !== 0) {
        throw corruptIndex("位图末尾存在越界置位（歧义表示）");
      }
      return { kind: "b", bytes };
    }
    const list = encoded.l;
    if (!Array.isArray(list)) throw corruptIndex("序号列表 l 必须是数组");
    const set = new Set();
    let prev = -1;
    for (const v of list) {
      if (typeof v !== "number" || !Number.isInteger(v)) throw corruptIndex("序号列表含非整数元素");
      if (v < 0 || v >= n) throw corruptIndex(`序号列表含越界下标 ${v}（有效范围 0..${n - 1}）`);
      if (v <= prev) throw corruptIndex(v === prev ? `序号列表含重复下标 ${v}` : "序号列表未严格升序（重复或非规范表示）");
      set.add(v); prev = v;
    }
    return { kind: "l", set };
  }
  function hitTester(encoded, n) {
    const parsed = validateEncodedHit(encoded, n);
    if (parsed.kind === "l") {
      const set = parsed.set;
      return (index) => index >= 0 && index < n && set.has(index);
    }
    const bytes = parsed.bytes;
    return (index) => index >= 0 && index < n && ((bytes[index >> 3] >> (index & 7)) & 1) === 1;
  }

  /* 共现分析。调用方先核验同一快照的 papers 与 index，传入月份和范围谓词。
   * 对 n 篇、k 个词扫描 O(nk)，空间 O(n + 命中总数)。缺索引不能推断零命中。 */
  function cooccurrenceSets(papers, index, terms, field, inScope) {
    if (index?.n !== papers.length || index.field !== "title_plus_abstract" ||
        !["title", "title_plus_abstract"].includes(field)) {
      throw new Error("共现索引的记录数或字段不匹配");
    }
    const hits = new Map();
    const tests = new Map();
    for (const term of terms) {
      if (!term || normalizeTerm(term) !== term || !Object.hasOwn(index.terms || {}, term)) {
        throw new Error("缺少共现词元的精确命中证据：" + term);
      }
      tests.set(term, hitTester(index.terms[term], index.n));
      hits.set(term, new Set());
    }
    const seen = new Set();
    papers.forEach((paper, i) => {
      const id = paper.paper_id;
      if (!id || seen.has(id)) throw new Error("论文编号缺失或重复");
      seen.add(id);
      if (!inScope(paper)) return;
      const title = field === "title" ? new Set(tokenizeText(paper.title)) : null;
      for (const [term, test] of tests) {
        if (test(i) && (!title || title.has(term))) hits.get(term).add(id);
      }
    });
    return hits;
  }

  // 遍历较小集合，时间 O(min(a,b))，只保留交集编号。分母为零时返回 null。
  function cooccurrencePair(hits, center, neighbor) {
    const a = hits.get(center), b = hits.get(neighbor);
    if (!a || !b || center === neighbor) throw new Error("请选择两个有命中证据的不同词元");
    const [small, large] = a.size <= b.size ? [a, b] : [b, a];
    const ids = Array.from(small).filter(id => large.has(id));
    const common = ids.length, union = a.size + b.size - common;
    return {
      center, neighbor, ids, common, union, centerCount: a.size, neighborCount: b.size,
      centerShare: a.size ? common / a.size : null,
      neighborShare: b.size ? common / b.size : null,
      jaccard: union ? common / union : null,
    };
  }

  function pairCandidates(response) {
    const board = response.comparison;
    return [...board.rising, ...board.falling, ...board.single_ranking];
  }

  function staticPairHits(response, papers, index) {
    const {term, scope, field, prev, curr} = response.query;
    if (!response.lookup?.supported || !term || !response.comparison.available) {
      throw new Error("共现分析需要有精确命中证据的词元和可用榜单");
    }
    const words = new Set([term, ...pairCandidates(response).map(row => row.term)]);
    const result = {};
    for (const month of [prev, curr].filter(Boolean)) {
      const hits = cooccurrenceSets(papers, index, words, field, p =>
        p.published_at?.slice(0, 7) === month && (scope === SCOPE_ALL ||
          (scope === KEYWORD_TOPIC ? p.genai_keywords === true : p.categories?.includes(scope))));
      result[month] = Object.fromEntries(Array.from(hits, ([word, ids]) => [word, [...ids]]));
    }
    return result;
  }

  // 以页面首次加载的榜单为基准，核对每个集合的文档频次及查询来源。
  function pairEvidence(base, response) {
    const q = base.query;
    if (!base.dataset?.sha256 || base.dataset.sha256 !== response.dataset?.sha256 ||
        ["e6_run_dir", "rule_run_dir", "rule_source", "tokenizer_version"].some(k => base.snapshot[k] !== response.snapshot[k]) ||
        ["scope", "range", "field", "threshold", "term", "limit"].some(k => q[k] !== response.query[k])) {
      throw new Error("查询或数据快照已变化，请刷新榜单后重试");
    }
    const result = new Map();
    for (const month of [q.prev, q.curr].filter(Boolean)) {
      const expected = new Map(pairCandidates(base).map(r => [r.term,
        q.single ? r.df : month === q.curr ? r.curr_df : r.prev_df]));
      expected.set(q.term, base.lookup.series.find(r => r.month === month)?.df);
      const hits = new Map();
      for (const [word, df] of expected) {
        const ids = response.cooccurrence?.[month]?.[word];
        if (!Array.isArray(ids) || ids.length !== df || ids.some(id => typeof id !== "string" || !id)) {
          throw new Error(month + " 的 " + word + " 命中证据缺失或与榜单不一致");
        }
        const set = new Set(ids);
        if (set.size !== df) throw new Error("共现证据含重复论文编号");
        hits.set(word, set);
      }
      result.set(month, hits);
    }
    return result;
  }

  function pairRanking(hits, center, sort) {
    return [...hits.keys()].filter(t => t !== center).map(t => cooccurrencePair(hits, center, t))
      .sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1) || b.common - a.common ||
        (a.neighbor < b.neighbor ? -1 : a.neighbor > b.neighbor ? 1 : 0));
  }

  function pairCsv(base, evidence, sort) {
    const q = base.query;
    const lines = [["month", "scope", "field", "threshold", "limit", "center", "neighbor",
      "center_df", "neighbor_df", "intersection", "union", "center_share", "neighbor_share",
      "jaccard", "dataset_sha256", "e6_run_dir", "tokenizer_version"]];
    for (const [month, hits] of evidence) {
      for (const r of pairRanking(hits, q.term, sort)) {
        lines.push([month, q.scope, q.field, q.threshold, q.limit, r.center, r.neighbor,
          r.centerCount, r.neighborCount, r.common, r.union, r.centerShare, r.neighborShare,
          r.jaccard, base.dataset.sha256, base.snapshot.e6_run_dir, base.snapshot.tokenizer_version]);
      }
    }
    return "\uFEFF" + lines.map(row => row.map(csvEscape).join(",")).join("\r\n") + "\r\n";
  }

  /* ---------- CSV（UTF-8 BOM + CRLF） ---------- */
  function csvEscape(value) {
    const text = value == null ? "" : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }
  function csvNum(value, digits) {
    return value == null || Number.isNaN(Number(value)) ? "" : Number(value).toFixed(digits);
  }
  function buildCsv(response) {
    const r = response || {};
    const q = r.query || {};
    const cmp = r.comparison || {};
    const snap = r.snapshot || {};
    const header = [
      "board", "rank", "term", "scope", "field", "prev_month", "curr_month",
      "prev_total", "curr_total", "prev_df", "curr_df", "prev_per_1000", "curr_per_1000",
      "delta_per_1000", "prev_zero", "threshold", "prev_zero_note",
      "snapshot", "dataset_sha256", "e6_run_dir", "rule_source", "rule_run_dir", "tokenizer_version",
    ];
    const commonTail = [
      snap.snap || "", (r.dataset && r.dataset.sha256) || "", snap.e6_run_dir || "",
      (r.rule && r.rule.source) || "", (r.rule && r.rule.run_dir) || "",
      snap.tokenizer_version || TOKENIZER_VERSION,
    ];
    const lines = [header.join(",")];
    const pushRow = (board, rank, row) => {
      const values = [
        board, String(rank), row.term, q.scope || "", q.field || "",
        q.single ? "" : (q.prev || ""), q.curr || "",
        q.single ? "" : (cmp.prev_total == null ? "" : String(cmp.prev_total)),
        cmp.curr_total == null ? "" : String(cmp.curr_total),
        q.single ? "" : (row.prev_df == null ? "" : String(row.prev_df)),
        q.single ? String(row.df == null ? "" : row.df) : String(row.curr_df == null ? "" : row.curr_df),
        q.single ? "" : csvNum(row.prev_rate, 6),
        csvNum(q.single ? row.rate : row.curr_rate, 6),
        q.single ? "" : csvNum(row.delta, 6),
        q.single ? "" : (row.prev_zero ? "true" : "false"),
        String(q.threshold == null ? THRESHOLD_DEFAULT : q.threshold),
        q.single ? "" : (row.prev_zero ? "上月未出现" : ""),
        ...commonTail,
      ];
      lines.push(values.map(csvEscape).join(","));
    };
    if (cmp.available && cmp.status === "single") {
      (cmp.single_ranking || []).forEach((row, i) => pushRow("single", i + 1, row));
    } else if (cmp.available) {
      (cmp.rising || []).forEach((row, i) => pushRow("rising", i + 1, row));
      (cmp.falling || []).forEach((row, i) => pushRow("falling", i + 1, row));
    }
    return "\ufeff" + lines.join("\r\n") + "\r\n";
  }

  /* ---------- 关键词变化 → 论文探索 / 返回分析 / 来源核验 ---------- */
  function keywordDiscoveryParams(opts) {
    const o = opts || {};
    const bounds = PS.linkage.monthBounds(o.month);
    if (!bounds || o.expect == null) return null;
    const scope = o.scope || SCOPE_ALL;
    const field = o.field === "title" ? "title" : "title_plus_abstract";
    const term = o.term ? normalizeTerm(o.term) : null;
    const phrase = !term && o.phrase ? normalizePhrase(o.phrase) : null;
    if (!term && !phrase) return null;
    const params = {
      date_from: bounds.from, date_to: bounds.to, from: "keywords", month: o.month,
      kw_scope: scope, kw_field: field, expect: String(o.expect),
    };
    if (term) params.term = term; else params.phrase = phrase;
    if (o.range) params.range = o.range;
    if (o.threshold != null && Number(o.threshold) !== THRESHOLD_DEFAULT) params.threshold = String(o.threshold);
    if (o.partial) params.partial = "1";
    Object.assign(params, PS.linkage.snapshotParams(o.snapshot));
    return params;
  }
  function keywordReturnParams(ctx) {
    if (!ctx || ctx.from !== "keywords") return {};
    const params = { view: "keywords" };
    if (ctx.kwScope) params.kw_scope = ctx.kwScope;
    if (ctx.kwField) params.kw_field = ctx.kwField;
    if (ctx.range) params.range = ctx.range;
    if (ctx.threshold != null && Number(ctx.threshold) !== THRESHOLD_DEFAULT) params.threshold = String(ctx.threshold);
    if (ctx.term) params.term = ctx.term;
    else if (ctx.phrase) params.phrase = ctx.phrase;
    params.from = "discovery";
    return params;
  }
  function keywordSourceTarget(ctx) {
    if (!ctx || ctx.from !== "keywords" || !ctx.month) return null;
    const bounds = PS.linkage.monthBounds(ctx.month);
    if (!bounds) return null;
    const scope = ctx.kwScope || SCOPE_ALL;
    const field = ctx.kwField === "title" ? "title" : "title_plus_abstract";
    let category = ""; let genai = false;
    if (scope === KEYWORD_TOPIC) genai = true;
    else if (scope !== SCOPE_ALL) {
      if (!PS.linkage.categoryTopics.includes(scope)) return null;
      category = scope;
    }
    const term = ctx.term ? normalizeTerm(ctx.term) : null;
    const phrase = !term && ctx.phrase ? normalizePhrase(ctx.phrase) : null;
    if (!term && !phrase) return null;
    const membership = {
      q: "", category, date_from: bounds.from, date_to: bounds.to,
      genai_keywords: genai, groups: "", group_mode: "all",
      term: term || "", phrase: phrase || "", kw_field: term ? field : "",
    };
    return { kind: "keywords", month: ctx.month, scope, field, term, phrase, membership };
  }
  function evaluateKeywordSource({ ctx, filters, evidence, meta, target, matches, adjusted, conflictUnflagged, urlExpect }) {
    const payload = evidence && evidence.kind === "keywords" ? evidence.payload : null;
    const cap = (meta && meta.capabilities) || {};
    const metaDatasetSha = (meta && meta.dataset && meta.dataset.sha256) || null;
    const metaE6 = (meta && meta.provenance && meta.provenance.e6) || null;
    let evidenceState = "missing";
    let evidenceLabel = "缺少来源证据";
    let currentExpected = null;
    let currentPartial = null;
    let currentSha = null;
    let currentRun = null;
    if (!payload) {
      evidenceState = "unavailable";
      evidenceLabel = evidence && evidence.error && evidence.error.status === 404
        ? "关键词变化分析数据不可用（旧版静态包或接口缺失）"
        : "关键词变化分析数据不可用";
    } else {
      currentSha = (payload.dataset && payload.dataset.sha256) || null;
      currentRun = (payload.e6 && payload.e6.run_dir) || (payload.snapshot && payload.snapshot.e6_run_dir) || null;
      let state = (payload.e6 && payload.e6.state) || "unverified";
      let label = (payload.e6 && payload.e6.label) || "";
      const snap = payload.snapshot || {};
      const rule = payload.rule || {};
      if (metaDatasetSha && currentSha && metaDatasetSha !== currentSha) {
        state = "unverified"; label = "关键词分析数据与当前数据集摘要不一致";
      }
      if (metaE6 && (metaE6.state !== state || (metaE6.run_dir && currentRun && metaE6.run_dir !== currentRun))) {
        state = "unverified"; label = "关键词分析数据来源与当前 E6 不一致";
      }
      if (state === "verified" && !(rule.source === "e6" && rule.run_dir && rule.run_dir === currentRun && snap.e6_run_dir === currentRun)) {
        state = "unverified"; label = "关键词分析口径与当前 E6 运行不一致";
      }
      if (state === "verified" && snap.tokenizer_version !== TOKENIZER_VERSION) {
        state = "unverified"; label = "关键词分析数据的分词规则版本与当前前端不一致";
      }
      if (state === "verified" && cap.keyword_change !== true) {
        state = "unverified"; label = "当前构建包不支持关键词变化口径";
      }
      if (state === "verified" && target) {
        const lookup = payload.lookup;
        const lookupOk = lookup && lookup.supported !== false
          && ((target.term && lookup.kind === "word" && lookup.term === target.term)
            || (target.phrase && lookup.kind === "phrase" && lookup.phrase === target.phrase));
        if (!lookupOk) {
          evidenceState = "unavailable";
          evidenceLabel = (lookup && lookup.reason) || "当前关键词分析数据未提供该词项的手动查询结果";
        } else {
          const entry = (lookup.series || []).find((item) => item && item.month === target.month);
          if (!entry) {
            evidenceState = "unavailable";
            evidenceLabel = `当前关键词分析数据无 ${target.month}`;
          } else if (entry.denominator == null) {
            evidenceState = "unavailable";
            evidenceLabel = `当前关键词分析数据无法给出 ${target.month} 的分母`;
          } else {
            evidenceState = "verified";
            evidenceLabel = "关键词变化分析来源已核验（E6 同口径）";
            currentExpected = entry.df;
            currentPartial = !!entry.partial;
          }
        }
      } else if (state !== "verified") {
        evidenceState = state;
        evidenceLabel = label || ({ mismatch: "E6 为历史快照", unverified: "来源未核验", unavailable: "来源不可用" }[state] || "来源不可用");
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
      target, matches: !!matches, adjusted: !!adjusted, conflictUnflagged: !!conflictUnflagged,
      evidenceState, evidenceLabel, sourceKind: "keywords",
      currentExpected, expectedError: null,
      currentPartial, currentSha, currentRun,
      snapshotStatus, urlExpect,
      oldExpectDiffers, oldPartialDiffers,
    };
  }

  PS.keywordChange = {
    TOKENIZER_VERSION,
    MIN_TERM_LENGTH,
    MAX_TERM_LENGTH,
    TERM_ERROR,
    STOPWORDS,
    FIELD_LABELS,
    THRESHOLD_OPTIONS,
    THRESHOLD_DEFAULT,
    DEFAULT_LIMIT,
    MAX_LIMIT,
    SCOPE_ALL,
    KEYWORD_TOPIC,
    tokenizeText,
    normalizeTerm,
    normalizePhrase,
    monthLabel,
    monthShort,
    fmtRate,
    signedRate,
    signedInt,
    fieldLabel,
    scopeDef,
    scopeLabel,
    scopeKind,
    pairRow,
    lookupFromSeries,
    evolution,
    resolveQuery,
    comparisonFromDoc,
    lookupFromDoc,
    phrasesFromDoc,
    buildStaticResponse,
    validateEncodedHit,
    hitTester,
    cooccurrenceSets,
    cooccurrencePair,
    pairCandidates,
    staticPairHits,
    pairEvidence,
    pairRanking,
    pairCsv,
    csvEscape,
    buildCsv,
    keywordDiscoveryParams,
    keywordReturnParams,
    keywordSourceTarget,
    evaluateKeywordSource,
  };
})();
