/* PaperScope · 主题构成与交叉分析口径（Phase 2B-1，原生 JS，无外部依赖）。
 * 所有数字来自 /api/analysis/topic-cross（动态）或 bundle.topic_cross（静态构建期），
 * 不在前端硬编码任何验收样例数字；计数解析/部分月判定复用 format.js 的 PS.caliber。
 * 提供可独立测试的纯函数：比较范围选择（默认最近两个连续完整且分母有效的发布月；
 * 不足时单月矩阵）、主题构成统计与洞察句（舍入前比较变化）、交叉矩阵（共同命中篇数
 * 与 Jaccard 交并比，空并集为未知）、侧栏详情、UTF-8 BOM CSV（含覆盖说明与来源标识）。
 */
(function () {
  "use strict";
  const PS = window.PS;

  const FALLBACK_LABELS = {
    "cs.LG": "机器学习", "cs.CL": "计算语言学", "cs.AI": "人工智能", "cs.CV": "计算机视觉",
    genai_keywords: "生成式 AI 关键词",
  };
  const ABBR = { "cs.LG": "LG", "cs.CL": "CL", "cs.AI": "AI", "cs.CV": "CV", genai_keywords: "Gen" };
  const DEFAULT_GROUPS = ["cs.LG", "cs.CL", "cs.AI", "cs.CV", "genai_keywords"];
  const KEYWORD_TOPIC = "genai_keywords";

  function labelOf(key) {
    if (typeof PS.topicLabel === "function") {
      const v = PS.topicLabel(key);
      if (v && v !== key) return v;
    }
    return FALLBACK_LABELS[key] || key;
  }
  function abbrOf(key) { return ABBR[key] || key; }
  function kindOf(key) { return key === KEYWORD_TOPIC ? "keywords" : "category"; }
  function fullName(key) {
    return kindOf(key) === "keywords"
      ? `${labelOf(key)}（${key}，E6 关键词组）`
      : `${labelOf(key)}（${key}）`;
  }
  function groupDefs(payload) {
    const groups = (payload && Array.isArray(payload.groups) && payload.groups.length) ? payload.groups : DEFAULT_GROUPS;
    return groups.map((key) => ({ key, label: labelOf(key), abbr: abbrOf(key), kind: kindOf(key) }));
  }
  function count(value) {
    return PS.parseCount(value);
  }
  function fmtNum(v) {
    return v == null ? "暂无数据" : PS.fmtNum(v);
  }
  function pctText(countValue, denominator, digits = 1) {
    if (countValue == null || denominator == null || Number(denominator) <= 0) return "暂无数据";
    return (Number(countValue) / Number(denominator) * 100).toFixed(digits) + "%";
  }
  function jaccardText(pair) {
    if (!pair || pair.jaccard == null) return "暂无数据";
    return (Number(pair.jaccard) * 100).toFixed(1) + "%";
  }
  function signed(n) {
    if (n == null || Number.isNaN(Number(n))) return "—";
    const v = Number(n);
    return (v > 0 ? "+" : "") + PS.fmtNum(v);
  }
  function deltaPhrase(n) {
    if (n == null || Number.isNaN(Number(n))) return "暂无数据";
    if (n > 0) return `增加 ${PS.fmtNum(n)} 篇`;
    if (n < 0) return `减少 ${PS.fmtNum(-n)} 篇`;
    return `持平（${PS.fmtNum(0)} 篇）`;
  }
  function signedPP(diff) {
    if (diff == null) return "暂无数据";
    const v = Math.round(diff * 1000) / 1000;
    return (v > 0 ? "+" : "") + v.toFixed(3) + " 个百分点";
  }

  function nextMonth(a, b) {
    const pa = String(a).split("-").map(Number);
    const pb = String(b).split("-").map(Number);
    if (!pa[0] || !pb[0]) return false;
    const d = new Date(Date.UTC(pa[0], pa[1], 1));
    return d.getUTCFullYear() === pb[0] && d.getUTCMonth() + 1 === pb[1];
  }
  function monthLabel(m) {
    if (!m) return "—";
    return `${String(m).slice(0, 4)} 年 ${Number(String(m).slice(5, 7))} 月`;
  }
  function monthShort(m) { return `${Number(String(m).slice(5, 7))} 月`; }

  /** 月份索引、部分月判定（复用 PS.caliber.computePartialPeriods）与比较范围选项。 */
  function comparisonState(payload) {
    const entries = (payload && Array.isArray(payload.months)) ? payload.months.slice().sort((x, y) => String(x.month).localeCompare(String(y.month))) : [];
    const months = entries.map((m) => m.month);
    const byMonth = new Map(entries.map((m) => [m.month, m]));
    // 3.0.1 覆盖审计：payload.periods 与 keyword_change 同源（coverage.build_periods）；
    // 旧包无 periods 时保留按首尾时间窗口计算的旧行为（覆盖未核实）。
    if (payload && payload.periods && Array.isArray(payload.periods.months) && payload.periods.months.length) {
      const periods = payload.periods;
      const pBy = new Map(periods.months.map((m) => [m.month, m]));
      const partial = {}; const coverage = {}; const valid = []; const excluded = [];
      for (const m of months) {
        const entry = byMonth.get(m);
        const pm = pBy.get(m);
        const all = entry ? count(entry.all) : null;
        const info = pm || { partial: true, coverage: "覆盖未核实（缺该月覆盖记录）", included: false, reason: "coverage" };
        const isPartial = !!info.partial;
        partial[m] = isPartial;
        coverage[m] = { text: String(info.coverage || ""), partial: isPartial, known: !!pm };
        if (!info.included) {
          excluded.push({ month: m, reason: info.reason || (isPartial ? "partial" : "zero"), coverage: coverage[m].text });
        } else if (all == null || all <= 0) {
          excluded.push({ month: m, reason: "zero", coverage: coverage[m].text });
        } else {
          valid.push({ month: m, all });
        }
      }
      const options = (Array.isArray(periods.pairs) ? periods.pairs : []).map((p) => ({ prev: p.prev, curr: p.curr, value: p.value }));
      const singleMonth = periods.single_month || null;
      const singlePartial = !!periods.single_partial;
      const partialInfo = {
        partial, coverage,
        note: periods.partial_note || "",
        unknown: false,
        verified: !!periods.verified,
        source: periods.source || "unverified",
      };
      const coverageNote = String(periods.coverage_note || "");
      const singleNote = String(periods.single_note || "");
      return {
        entries, months, byMonth, partialInfo, valid, excluded, options,
        defaultRange: options.length ? options[options.length - 1] : null,
        singleMonth, singlePartial, coverageNote, singleNote,
        defaultOption: options.length ? options[options.length - 1] : (singleMonth ? { prev: null, curr: singleMonth, value: singleMonth } : null),
        verified: !!periods.verified,
      };
    }
    const partialInfo = PS.caliber.computePartialPeriods(months, payload ? payload.data_window : null, "month");
    const valid = [];
    const excluded = [];
    for (const m of months) {
      const entry = byMonth.get(m);
      const all = entry ? count(entry.all) : null;
      if (partialInfo.partial[m]) {
        excluded.push({ month: m, reason: "partial", coverage: partialInfo.coverage[m] ? partialInfo.coverage[m].text : "" });
      } else if (all == null || all <= 0) {
        excluded.push({ month: m, reason: "zero", coverage: partialInfo.coverage[m] ? partialInfo.coverage[m].text : "" });
      } else {
        valid.push({ month: m, all });
      }
    }
    const options = [];
    for (let i = 1; i < valid.length; i++) {
      const prev = valid[i - 1].month;
      const curr = valid[i].month;
      if (nextMonth(prev, curr)) options.push({ prev, curr, value: `${prev}..${curr}` });
    }
    let singleMonth = null;
    let singlePartial = false;
    if (!options.length) {
      if (valid.length) singleMonth = valid[valid.length - 1].month;
      else {
        for (let i = months.length - 1; i >= 0; i--) {
          const entry = byMonth.get(months[i]);
          if (entry && count(entry.all) > 0) { singleMonth = months[i]; singlePartial = !!partialInfo.partial[months[i]]; break; }
        }
      }
    }
    const partialExcluded = excluded.filter((e) => e.reason === "partial");
    const zeroExcluded = excluded.filter((e) => e.reason === "zero");
    const noteBits = [];
    if (partialExcluded.length) {
      noteBits.push(`${partialExcluded.map((e) => `${monthLabel(e.month)}${e.coverage ? `（${e.coverage}）` : ""}`).join("、")}只覆盖部分日期，未纳入比较`);
    }
    if (zeroExcluded.length) {
      noteBits.push(`${zeroExcluded.map((e) => monthLabel(e.month)).join("、")}分母为 0，未纳入比较`);
    }
    const coverageNote = noteBits.length ? `${noteBits.join("；")}。` : "各发布月均覆盖完整自然月并具有有效分母。";
    const singleNote = options.length
      ? ""
      : (singleMonth
        ? `连续有效月不足，展示单月矩阵（${monthLabel(singleMonth)}${singlePartial ? "，部分月" : ""}）；不计算月度差值与上月对比。`
        : "没有可用的发布月数据，无法生成主题交叉矩阵。");
    return {
      entries, months, byMonth, partialInfo, valid, excluded, options,
      defaultRange: options.length ? options[options.length - 1] : null,
      singleMonth, singlePartial, coverageNote, singleNote,
      defaultOption: options.length ? options[options.length - 1] : (singleMonth ? { prev: null, curr: singleMonth, value: singleMonth } : null),
      verified: false,
    };
  }

  /** 解析 URL range 参数：`YYYY-MM..YYYY-MM` 或 `YYYY-MM`；返回对应选项或默认（fallback=true）。 */
  function resolveRange(state, rangeParam) {
    const raw = String(rangeParam || "").trim();
    if (state.options.length) {
      if (raw) {
        const m = state.options.find((o) => o.value === raw);
        if (m) return { prev: m.prev, curr: m.curr, single: false, value: m.value, matched: true, fallback: false };
        return { prev: state.defaultRange.prev, curr: state.defaultRange.curr, single: false, value: state.defaultRange.value, matched: false, fallback: true };
      }
      return { prev: state.defaultRange.prev, curr: state.defaultRange.curr, single: false, value: state.defaultRange.value, matched: true, fallback: false };
    }
    if (state.singleMonth) {
      const value = state.singleMonth;
      const ok = !raw || raw === value;
      return { prev: null, curr: value, single: true, value, matched: ok, fallback: !!raw && !ok };
    }
    return { prev: null, curr: null, single: true, value: "", matched: !raw, fallback: !!raw };
  }

  function defaultTopic(payload, groups) {
    const list = groups || (payload && payload.groups) || DEFAULT_GROUPS;
    return list.includes("cs.CV") ? "cs.CV" : (list[0] || null);
  }
  function orderIndex(key, groups) {
    const list = groups || DEFAULT_GROUPS;
    const i = list.indexOf(key);
    return i < 0 ? 999 : i;
  }
  function canonicalPair(a, b, groups) {
    const list = groups || DEFAULT_GROUPS;
    if (a === b) return [a, a];
    return orderIndex(a, list) <= orderIndex(b, list) ? [a, b] : [b, a];
  }
  function cellKey(a, b, groups) {
    const pair = canonicalPair(a, b, groups);
    return `${pair[0]}~${pair[1]}`;
  }
  function parseCellParam(value, groups) {
    const list = groups || DEFAULT_GROUPS;
    const parts = String(value || "").split("~");
    if (parts.length !== 2) return null;
    if (!parts.every((k) => list.includes(k))) return null;
    const pair = canonicalPair(parts[0], parts[1], list);
    return { a: pair[0], b: pair[1], key: `${pair[0]}~${pair[1]}` };
  }
  /** 默认选中单元格（与原型一致：当前主题与 人工智能/计算机视觉 中另一个配对）。 */
  function defaultCell(topic, groups) {
    const list = groups || DEFAULT_GROUPS;
    let other = topic === "cs.AI" ? "cs.CV" : "cs.AI";
    if (!list.includes(other) || other === topic) {
      other = list.find((k) => k !== topic) || topic;
    }
    const pair = canonicalPair(topic, other, list);
    return { a: pair[0], b: pair[1], key: `${pair[0]}~${pair[1]}` };
  }

  /** 某月某两组的交叉统计（优先使用服务端 pairs；缺失时由 combos 兜底计算）。 */
  function pairFor(entry, a, b, groups) {
    if (!entry) return null;
    const list = groups || DEFAULT_GROUPS;
    const pair = canonicalPair(a, b, list);
    const [first, second] = pair;
    if (Array.isArray(entry.pairs)) {
      const hit = entry.pairs.find((p) => (p.a === first && p.b === second) || (p.a === second && p.b === first));
      if (hit) return hit;
    }
    const i = list.indexOf(first);
    const j = list.indexOf(second);
    if (i < 0 || j < 0) return null;
    const combos = entry.combos || {};
    const groupA = entry.groups ? count(entry.groups[first]) : null;
    const groupB = entry.groups ? count(entry.groups[second]) : null;
    if (i === j) {
      const g = groupA == null ? null : groupA;
      return { a: first, b: first, both: g, union: g, jaccard: g != null && g > 0 ? 1 : null, share_a: g != null && g > 0 ? 1 : null, share_b: g != null && g > 0 ? 1 : null };
    }
    let both = 0;
    let seenAny = false;
    for (const [maskKey, raw] of Object.entries(combos)) {
      const c = count(raw);
      if (c == null) continue;
      seenAny = true;
      const mask = Number(maskKey);
      if (((mask >> i) & 1) && ((mask >> j) & 1)) both += c;
    }
    if (!seenAny && groupA == null && groupB == null) return null;
    const union = (groupA || 0) + (groupB || 0) - both;
    const ratio = (x, d) => (d > 0 ? Math.round((x / d) * 1e6) / 1e6 : null);
    return {
      a: first, b: second, both: seenAny ? both : null, union,
      jaccard: ratio(both, union), share_a: ratio(both, groupA || 0), share_b: ratio(both, groupB || 0),
    };
  }

  function groupCount(entry, key) {
    if (!entry || !entry.groups) return null;
    return count(entry.groups[key]);
  }
  function onlyCount(entry, key) {
    if (!entry || !entry.only) return null;
    return count(entry.only[key]);
  }
  function multiCount(entry, key) {
    if (!entry || !entry.multi) return null;
    return count(entry.multi[key]);
  }

  /** 主题构成：两期数值、篇数差、比例（占该组合计 / 占当月样本）与百分点差（未舍入）。 */
  function compositionStats(prevEntry, currEntry, topic, currMonth, prevMonth) {
    function side(entry) {
      const total = groupCount(entry, topic);
      const only = onlyCount(entry, topic);
      const multi = multiCount(entry, topic);
      const all = entry ? count(entry.all) : null;
      const onlyShare = total != null && total > 0 && only != null ? only / total : null;
      const multiShare = total != null && total > 0 && multi != null ? multi / total : null;
      const sampleShare = all != null && all > 0 && total != null ? total / all : null;
      return { total, only, multi, all, onlyShare, multiShare, sampleShare };
    }
    const prev = side(prevEntry);
    const curr = side(currEntry);
    const diff = (x, y) => (x == null || y == null ? null : y - x);
    const pp = (x, y) => (x == null || y == null ? null : (y - x) * 100);
    return {
      topic, label: labelOf(topic), prevMonth, currMonth,
      hasPrev: !!prevEntry, prev, curr,
      diffs: { total: diff(prev.total, curr.total), only: diff(prev.only, curr.only), multi: diff(prev.multi, curr.multi) },
      pp: {
        onlyShare: pp(prev.onlyShare, curr.onlyShare),
        multiShare: pp(prev.multiShare, curr.multiShare),
        sampleShare: pp(prev.sampleShare, curr.sampleShare),
      },
    };
  }
  function pct3(x) { return (x * 100).toFixed(3) + "%"; }
  /** 洞察句：由真实值生成；在舍入前比较变化，避免「从 41.1% 升至 41.1%」。 */
  function insightText(comp) {
    const label = comp.label;
    const curr = comp.curr;
    if (!comp.hasPrev || !comp.prevMonth) {
      if (curr.total == null) return `${label}：当前月份暂无数据。`;
      if (curr.total === 0) return `${label}（${monthLabel(comp.currMonth)}）暂无命中（分母为 0，占比暂无数据）。`;
      return `${label}（${monthLabel(comp.currMonth)}）命中 ${PS.fmtNum(curr.total)} 篇；单月视图不计算变化。`;
    }
    if (curr.total == null || comp.prev.total == null) return `${label}：两期数据不足，暂无数据。`;
    let text = `${label}论文${deltaPhrase(comp.diffs.total)}。`;
    if (comp.prev.only != null && curr.only != null && comp.prev.multi != null && curr.multi != null) {
      text += `其中，只命中该组的论文${deltaPhrase(comp.diffs.only)}，同时命中其他组的论文${deltaPhrase(comp.diffs.multi)}。`;
    }
    if (comp.prev.total === 0 && curr.total === 0) {
      text += "该组两个月均无命中（分母为 0），占比暂无数据。";
      return text;
    }
    if (comp.prev.total === 0 || curr.total === 0) {
      text += "其中一个月该组无命中（分母为 0），比例变化暂无数据。";
      return text;
    }
    if (comp.prev.multi == null || curr.multi == null) return text;
    // 舍入前比较：交叉相乘判断精确相等，再比较一位小数字符串
    const prevExact = comp.prev.multi * curr.total;
    const currExact = curr.multi * comp.prev.total;
    const a = comp.prev.multiShare;
    const b = curr.multiShare;
    const a1 = (a * 100).toFixed(1);
    const b1 = (b * 100).toFixed(1);
    const deltaPP = (b - a) * 100;
    if (prevExact === currExact) {
      text += `两个月同时命中其他组的比例均为 ${a1}%。`;
    } else if (a1 === b1) {
      text += `两个月同时命中其他组的比例均约为 ${a1}%（按未舍入值：${pct3(a)} → ${pct3(b)}，${deltaPP > 0 ? "上升" : "下降"} ${Math.abs(deltaPP).toFixed(3)} 个百分点）。`;
    } else {
      text += `后者占该组的比例从 ${a1}% ${b > a ? "升至" : "降至"} ${b1}%（${signedPP(deltaPP)}）。`;
    }
    return text;
  }

  /** 交叉矩阵模型：5×5（或 N×N）单元格值、强度 q 与可访问文字。 */
  function matrixModel(entry, metric, groups) {
    const list = groups || DEFAULT_GROUPS;
    const mode = metric === "jaccard" ? "jaccard" : "count";
    const cells = [];
    let maxCount = 0;
    for (let i = 0; i < list.length; i++) {
      const g = groupCount(entry, list[i]);
      if (g != null && g > maxCount) maxCount = g;
    }
    let maxBoth = 0;
    for (let i = 0; i < list.length; i++) {
      for (let j = 0; j < list.length; j++) {
        const pair = pairFor(entry, list[i], list[j], list);
        if (pair && pair.both != null && pair.both > maxBoth) maxBoth = pair.both;
      }
    }
    for (let i = 0; i < list.length; i++) {
      for (let j = 0; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        const pair = pairFor(entry, a, b, list);
        const both = pair ? pair.both : null;
        const jac = pair ? pair.jaccard : null;
        const q = mode === "jaccard"
          ? (jac != null ? Math.max(0, Math.min(1, jac)) : 0)
          : (both != null && maxBoth > 0 ? Math.max(0, Math.min(1, both / maxBoth)) : 0);
        const valueText = mode === "jaccard" ? (jac != null ? (jac * 100).toFixed(1) + "%" : "—") : (both == null ? "—" : PS.fmtNum(both));
        cells.push({ i, j, a, b, both, jaccard: jac, union: pair ? pair.union : null, shareA: pair ? pair.share_a : null, shareB: pair ? pair.share_b : null, q, valueText, isDiagonal: i === j });
      }
    }
    return { metric: mode, groups: list, cells, maxCount, maxBoth };
  }

  /** 侧栏详情：本月/前月/两组规模/交集/并集/占各组比例/Jaccard。 */
  function pairDetail(prevEntry, currEntry, a, b, groups, prevMonth, currMonth) {
    const list = groups || DEFAULT_GROUPS;
    const pairCurr = pairFor(currEntry, a, b, list);
    const pairPrev = pairFor(prevEntry, a, b, list);
    const isDiagonal = a === b;
    const both = pairCurr ? pairCurr.both : null;
    const prevBoth = pairPrev ? pairPrev.both : null;
    const aTotal = groupCount(currEntry, a);
    const bTotal = groupCount(currEntry, b);
    const prevATotal = groupCount(prevEntry, a);
    const prevBTotal = groupCount(prevEntry, b);
    const diff = both == null || prevBoth == null ? null : both - prevBoth;
    // pairFor 返回规范化顺序（canonical a≤b）；按调用方请求的 (a, b) 映射占各组比例
    const pickShares = (pair) => {
      if (!pair) return { a: null, b: null };
      const direct = pair.a === pair.b || pair.a === a;
      return direct ? { a: pair.share_a, b: pair.share_b } : { a: pair.share_b, b: pair.share_a };
    };
    const currShares = pickShares(pairCurr);
    const prevShares = pickShares(pairPrev);
    const shareA = currShares.a;
    const shareB = currShares.b;
    const prevShareA = prevShares.a;
    const prevShareB = prevShares.b;
    return {
      a, b, isDiagonal, prevMonth, currMonth,
      aLabel: labelOf(a), bLabel: labelOf(b),
      both, prevBoth, diff,
      jaccard: pairCurr ? pairCurr.jaccard : null,
      prevJaccard: pairPrev ? pairPrev.jaccard : null,
      union: pairCurr ? pairCurr.union : null,
      prevUnion: pairPrev ? pairPrev.union : null,
      aTotal, bTotal, prevATotal, prevBTotal,
      shareA, shareB, prevShareA, prevShareB,
      pairCurr, pairPrev,
    };
  }

  function csvEscape(value) {
    const text = value == null ? "" : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }
  /** UTF-8 BOM CSV：全部月份 × 所有无序组对（含对角线）；含分母、交集、并集、比例、覆盖说明与来源标识。 */
  function buildCsv(payload) {
    const groups = (payload && Array.isArray(payload.groups) && payload.groups.length) ? payload.groups : DEFAULT_GROUPS;
    const state = comparisonState(payload);
    const header = [
      "month", "partial_month", "coverage", "a_code", "a_label", "b_code", "b_label",
      "month_all", "group_a_total", "group_b_total", "intersection", "union",
      "jaccard", "share_of_a", "share_of_b",
      "snapshot", "dataset_sha256", "e6_run_dir", "rule_source", "rule_run_dir",
    ];
    const snap = (payload && payload.snapshot) || {};
    const rule = (payload && payload.rule) || {};
    const ratioText = (v) => (v == null ? "" : Number(v).toFixed(6));
    const lines = [header.join(",")];
    for (const entry of state.entries) {
      const month = entry.month;
      const partial = state.partialInfo.partial[month] ? "true" : "false";
      const coverage = state.partialInfo.coverage[month] ? state.partialInfo.coverage[month].text : "";
      const monthAll = count(entry.all);
      for (let i = 0; i < groups.length; i++) {
        for (let j = i; j < groups.length; j++) {
          const a = groups[i];
          const b = groups[j];
          const pair = pairFor(entry, a, b, groups);
          const row = [
            month, partial, coverage, a, labelOf(a), b, labelOf(b),
            monthAll == null ? "" : String(monthAll),
            groupCount(entry, a) == null ? "" : String(groupCount(entry, a)),
            groupCount(entry, b) == null ? "" : String(groupCount(entry, b)),
            pair && pair.both != null ? String(pair.both) : "",
            pair && pair.union != null ? String(pair.union) : "",
            pair ? ratioText(pair.jaccard) : "",
            pair ? ratioText(pair.share_a) : "",
            pair ? ratioText(pair.share_b) : "",
            snap.snap || "", (payload && payload.dataset && payload.dataset.sha256) || "",
            snap.e6_run_dir || "", rule.source || "", rule.run_dir || "",
          ];
          lines.push(row.map(csvEscape).join(","));
        }
      }
    }
    return "\ufeff" + lines.join("\r\n") + "\r\n";
  }

  // 每月遍历 32 个互斥组合。按载荷中的位序读取四类，关键词位不参与归类。
  // 单类、多类、四类之外合计必须等于当月去重篇数。时间与空间均为 O(月数)。
  function river(payload) {
    const { groups, months, periods } = payload;
    const categories = DEFAULT_GROUPS.filter(key => key !== KEYWORD_TOPIC);
    const invalid = { rows: [], windows: [], error: "分类或月份数据不完整，无法核对主题构成。" };
    if (!Array.isArray(groups) || groups.length !== DEFAULT_GROUPS.length
        || !DEFAULT_GROUPS.every(key => groups.includes(key)) || !Array.isArray(months)) return invalid;
    const bits = categories.map(key => 1 << groups.indexOf(key));
    const labels = [...categories.map(key => "仅 " + labelOf(key)), "多分类", "四类之外"];
    const audit = new Map((periods?.months || []).map(m => [m.month, m]));
    const rows = [];
    for (const { month, combos, all } of months) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month <= (rows.at(-1)?.month || "")) return invalid;
      const counts = labels.map(() => 0);
      const exact = Array(16).fill(0);
      const info = audit.get(month);
      let valid = Number.isSafeInteger(all) && all > 0 && Object.keys(combos || {}).length === 32
        && (!info || info.all === all);
      for (let mask = 0; valid && mask < 32; mask++) {
        const n = combos[mask];
        if (!Number.isSafeInteger(n) || n < 0) { valid = false; break; }
        const hits = bits.filter(bit => mask & bit);
        // 合并关键词位，按固定四分类位序归一化，即使载荷中的组顺序发生变化。
        const code = bits.reduce((v, bit, i) => mask & bit ? v | (1 << i) : v, 0);
        exact[code] += n;
        counts[hits.length === 0 ? 5 : hits.length > 1 ? 4 : bits.indexOf(hits[0])] += n;
      }
      valid = valid && counts.reduce((sum, n) => sum + n, 0) === all;
      rows.push({ month, all, counts: valid ? counts : null, exact: valid ? exact : null,
        coverage: periods?.verified && info ? info.coverage : "覆盖未核实" });
    }
    // 将多分类篇数作为当月命中数，沿用 P5 的分母、序列及连续月对校验。
    const windows = [];
    if (periods?.months?.length) {
      const timeline = { ...periods, months: periods.months.map(m => ({ ...m, totals: { all: m.all } })) };
      const series = rows.map(r => ({ month: r.month, denominator: r.all,
        df: r.counts?.[4], partial: audit.get(r.month)?.partial }));
      const scan = PS.keywordChange.evolution(timeline, series, "all");
      const byMonth = new Map(rows.map(r => [r.month, r]));
      for (const run of scan.windows) windows.push(run.map(r => byMonth.get(r.month)));
    }
    return { labels, rows, windows };
  }

  PS.topicCross = {
    river,
    DEFAULT_GROUPS, KEYWORD_TOPIC,
    labelOf, abbrOf, kindOf, fullName, groupDefs,
    count, fmtNum, pctText, jaccardText, signed, signedPP, deltaPhrase,
    monthLabel, monthShort, nextMonth,
    comparisonState, resolveRange,
    defaultTopic, defaultCell, canonicalPair, cellKey, parseCellParam,
    pairFor, groupCount, onlyCount, multiCount,
    compositionStats, insightText,
    matrixModel, pairDetail,
    buildCsv, csvEscape,
  };
})();
