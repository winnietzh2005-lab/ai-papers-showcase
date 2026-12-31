/* PaperScope · Overview 研究总览（首页；Phase 1.1 修订）。
 *
 * 数据来源：/api/meta、/api/overview/summary、/api/analysis/e6（404 时降级为不可用）。
 * - 月度表按 (month, topic) 读取（PS.caliber.parseSeries），缺失/非法值不补 0；
 * - 计数解析、首尾部分期判定、跨年标签与科研分析共用 format.js 的同一套函数；
 * - 增量证据分层展示（PS.incrementalState）：只有 verified 才展示当前净新增；
 *   count_only（计数一致、文件未核验）显示「待核验」并保留历史批次记录说明；
 *   mismatch / not_linked / unavailable 断开对应连线并隐藏当前净新增；
 * - 每段连线只依据本段证据（E1→E2、E2→增量基线、增量→当前数据集）；
 * - 所有统计数字均来自接口/真实运行产物，前端不硬编码任何验收样例数字。
 */
(function () {
  "use strict";
  const PS = window.PS;
  const { esc, fmtNum, fmtShare, shortDate, parseCount } = PS;
  const {
    parseSeries, cell, computePartialPeriods, isMultiYear, periodAxisLabel, periodFullLabel,
  } = PS.caliber;

  function fmtCell(v) {
    return v == null ? `<span class="muted">暂无数据</span>` : fmtNum(v);
  }

  /* ---------- 相邻月份比较（最近两个相邻、非边界残月、有可用分母的月份） ---------- */
  function nextMonth(a, b) {
    const pa = a.split("-").map(Number);
    const pb = b.split("-").map(Number);
    if (!pa[0] || !pb[0]) return false;
    const d = new Date(Date.UTC(pa[0], pa[1], 1)); // a 的月份 + 1
    return d.getUTCFullYear() === pb[0] && d.getUTCMonth() + 1 === pb[1];
  }
  function findComparison(months, parsed, topicKey, partial, coverageVerified = false) {
    const valid = [];
    months.forEach((m, i) => {
      const all = cell(parsed, m, "all");
      const val = cell(parsed, m, topicKey);
      if (!partial[m] && all != null && all > 0 && val != null) valid.push({ m, i, all, val });
    });
    for (let i = valid.length - 1; i > 0; i--) {
      const b = valid[i];
      const a = valid[i - 1];
      if (b.i === a.i + 1 && nextMonth(a.m, b.m)) return { a, b };
    }
    return null;
  }
  function monthShort(m) { return `${Number(m.slice(5, 7))} 月`; }

  function insightHtml(pair, topicKey, coverageVerified = false) {
    if (!pair) {
      return `<span class="insight-icon" aria-hidden="true">${PS.icon("info", 16)}</span><span class="muted">${coverageVerified ? "覆盖审计：无同时满足渠道完整覆盖、自然月完整与日期口径一致的相邻月份，已停用比较。" : "最近两个相邻且非边界残月、具有可用分母的月份数据不足，已停用比较。"}</span>`;
    }
    const a = pair.a;
    const b = pair.b;
    const name = topicKey === "genai_keywords"
      ? "匹配<b>生成式 AI 关键词</b>的"
      : `<b>${esc(PS.topicLabel(topicKey))}</b>`;
    const diff = b.val - a.val;
    const aShare = a.val / a.all * 100;
    const bShare = b.val / b.all * 100;
    let countText;
    if (diff > 0) countText = `增加 <b>${fmtNum(diff)}</b> 篇`;
    else if (diff < 0) countText = `减少 <b>${fmtNum(-diff)}</b> 篇`;
    else countText = `持平（<b>${fmtNum(b.val)}</b> 篇）`;
    const shareText = bShare > aShare
      ? `升至 <b>${bShare.toFixed(1)}%</b>`
      : bShare < aShare
        ? `降至 <b>${bShare.toFixed(1)}%</b>`
        : `持平于 <b>${bShare.toFixed(1)}%</b>`;
    return `<span class="insight-icon" aria-hidden="true">${PS.icon("spark", 16)}</span><span>${monthShort(a.m)} 至 ${monthShort(b.m)}，样本中${name}论文${countText}，占比从 ${aShare.toFixed(1)}% ${shareText}。</span>`;
  }

  /* ---------- 月度 CSV（UTF-8 BOM；month, partial_month, all + 5 主题列） ---------- */
  function exportMonthlyCsv(months, parsed, partial) {
    const topics = PS.TOPIC_ORDER;
    const lines = [["month", "partial_month", "all", ...topics].join(",")];
    for (const m of months) {
      const all = cell(parsed, m, "all");
      const topicCells = topics.map((t) => {
        const v = cell(parsed, m, t);
        return v == null ? "" : String(v);
      });
      lines.push([m, partial[m] ? "true" : "false", all == null ? "" : String(all), ...topicCells].join(","));
    }
    const csv = "\ufeff" + lines.join("\r\n") + "\r\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "PaperScope-E6-monthly.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ---------- 轴上限：随新数据调整 ---------- */
  function niceMax(values, floor) {
    const nums = values.filter((v) => v != null && Number.isFinite(v));
    const peak = nums.length ? Math.max.apply(null, nums) : 0;
    const target = Math.max(floor || 0, peak * 1.2);
    if (target <= 0) return floor || 10;
    const pow = Math.pow(10, Math.floor(Math.log10(target)));
    const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
    for (const s of steps) {
      const cand = s * pow;
      if (cand >= target) return Math.ceil(cand);
    }
    return Math.ceil(10 * pow);
  }

  /* ---------- 数据处理链路：每段连线只依据本段证据 ---------- */
  function conn(state, text) {
    const marks = { ok: "✓ 通过", bad: "✗ 断开", na: "— 未衔接", warn: "! 未核验" };
    const aria = { ok: "链接通过", bad: "链接断开", na: "未建立衔接", warn: "计数一致，文件未核验" };
    return `<span class="arrow link-${state}" role="separator" aria-label="${esc(text)}：${aria[state] || ""}"><span class="arrow-text">${esc(text)}</span><span class="arrow-mark">${marks[state] || "—"}</span></span>`;
  }
  function stateOf(ok) { return ok === true ? "ok" : ok === false ? "bad" : "na"; }

  function buildChain(summary) {
    if (!summary) {
      return `<section class="card chain" aria-labelledby="ov-chain-title">
        <div class="card-title-row">
          <div><h2 id="ov-chain-title">数据处理过程</h2><p class="card-sub">E1 采集 → E2 去重 → 增量合并 → 正式数据集</p></div>
          <a class="link" href="#/governance">查看数据治理 →</a>
        </div>
        <div class="note neutral" style="margin-bottom:0">未取得数据处理链路摘要（旧版静态构建包或摘要接口不可用），无法展示 E1、E2 摘要与增量明细。<a href="#/experiments">前往实验中心</a> 查看已有实验记录。</div>
      </section>`;
    }
    const e1 = summary.e1;
    const e2 = summary.e2;
    const ids = summary.identities || {};
    const inc = PS.incrementalState(summary.incremental);
    const counts = inc.counts;
    const total = summary.dataset ? summary.dataset.record_count : null;
    const node = (label, value, sub, accent) => `<div class="flow-node">
      <small>${esc(label)}</small>
      <strong${accent ? ` class="accent"` : ""}>${value}</strong>
      ${sub ? `<span class="flow-sub">${sub}</span>` : ""}
    </div>`;
    const parts = [];

    /* 1) E1 原始采集 */
    if (e1) {
      const sub = [
        e1.queries_total != null ? `${fmtNum(e1.queries_total)} 个查询` : null,
        e1.run_dir ? `运行 <code>${esc(e1.run_dir)}</code>` : null,
      ].filter(Boolean).join(" · ");
      parts.push(node("原始采集 · E1", fmtNum(e1.records_written_total), sub));
    } else {
      parts.push(node("原始采集 · E1", "—", "未发现 E1 运行产物"));
    }

    /* 2) 连线 A：E1 产出 → E2 输入（只依据 e1_e2_input） */
    const aOk = ids.e1_e2_input === undefined ? null : ids.e1_e2_input;
    if (!e1 || !e2) parts.push(conn("na", "E1→E2：数据不足"));
    else if (aOk === true) parts.push(conn("ok", `E1 产出 = E2 输入（${fmtNum(e1.records_written_total)}）`));
    else if (aOk === false) parts.push(conn("bad", `E1 产出 ${fmtNum(e1.records_written_total)} ≠ E2 输入 ${fmtNum(e2.input_records)} · 断开`));
    else parts.push(conn("na", "E1→E2：计数未知"));

    /* 3) E2 去重后 */
    if (e2) {
      const bits = [];
      if (e2.input_records != null) bits.push(`输入 ${fmtNum(e2.input_records)}`);
      if (e2.valid_records != null) bits.push(`有效 ${fmtNum(e2.valid_records)}`);
      if (e2.duplicate_records != null) bits.push(`重复 ${fmtNum(e2.duplicate_records)}`);
      let sub = bits.join(" · ") || "计数未知";
      if (aOk === false) sub += " · 与 E1 产出冲突（已断开）";
      parts.push(node("去重后 · E2", e2.output_records != null ? fmtNum(e2.output_records) : "—", sub));
    } else {
      parts.push(node("去重后 · E2", "—", "未发现 E2 运行产物"));
    }

    /* 4) 连线 B：E2 输出 ↔ 增量基线（同口径对照，计数一致不等于文件直传）
     *    基线目录名等长字段放在展开区「统计口径与来源」与数据治理页，不塞进连线说明。 */
    const bOk = ids.base_matches_e2_output === undefined ? null : ids.base_matches_e2_output;
    if (bOk === true) parts.push(conn("ok", "同口径对照 · 计数一致"));
    else if (bOk === false) parts.push(conn("bad", `E2 输出 ${fmtNum(e2 && e2.output_records)} ≠ 增量基线 ${fmtNum(counts && counts.base_records)} · 断开`));
    else parts.push(conn("na", "E2→增量基线：数据不足"));

    /* 5) 增量批次记录 */
    if (counts) {
      const label = inc.verified ? "增量净新增 · OAI-PMH" : "增量批次记录（历史）";
      const value = inc.verified
        ? `+${fmtNum(counts.new_records)}`
        : (counts.new_records != null ? fmtNum(counts.new_records) : "—");
      const subBits = [];
      if (counts.base_records != null) subBits.push(`基线 ${fmtNum(counts.base_records)}`);
      if (counts.new_records != null) subBits.push(inc.verified ? `${fmtNum(counts.new_records)} 新增` : `新增 ${fmtNum(counts.new_records)}`);
      if (counts.updated_records != null) subBits.push(`更新 ${fmtNum(counts.updated_records)}`);
      if (counts.merge_duplicate_records != null) subBits.push(`合并重复 ${fmtNum(counts.merge_duplicate_records)}`);
      let sub = subBits.join(" · ") || "计数未知";
      if (inc.arithmetic === "failed" || inc.arithmetic === "invalid") sub += ` · ${inc.arithmeticLabel}（已断开）`;
      else if (inc.status === "not_linked") sub += ` · ${inc.arithmeticLabel} · ${inc.linkLabel}`;
      else if (!inc.verified) sub += ` · ${inc.linkLabel}`;
      if (bOk === false) sub += " · 与 E2 输出不符";
      parts.push(node(label, value, sub));
    } else if (inc.raw && inc.raw.available) {
      parts.push(node("增量批次记录（历史）", "—", esc(PS.reasonText(inc.reason))));
    } else {
      parts.push(node("增量批次记录（历史）", "—", "未发现增量运行摘要"));
    }

    /* 6) 连线 C：增量批次 → 当前数据集（严格依据 link_status / dataset_verified） */
    let cState = "bad";
    let cText = "增量→当前数据集：未建立关联";
    if (inc.verified) { cState = "ok"; cText = "输出摘要一致 · 当前数据集已核验"; }
    else if (inc.countOnly) { cState = "warn"; cText = "计数一致 · 文件未核验"; }
    else if (inc.status === "mismatch") { cState = "bad"; cText = "输出摘要失配 · 拒绝关联"; }
    else if (inc.raw && inc.raw.available && inc.hardFail) { cState = "bad"; cText = `未建立关联（${PS.reasonShort(inc.reason)}）`; }
    else if (inc.raw && inc.raw.available) { cState = "na"; cText = `未建立关联（${PS.reasonShort(inc.reason)}）`; }
    else if (aOk === false || bOk === false) { cState = "bad"; cText = "上游衔接断开 · 未建立关联"; }
    else { cText = "增量产物缺失 · 未建立关联"; }
    parts.push(conn(cState, cText));
    parts.push(node("正式数据集（当前）", fmtNum(total), inc.verified ? "当前 clean 数据集 · 已核验" : "当前 clean 数据集", true));

    return `<section class="card chain" aria-labelledby="ov-chain-title">
      <div class="card-title-row">
        <div><h2 id="ov-chain-title">数据处理过程</h2><p class="card-sub">采集 → 去重 → 增量合并 → 正式数据集 · 历史产物只读快照；每段连线按本段证据独立判断</p></div>
        <a class="link" href="#/governance">查看去重与合并明细 →</a>
      </div>
      <div class="flow flow-links">${parts.join("")}</div>
      <p class="chain-legend"><span class="arrow-mark id-ok">✓ 通过</span> 本段证据一致 · <span class="arrow-mark id-bad">✗ 断开</span> 证据冲突已断开 · <span class="arrow-mark id-na">— 未衔接</span> 数据不足 · <span class="arrow-mark tag-warn-wrap">! 未核验</span> 计数一致但输出文件未核验</p>
    </section>`;
  }

  /* ---------- 统计口径与来源（可展开：公式、运行目录、文件路径、校验明细） ---------- */
  function buildCaliberDetails(summary, e6, meta, inc, prov, datasetCount, e6Total, catCount) {
    const ids = summary ? (summary.identities || {}) : {};
    const e1 = summary ? summary.e1 : null;
    const e2 = summary ? summary.e2 : null;
    const rawInc = summary ? (summary.incremental || {}) : {};
    const counts = inc.counts || {};
    const rows = [];
    const row = (label, ok, extra) => `<li><span class="id-formula">${label}${extra ? ` <span class="muted">${extra}</span>` : ""}</span>${PS.checkMark(ok)}</li>`;

    /* KPI 口径定义 */
    const defs = [
      `收录论文：当前 clean 数据集记录数（按 arXiv 编号去重）· 分母为全量 ${datasetCount != null ? fmtNum(datasetCount) : "—"} 条。`,
      `多主题论文：E6 同时命中 ≥2 个主题的论文数 · 占比 = 多主题篇数 ÷ 全量 E6 记录数 ${e6Total != null ? fmtNum(e6Total) : "—"} 条。`,
      `分析主题：E6 主题定义（${catCount != null ? catCount + " 个 arXiv 学科分类" : "学科分类"} + 1 组生成式 AI 关键词）· 多标签独立计数，占比之和可超过 100%；关键词组按标题/摘要短语命中，不是 arXiv 分类。`,
      `增量净新增：仅当「运行完成 + 完整计数校验 + 输出摘要与当前 clean 一致 + 条数一致」时展示当前净新增（new_records ÷ 基线）；当前状态：${esc(inc.linkLabel)}。历史批次记录仅作独立信息，不用两个总数相减补造新增数。`,
      `洞察比较：取最近两个相邻、非边界残月且分母可用的 UTC 发布月；限定语「样本中」，定向截断采集不能推断整个学界。`,
      `月度 CSV：UTF-8 BOM；列 month、partial_month、all 与 5 个主题列；缺失值留空、真零保留 0、零分母不计算占比。`,
    ];

    /* 证据与校验 */
    if (summary) {
      if (e1 && e2 && e1.records_written_total != null && e2.input_records != null) {
        rows.push(row(`E1→E2 衔接：E1 产出 ${fmtNum(e1.records_written_total)} = E2 输入 ${fmtNum(e2.input_records)}`, ids.e1_e2_input));
      } else {
        rows.push(row("E1→E2 衔接：E1 或 E2 运行产物缺失", ids.e1_e2_input === undefined ? null : ids.e1_e2_input));
      }
      if (e2 && e2.input_records != null && e2.valid_records != null && e2.invalid_records != null && e2.output_records != null && e2.duplicate_records != null) {
        rows.push(row(`E2 计数：输入 ${fmtNum(e2.input_records)} = 有效 ${fmtNum(e2.valid_records)} + 无效 ${fmtNum(e2.invalid_records)}；有效 − 重复 ${fmtNum(e2.duplicate_records)} = 输出 ${fmtNum(e2.output_records)}`, ids.e2_counts));
      } else {
        rows.push(row("E2 计数：运行产物不足", null));
      }
      if (ids.base_matches_e2_output !== undefined) {
        rows.push(row(`E2↔增量基线（${esc(inc.baseline && inc.baseline.dir_name ? inc.baseline.dir_name : "同口径对照")}）：E2 输出 ${fmtNum(e2 && e2.output_records)} = 基线 ${fmtNum(counts.base_records)}（仅计数一致，非文件直传证据）`, ids.base_matches_e2_output));
      }
      const checks = (inc.raw && inc.raw.identities) || {};
      const legacy = inc.legacyArithmetic;
      const breakdownMissing = ["delta_valid_records", "delta_invalid_records", "delta_error_records"]
        .filter((key) => counts[key] == null);
      rows.push(row(
        `增量输入：Δ 原始 ${fmtNum(counts.delta_input_records)} = 有效 ${fmtNum(counts.delta_valid_records)} + 无效 ${fmtNum(counts.delta_invalid_records)} + 读取错误 ${fmtNum(counts.delta_error_records)}${breakdownMissing.length ? `（缺字段：${breakdownMissing.join("、")}，未按 0 处理）` : ""}`,
        legacy ? null : checks.delta_input_breakdown,
      ));
      if (legacy) {
        rows.push(row(`增量旧算术（有限证据）：Δ 原始 ${fmtNum(counts.delta_input_records)} − 重复 ${fmtNum(counts.delta_dedup_duplicates)} = 新增 ${fmtNum(counts.new_records)} + 更新 ${fmtNum(counts.updated_records)} + 合并重复 ${fmtNum(counts.merge_duplicate_records)}`, checks.legacy_delta_unique));
      } else {
        rows.push(row(`增量有效记录：有效 ${fmtNum(counts.delta_valid_records)} − 增量内重复 ${fmtNum(counts.delta_dedup_duplicates)} = 新增 ${fmtNum(counts.new_records)} + 更新 ${fmtNum(counts.updated_records)} + 合并重复 ${fmtNum(counts.merge_duplicate_records)}`, checks.delta_unique));
      }
      rows.push(row(`合并总量：基线 ${fmtNum(counts.base_records)} + 新增 ${fmtNum(counts.new_records)} = 最终 ${fmtNum(counts.final_records)}（更新只替换已有论文，不增加总篇数）`, checks.merge_total));
      rows.push(row(`条数一致：增量最终 ${fmtNum(counts.final_records)} = 当前数据集 ${fmtNum(datasetCount)}（仅说明数量一致）`, checks.count_matches_dataset));
      rows.push(`<li><span class="id-formula">输出文件核验：${esc(inc.fileLabel)}${inc.outputSha256 ? ` · 记录摘要 <code>${esc(String(inc.outputSha256).slice(0, 16))}…</code>` : ""}${inc.datasetSha256 ? ` · 当前 clean 摘要 <code>${esc(String(inc.datasetSha256).slice(0, 16))}…</code>` : ""}</span><span class="${inc.fileVerification === "verified" ? "id-ok" : inc.fileVerification === "mismatch" ? "id-bad" : "id-na"}">${inc.fileVerification === "verified" ? "✓ 已核验" : inc.fileVerification === "mismatch" ? "✗ 失配" : inc.fileVerification === "unverified" ? "— 未核验" : "— 不可用"}</span></li>`);
      const assocMark = inc.verified ? "✓ 已核验" : inc.hardFail ? "✗ 未关联" : (inc.status === "not_linked" ? "— 未建立关联" : "— 未核验");
      const assocCls = inc.verified ? "id-ok" : inc.hardFail ? "id-bad" : "id-na";
      rows.push(`<li><span class="id-formula">增量关联综合：${esc(inc.linkLabel)}${inc.reason ? `（${esc(PS.reasonText(inc.reason))}）` : ""}${inc.legacyBundle ? " · 旧版静态包按保守口径降级" : ""}</span><span class="${assocCls}">${assocMark}</span></li>`);
    } else {
      rows.push(`<li><span class="id-formula">未取得数据处理链路摘要，无法核对 E1/E2/增量恒等式。</span><span class="id-na">— 数据不足</span></li>`);
    }

    /* 运行与来源 */
    const sources = [];
    if (e1) sources.push(`E1 运行 <code>${esc(e1.run_dir || "—")}</code> · <code>${esc(e1.source || "—")}</code>`);
    if (e2) sources.push(`E2 运行 <code>${esc(e2.run_dir || "—")}</code> · <code>${esc(e2.source || "—")}</code>`);
    if (summary && rawInc.available) {
      sources.push(`增量运行 <code>${esc(rawInc.run_dir || "—")}</code> · <code>${esc(rawInc.source || "—")}</code>${inc.baseline && inc.baseline.path ? ` · 基线 <code>${esc(inc.baseline.path)}</code>` : ""}`);
    } else if (summary && rawInc.source) {
      sources.push(`增量摘要位置 <code>${esc(rawInc.source)}</code>（缺失或不可用）`);
    }
    if (e6) {
      sources.push(`E6 运行 <code>${esc(e6.run_dir)}</code> · ${esc((prov && prov.label) || "未核验")}${prov && prov.finished_at ? ` · 分析生成于 ${esc(prov.finished_at)}` : ""}`);
      if (prov && prov.sources) {
        const names = Object.keys(prov.sources).filter((k) => prov.sources[k]);
        if (names.length) sources.push(`E6 来源文件：${names.map((k) => `<code>${esc(prov.sources[k])}</code>`).join("、")}`);
      }
    } else {
      sources.push("E6 运行产物不可用");
    }
    sources.push(`数据快照生成时间：<code>${esc((meta && meta.generated_at) || (summary && summary.generated_at) || "—")}</code>${summary && summary.as_of ? ` · 数据处理截至 <code>${esc(summary.as_of)}</code>` : ""}`);
    if (meta && meta.coverage && meta.coverage.verified) {
      sources.push(`覆盖审计：${esc(meta.coverage.note || "已核验渠道覆盖、自然月完整与日期口径。")}${meta.coverage.date_caliber ? `（${esc(meta.coverage.date_caliber)}）` : ""}`);
    } else {
      sources.push("覆盖未核实：该快照未附覆盖审计清单，月份覆盖仅按首尾时间窗口判断。");
    }

    return `<details class="fold caliber-fold" id="ov-caliber">
      <summary>统计口径与来源（分母定义 · 恒等式与文件核验 · 运行目录与文件路径）</summary>
      <div class="fold-body">
        <h3>指标口径</h3>
        <ul class="def-list">${defs.map((d) => `<li>${d}</li>`).join("")}</ul>
        <h3>证据与校验</h3>
        <ul class="identities" aria-label="口径恒等式与文件核验">${rows.join("")}</ul>
        <h3>运行与来源</h3>
        <ul class="def-list src-list">${sources.map((s) => `<li>${s}</li>`).join("")}</ul>
      </div>
    </details>`;
  }

  /* ---------- 视图入口 ---------- */
  PS.views = PS.views || {};
  PS.views.overview = async function renderOverview(main, token) {
    const meta = await PS.loadMeta();
    const results = await Promise.all([
      PS.api("/api/overview/summary").then((d) => ({ ok: true, data: d })).catch((err) => ({ ok: false, error: err })),
      PS.api("/api/analysis/e6").catch((err) => {
        if (err && err.status === 404) return null;
        throw err;
      }),
    ]);
    if (PS.router.stale(token)) return;
    const summaryRes = results[0];
    const e6 = results[1];
    const summary = summaryRes.ok ? summaryRes.data : null;
    const summaryError = summaryRes.ok ? null : summaryRes.error;

    const ds = (meta && meta.dataset) || {};
    const datasetCount = parseCount(ds.record_count) != null
      ? parseCount(ds.record_count)
      : (summary && summary.dataset ? parseCount(summary.dataset.record_count) : null);
    const datasetSha = ds.sha256 || (summary && summary.dataset ? summary.dataset.sha256 : null);
    const dist = e6 ? (e6.topic_distribution || {}) : null;
    const prov = (e6 && e6.provenance) || (meta && meta.provenance && meta.provenance.e6) || null;
    const provState = e6 ? ((prov && prov.state) || "unverified") : "unavailable";
    const topics = (dist && dist.topics) || {};
    const e6Total = dist ? parseCount(dist.record_count) : null;
    const multiplicity = (dist && dist.multiplicity) || {};
    const topicRows = Object.keys(topics)
      .map((k) => {
        const count = topics[k] ? parseCount(topics[k].count) : null;
        return {
          key: k, label: PS.topicLabel(k),
          kind: (PS.TOPIC_META[k] && PS.TOPIC_META[k].kind) || "category",
          color: PS.topicFill(k), count,
          share: count != null && e6Total ? count / e6Total : null,
        };
      })
      .filter((t) => t.count != null && t.count > 0)
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
    const topicCount = Object.keys(topics).length;
    const rule = (dist && dist.topic_assignment_rule) || {};
    const catCount = Array.isArray(rule.categories) ? rule.categories.length : null;
    const multiTopic = parseCount(multiplicity.multi_topic_records);
    const parsed = parseSeries(e6 ? e6.monthly_trends : [], "month");
    const months = parsed.periods;
    const partialInfo = computePartialPeriods(months, dist ? dist.data_window : null, "month", (meta && meta.coverage) || null);
    const partial = partialInfo.partial;
    const multiYear = isMultiYear(months);
    const hasMonthlyRows = months.length > 0;
    const canChart = !!(e6 && topicRows.length && hasMonthlyRows);

    /* ----- Phase 2A：路由参数与「研究总览 → 论文探索」联动状态 ----- */
    const route = PS.router.currentRoute ? PS.router.currentRoute() : { params: {}, issues: [] };
    const rp = (route && route.params) || {};
    const routeIssues = (route && Array.isArray(route.issues)) ? route.issues : [];
    const defaultTopic = topicRows.length ? topicRows[0].key : null;
    let selectedTopic = defaultTopic;
    if (rp.topic && topicRows.some((t) => t.key === rp.topic)) selectedTopic = rp.topic;
    let metricMode = rp.metric === "share" ? "share" : "count";
    function defaultMonthOf() {
      // 默认选最近一个完整自然月（非部分月）且有全部论文数据的月份；否则回退最近有数据的月份
      for (let i = months.length - 1; i >= 0; i--) {
        const m = months[i];
        if (!partial[m] && cell(parsed, m, "all") != null) return m;
      }
      for (let i = months.length - 1; i >= 0; i--) {
        if (cell(parsed, months[i], "all") != null) return months[i];
      }
      return months.length ? months[months.length - 1] : null;
    }
    const defaultMonth = defaultMonthOf();
    let selectedMonth = rp.month && months.includes(rp.month) ? rp.month : defaultMonth;
    let hoverMonth = null;
    const e6Rule = (dist && dist.topic_assignment_rule && typeof dist.topic_assignment_rule === "object")
      ? dist.topic_assignment_rule : null;
    // 精确联动只在 E6 来源已核验（输入对应当前语料）且图表可用时开放；
    // 历史快照 / 未核验 / 不可用一律禁用，保留图表与普通探索入口（增量待核验不影响 E6 已核验的联动）。
    const linkageEnabled = provState === "verified" && !!canChart;
    let linkageReason = "";
    if (!linkageEnabled) {
      if (!e6) linkageReason = "E6 运行产物不可用，无法按图跳转到论文列表。";
      else if (provState === "mismatch") linkageReason = "E6 为历史快照（输出摘要与当前数据集不一致）：保留图表展示，但已禁用按图精确跳转到论文列表，避免暗示可按当前语料复现该数值。可前往论文探索手动筛选。";
      else if (provState === "unverified") linkageReason = "E6 来源未核验（缺少可比对的数据集摘要）：保留图表展示，但已禁用按图精确跳转到论文列表。可前往论文探索手动筛选。";
      else linkageReason = "当前暂无可按图精确跳转的数据（月度表或主题缺失）。";
    }
    const capsForLink = (meta && meta.capabilities) || {};
    function supportOf(topicKey) {
      if (!linkageEnabled) return { ok: false, reason: linkageReason };
      // 旧静态包缺 genai_keywords 派生标记（Phase 1.1 有 meta 但无该能力键）：不开放关键词组精确联动
      if (topicKey === PS.linkage.keywordTopic && capsForLink.genai_keywords_filter !== true) {
        return { ok: false, reason: "当前构建包不含 genai_keywords 派生标记" };
      }
      return PS.linkage.topicSupport(topicKey, e6Rule);
    }
    function expectedFor(month, topicKey) {
      return topicKey === "all" ? cell(parsed, month, "all") : cell(parsed, month, topicKey);
    }
    /** 生成某月/主题的论文探索链接（图表点击、文字入口与交叉表共用）；不可跳转时返回 null。 */
    function linkHref(month, topicKey) {
      const sup = supportOf(topicKey);
      if (!sup.ok) return null;
      const expect = expectedFor(month, topicKey);
      if (expect == null) return null;
      const contextTopic = topicKey === "all" ? selectedTopic : topicKey;
      const params = PS.linkage.discoveryParams({
        month, topicKey, contextTopic, metric: metricMode, expect, partial: !!partial[month],
        snapshot: { dataset_sha256: datasetSha, e6_run_dir: e6 && e6.run_dir },
      });
      if (!params) return null;
      return PS.router.buildHash("discovery", params);
    }
    function linkAria(month, topicKey, value) {
      const cov = partialInfo.coverage[month] ? partialInfo.coverage[month].text : "";
      const what = topicKey === "all" ? "全部论文" : `${PS.topicLabel(topicKey)}（${topicKey}）`;
      return `${periodFullLabel(month, "month", partial[month])}${cov ? `（${cov}）` : ""} ${what} ${fmtNum(value)} 篇 — 进入论文探索`;
    }
    function entryHtml(month, topicKey) {
      const short = periodAxisLabel(month, "month", partial[month], multiYear);
      const v = expectedFor(month, topicKey);
      if (v == null) {
        return `<span class="entry-nodata" title="${esc(periodFullLabel(month, "month", partial[month]))} ${topicKey === "all" ? "全部论文" : esc(PS.topicLabel(topicKey))}暂无数据">${esc(short)} 暂无数据</span>`;
      }
      const href = linkHref(month, topicKey);
      if (!href) {
        return `<span class="entry-nodata" title="${esc(linkAria(month, topicKey, v))}（不可精确跳转）">${esc(short)} ${fmtNum(v)}（不可跳转）</span>`;
      }
      const aria = linkAria(month, topicKey, v);
      return `<a href="${esc(href)}" data-ov-link="1" aria-label="${esc(aria)}" title="${esc(aria)}">${esc(short)} ${fmtNum(v)}</a>`;
    }
    function entriesRowsHtml() {
      if (!canChart || !linkageEnabled || !months.length) return "";
      const rows = [];
      if (supportOf("all").ok) {
        rows.push(`<div class="entries-row"><span class="entries-label">全部论文：</span>${months.map((m) => entryHtml(m, "all")).join("")}</div>`);
      }
      if (selectedTopic && supportOf(selectedTopic).ok) {
        rows.push(`<div class="entries-row"><span class="entries-label">${esc(PS.topicLabel(selectedTopic))}：</span>${months.map((m) => entryHtml(m, selectedTopic)).join("")}</div>`);
      }
      return rows.join("");
    }
    function hintHtml(month) {
      const m = month && months.includes(month) ? month : selectedMonth;
      if (!m) return "";
      if (!linkageEnabled) {
        return `<span><strong>已禁用按图精确跳转：</strong>${esc(linkageReason)}</span>`;
      }
      const allV = cell(parsed, m, "all");
      const topicV = selectedTopic ? cell(parsed, m, selectedTopic) : null;
      const cov = partialInfo.coverage[m] ? partialInfo.coverage[m].text : "";
      const topicName = selectedTopic ? PS.topicLabel(selectedTopic) : "—";
      const supTopic = selectedTopic ? supportOf(selectedTopic) : { ok: false, reason: "无主题" };
      const canAll = supportOf("all").ok && allV != null;
      const canTopic = supTopic.ok && topicV != null;
      const bits = [`<strong>${esc(periodFullLabel(m, "month", partial[m]))}</strong>`];
      bits.push(`覆盖：${esc(cov || "未知")}`);
      bits.push(`${esc(topicName)}（${esc(selectedTopic || "—")}）${topicV == null ? "暂无数据" : `命中 <b>${fmtNum(topicV)}</b> 篇`}`);
      bits.push(`全部论文 ${allV == null ? "暂无数据" : `<b>${fmtNum(allV)}</b> 篇`}`);
      let action;
      if (canAll && canTopic) action = "点击柱形进入当月全部论文；点击折线/占比点进入当月该主题论文；也可使用下方文字入口（键盘可操作）。";
      else if (canAll) action = `该主题不可精确跳转（${esc(supTopic.reason || "口径不一致")}）；点击柱形可进入当月全部论文。`;
      else if (canTopic) action = "点击折线/占比点进入当月该主题论文。";
      else action = `当前不可精确跳转（${esc(supTopic.reason || linkageReason || "数据不足")}）。`;
      return `<span>所选：${bits.join(" · ")}。${action}</span>`;
    }
    function updateHint() {
      const el = document.getElementById("ov-link-hint");
      if (!el) return;
      const html = hintHtml(hoverMonth);
      el.hidden = !html;
      el.innerHTML = html;
      el.className = "link-hint" + (linkageEnabled ? "" : " warn");
    }
    function saveOverviewState(month) {
      const st = PS.state.overview || (PS.state.overview = {});
      st.topic = selectedTopic;
      st.metric = metricMode;
      st.month = month || selectedMonth;
      st.scrollY = typeof window.scrollY === "number" ? window.scrollY : 0;
      st.scrollX = typeof window.scrollX === "number" ? window.scrollX : 0;
    }

    /* ----- 增量分层证据（与治理页、台账共用同一判定） ----- */
    const inc = PS.incrementalState(summary ? summary.incremental : null);
    const incIds = summary ? (summary.identities || {}) : {};
    const e1b = summary ? summary.e1 : null;
    const e2b = summary ? summary.e2 : null;
    const counts = inc.counts || {};
    const interp = {
      e1_e2_input: incIds.e1_e2_input === undefined ? null : incIds.e1_e2_input,
      base_matches: incIds.base_matches_e2_output === undefined ? null : incIds.base_matches_e2_output,
    };

    /* ----- 提示条（异常优先；完整可读） ----- */
    const notes = [];
    if (provState === "mismatch" && prov) {
      notes.push(`<div class="note warn"><strong>快照不一致（历史快照）：</strong>E6 运行于数据集摘要 <code>${esc(String(prov.e6_clean_file_sha256 || "").slice(0, 12))}…</code>，与当前数据集 <code>${esc(String(datasetSha || "").slice(0, 12))}…</code> 不一致。E6 派生指标与图表仅代表该历史快照，已用「E6 历史快照」标注。</div>`);
    } else if (provState === "unverified") {
      notes.push(`<div class="note neutral"><strong>来源未核验：</strong>E6 metadata 未提供可与当前数据集比对的数据摘要（或当前为旧版静态构建包），E6 指标按未核验快照展示。</div>`);
    }
    if (meta && meta.legacy_bundle) {
      notes.push(`<div class="note neutral"><strong>旧版静态构建包：</strong>缺少分层核验字段，来源与增量关联按保守口径降级处理（不展示当前净新增）。</div>`);
    }
    if (summary) {
      if (interp.e1_e2_input === false && e1b && e2b) {
        notes.push(`<div class="note warn"><strong>E1 与 E2 计数冲突：</strong>E1 写出 ${fmtNum(e1b.records_written_total)} ≠ E2 输入 ${fmtNum(e2b.input_records)}，已断开 E1→E2 连线。</div>`);
      }
      if (interp.base_matches === false && e2b) {
        notes.push(`<div class="note warn"><strong>E2 输出与增量基线不符：</strong>E2 输出 ${fmtNum(e2b.output_records)} ≠ 增量基线 ${fmtNum(counts.base_records)}${inc.baseline && inc.baseline.dir_name ? `（${esc(inc.baseline.dir_name)}）` : ""}，已断开 E2→增量基线连线。</div>`);
      }
      if (inc.status === "count_only") {
        notes.push(`<div class="note warn"><strong>增量净新增待核验：</strong>仅有计数证据（历史批次记录新增 ${counts.new_records != null ? fmtNum(counts.new_records) : "—"} 篇），输出文件未核验，当前净新增未作为已核验结果展示。</div>`);
      } else if (inc.status === "mismatch") {
        notes.push(`<div class="note warn"><strong>增量输出摘要失配：</strong>${esc(PS.reasonText(inc.reason))} 已断开增量→当前数据集连线，不展示当前净新增。</div>`);
      } else if (inc.status === "not_linked" && inc.reason === "incomplete_fields") {
        notes.push(`<div class="note neutral"><strong>增量计数证据不完整：</strong>${esc(PS.reasonText(inc.reason))}缺失项保持未知（不按 0 处理），未与当前数据集建立关联，不展示当前净新增；E1、E2 摘要仍按各自证据独立展示。</div>`);
      } else if (inc.status === "not_linked") {
        notes.push(`<div class="note warn"><strong>增量计数校验未通过：</strong>${esc(PS.reasonText(inc.reason))}已断开增量→当前数据集连线，不展示当前净新增；E1、E2 摘要仍按各自证据独立展示。</div>`);
      } else if (inc.status === "unavailable" && inc.raw && inc.raw.available) {
        notes.push(`<div class="note neutral"><strong>增量记录不可用：</strong>${esc(PS.reasonText(inc.reason))}</div>`);
      } else if (inc.status === "unavailable" && inc.raw && inc.reason) {
        notes.push(`<div class="note neutral"><strong>未发现增量运行摘要：</strong>${esc(PS.reasonText(inc.reason))} 不展示增量净新增与跨批连线。</div>`);
      }
    } else {
      notes.push(`<div class="note neutral"><strong>数据处理链路摘要不可用：</strong>${esc((summaryError && summaryError.message) || "摘要接口不可用")}</div>`);
    }
    /* 路由参数可见提示（非法/未知参数已在 router 校验中丢弃；此处说明，不静默处理） */
    const paramNotes = [];
    for (const issue of routeIssues) {
      if (issue.code === "unknown_param") paramNotes.push(`已忽略不支持的链接参数：${issue.param}。`);
      else paramNotes.push(`参数 ${issue.param || ""}${issue.raw ? `「${issue.raw}」` : ""} 的值无效，已忽略。`);
    }
    if (rp.topic && !topicRows.some((t) => t.key === rp.topic)) {
      paramNotes.push(`主题「${rp.topic}」不在当前 E6 主题结果中，已使用默认主题。`);
    }
    if (rp.month && months.length && !months.includes(rp.month)) {
      paramNotes.push(`月份「${rp.month}」不在当前月度表范围内，已使用默认月份（${defaultMonth || "—"}）。`);
    }
    if (paramNotes.length) {
      notes.push(`<div class="note warn" id="ov-notice" role="alert"><strong>链接参数提示：</strong>${esc(paramNotes.join(" "))}</div>`);
    }

    /* ----- KPI 指标带（收录论文 / 多主题论文 / 分析主题 / 增量净新增） ----- */
    const e6Tag = provState === "mismatch"
      ? `<span class="tag tag-warn">E6 历史快照</span>`
      : provState === "unverified"
        ? `<span class="tag tag-neutral">E6 未核验</span>`
        : "";
    function kpiCell(opts) {
      return `<div class="kpi-cell">
        <div class="kpi-k">${PS.icon(opts.icon, 16)}<span>${esc(opts.label)}</span>${opts.tag || ""}</div>
        <strong class="kpi-v${opts.accent ? " accent" : ""}">${opts.value}</strong>
        <div class="kpi-n">${opts.note}</div>
        ${opts.basis ? `<div class="kpi-basis">${opts.basis}</div>` : ""}
      </div>`;
    }
    const kpiCells = [];
    kpiCells.push(kpiCell({
      icon: "doc", label: "收录论文", accent: true,
      value: datasetCount != null ? fmtNum(datasetCount) : "—",
      note: "当前正式数据集 · 按 arXiv 编号去重",
      basis: `分母：全量 ${datasetCount != null ? fmtNum(datasetCount) : "—"} 条`,
    }));
    kpiCells.push(kpiCell({
      icon: "layers", label: "多主题论文", tag: e6Tag,
      value: e6 && multiTopic != null ? fmtNum(multiTopic) : "—",
      note: multiTopic != null ? `占全部论文的 ${fmtShare(multiTopic, e6Total)}` : "E6 运行结果不可用",
      basis: `分母：全量 ${e6Total != null ? fmtNum(e6Total) : "—"} 条`,
    }));
    kpiCells.push(kpiCell({
      icon: "graph", label: "分析主题", tag: e6Tag,
      value: e6 ? String(topicCount) : "—",
      note: catCount != null ? `${catCount} 个学科分类 + 1 组关键词` : "按 E6 主题定义",
      basis: "E6 主题定义 · 多标签独立计数",
    }));
    let showNetNewCell = false;
    if (summary) {
      if (inc.verified && counts.new_records != null) {
        showNetNewCell = true;
        const growth = counts.base_records > 0 ? counts.new_records / counts.base_records : null;
        kpiCells.push(kpiCell({
          icon: "plus", label: "增量净新增", tag: `<span class="tag tag-ok">已核验</span>`,
          value: `+${fmtNum(counts.new_records)}`,
          note: `较基线 ${fmtNum(counts.base_records)} 条增加 ${growth != null ? (growth * 100).toFixed(1) + "%" : "—"}`,
          basis: "输出摘要与当前 clean 一致",
        }));
      } else if (inc.countOnly && counts.new_records != null) {
        showNetNewCell = true;
        kpiCells.push(kpiCell({
          icon: "plus", label: "增量净新增", tag: `<span class="tag tag-warn">未核验</span>`,
          value: `<span class="kpi-text">待核验</span>`,
          note: `历史批次记录新增 ${fmtNum(counts.new_records)} 篇 · 输出文件未核验`,
          basis: "仅计数证据 · 文件未核验",
        }));
      } else if (inc.status === "mismatch") {
        showNetNewCell = true;
        kpiCells.push(kpiCell({
          icon: "plus", label: "增量净新增", tag: `<span class="tag tag-bad">失配</span>`,
          value: `<span class="kpi-text">未关联</span>`,
          note: "输出摘要与当前 clean 不一致",
          basis: "已拒绝关联 · 历史批次不计入",
        }));
      }
    }
    const kpiCols = kpiCells.length === 4 ? "" : (kpiCells.length === 3 ? " cols-3" : " cols-2");

    /* ----- 月度图与主题排名 HTML ----- */
    const windowText = dist && dist.data_window
      ? `（${shortDate(dist.data_window.min_published_at)} 至 ${shortDate(dist.data_window.max_published_at)}）`
      : "";
    const sampleChip = dist && dist.data_window
      ? PS.ui.chip(`样本窗口：${esc(shortDate(dist.data_window.min_published_at))} 至 ${esc(shortDate(dist.data_window.max_published_at))}`)
      : "";
    const windowSub = dist && dist.data_window
      ? ` · ${esc(shortDate(dist.data_window.min_published_at))} 至 ${esc(shortDate(dist.data_window.max_published_at))}`
      : "";
    let totalAll = null;
    for (const m of months) {
      const v = cell(parsed, m, "all");
      if (v != null) totalAll = (totalAll || 0) + v;
    }
    const monthlyFoot = e6
      ? `来源：E6 <code>${esc(e6.run_dir)}</code> 的 <code>monthly_trends</code>（按 month + topic 读取）· 缺失值显示「暂无数据」，零分母不算占比 · ${esc(partialInfo.note)} · 定向截断采集样本${windowSub}，仅描述本数据集。`
      : "";
    const entriesInitial = canChart && linkageEnabled ? entriesRowsHtml() : "";
    const chartBody = canChart
      ? `<div class="insight" id="ov-insight" aria-live="polite"></div>
         <div class="legend" id="ov-legend"></div>
         <div class="chart chart-main" id="ov-monthly" role="img" aria-label="月度论文分布图"></div>
         <div class="chart-links" id="ov-chart-links">
           <div class="link-hint" id="ov-link-hint" role="status" aria-live="polite">${hintHtml(null)}</div>
           <nav class="chart-entries" id="ov-chart-entries" aria-label="图表文字入口（按月查看全部论文或所选主题论文）"${entriesInitial ? "" : " hidden"}>${entriesInitial}</nav>
         </div>
         <p class="chart-foot">${monthlyFoot}</p>
         <details class="cross" id="ov-cross">${crossTableHtml()}</details>`
      : `<div class="note neutral">${e6
          ? "E6 未提供可用的月度趋势表（monthly_trends 为空或缺少分母），暂无月度分布图与 CSV 导出。"
          : "E6 尚未运行或最新运行未成功：暂无月度分布与主题排名。可前往 <a href=\"#/experiments\">实验中心</a> 查看已有实验记录。"}</div>`;

    function rankingHtml() {
      if (!topicRows.length) return "";
      return topicRows.map((t) => {
        const on = t.key === selectedTopic;
        const width = t.share != null ? Math.max(0, Math.min(100, t.share * 100)).toFixed(2) : "0";
        const kindTag = t.kind === "keywords"
          ? `<span class="rank-kind">关键词组 · 标题与摘要短语</span>`
          : `<span class="rank-kind">arXiv 分类</span><span class="code">${esc(t.key)}</span>`;
        return `<button type="button" class="rank${on ? " on" : ""}" data-topic="${esc(t.key)}" aria-pressed="${on ? "true" : "false"}">
          <span class="rank-top">
            <span class="rank-name"><i class="dot" style="background:${esc(t.color)}"></i><span class="rank-label">${esc(t.label)}</span>${kindTag}${on ? `<span class="rank-current">当前选择</span>` : ""}</span>
            <span class="rank-num"><b>${fmtNum(t.count)}</b><small>${fmtShare(t.count, e6Total)}</small></span>
          </span>
          <span class="track" aria-hidden="true"><span style="width:${width}%;background:${esc(t.color)}"></span></span>
        </button>`;
      }).join("");
    }
    function topicOptionsHtml() {
      return topicRows.map((t) => `<option value="${esc(t.key)}" ${t.key === selectedTopic ? "selected" : ""}>${esc(t.label)}${t.kind === "keywords" ? "（关键词组）" : `（${esc(t.key)}）`}</option>`).join("");
    }
    const rankingInitial = rankingHtml();

    /** 交叉表单元格：可精确联动时与图表同义的链接（同一 href）；否则纯文本。 */
    function cellLinkHtml(month, topicKey, v) {
      if (v == null) return fmtCell(null);
      const href = linkHref(month, topicKey);
      if (!href) return fmtNum(v);
      const aria = linkAria(month, topicKey, v);
      return `<a class="cell-link" href="${esc(href)}" data-ov-link="1" aria-label="${esc(aria)}" title="${esc(aria)}">${fmtNum(v)}</a>`;
    }
    function crossTableHtml() {
      if (!hasMonthlyRows) return "";
      const heads = months.map((m) => `<th scope="col">${esc(periodAxisLabel(m, "month", partial[m], multiYear))}</th>`).join("");
      const allRow = `<tr><th scope="row">全部论文</th>${months.map((m) => `<td>${cellLinkHtml(m, "all", cell(parsed, m, "all"))}</td>`).join("")}<td>${totalAll != null ? fmtNum(totalAll) : "—"}</td><td>${totalAll ? "100.0%" : "—"}</td></tr>`;
      const rows = topicRows.map((t) => `<tr><th scope="row">${esc(t.label)} <span class="cell-sub">${t.kind === "keywords" ? "关键词组" : esc(t.key)}</span></th>${months.map((m) => `<td>${cellLinkHtml(m, t.key, cell(parsed, m, t.key))}</td>`).join("")}<td>${fmtNum(t.count)}</td><td>${fmtShare(t.count, e6Total)}</td></tr>`).join("");
      return `<summary>可访问的交叉表（月度 × 主题）</summary>
        <div class="table-wrap"><table class="data-table">
          <caption class="sr-only">各主题按月篇数与全期合计；带星号月份仅覆盖部分日期；数值在 E6 来源已核验时链接到论文探索的对应筛选。</caption>
          <thead><tr><th scope="col">主题</th>${heads}<th scope="col">全期合计</th><th scope="col">全期占比</th></tr></thead>
          <tbody>${allRow}${rows}</tbody>
        </table></div>`;
    }

    const csvDisabled = hasMonthlyRows ? "" : ` disabled aria-disabled="true" title="没有月度表，无法导出"`;
    const segmentHtml = canChart
      ? `<div class="segment" role="group" aria-label="纵轴模式">
           <button type="button" data-metric="count" aria-pressed="${metricMode === "count" ? "true" : "false"}">篇数</button>
           <button type="button" data-metric="share" aria-pressed="${metricMode === "share" ? "true" : "false"}">占比</button>
         </div>`
      : "";
    const topicSelectHtml = canChart
      ? `<label class="control control-inline chart-topic-select">切换图表主题
           <select id="ov-topic-select" aria-label="切换图表主题">${topicOptionsHtml()}</select>
         </label>`
      : "";

    main.innerHTML = `
      ${PS.ui.pageHeader({
        eyebrow: "",
        title: "研究总览",
        subtitle: datasetCount == null ? "arXiv 定向采集样本" : `在 ${fmtNum(datasetCount)} 篇 arXiv 样本论文中检索标题、作者、分类或编号`,
        actions: `<a class="btn" id="home-clusters" href="#/semantic?browse=clusters">${PS.icon("layers", 17)} 浏览主题簇</a>`,
      })}
      <div id="home-radar"></div>
      <div class="ov-tools">
        <h2>样本与处理链路</h2>
        <div class="chips">${PS.ui.snapshotChip()}${sampleChip || ""}${e6 ? PS.ui.provenanceBadge(prov || {state:provState}) : ""}</div>
        <div class="page-actions">
          <button type="button" class="btn" id="ov-csv"${csvDisabled}>${PS.icon("download", 16)} 导出月度数据</button>
          <a class="btn" href="#/discovery">进入论文探索 ${PS.icon("arrow", 16)}</a>
        </div>
      </div>
      ${notes.length ? `<div class="notes-stack">${notes.join("")}</div>` : ""}
      <section class="card kpi-band${kpiCols}" aria-label="关键指标">${kpiCells.join("")}</section>
      <div class="home-grid">
        <section class="card chart-card" aria-labelledby="ov-monthly-title">
          <div class="card-title-row">
            <div><h2 id="ov-monthly-title">月度论文分布</h2><p class="card-sub">按发布月（UTC）统计 · 缺失值不补 0 · 首尾残月标 *</p></div>
            <div class="chart-controls">${topicSelectHtml}${segmentHtml}</div>
          </div>
          ${chartBody}
        </section>
        <section class="card rank-card" aria-labelledby="ov-rank-title">
          <div class="card-title-row">
            <div><h2 id="ov-rank-title">研究主题</h2><p class="card-sub">全期统计 · 分母为 E6 全期总数 · 选择主题联动月度图</p></div>
            <a class="link" href="#/analytics">科研分析 ↗</a>
          </div>
          ${topicRows.length
            ? `<div id="ov-ranking" class="ranking" role="group" aria-label="研究主题排名（可多标签）">${rankingInitial}</div>`
            : `<div class="note neutral">暂无主题排名数据。</div>`}
          <p class="hint">每篇论文可匹配多个主题，占比按全部论文计算，占比之和可超过 100%。<br>
          arXiv 分类（cs.AI / cs.LG / cs.CL / cs.CV）与「生成式 AI 关键词」是两类不同口径：后者按标题或摘要命中 generative AI / large language model / diffusion model，不是 arXiv 分类。</p>
        </section>
      </div>
      ${buildChain(summary)}
      ${buildCaliberDetails(summary, e6, meta, inc, prov, datasetCount, e6Total, catCount)}
      <div class="home-foot">
        <span>来源为 arXiv 定向截断采集样本${esc(windowText)}，月度变化仅描述本数据集，不能推断整个学界的增长或衰退。</span>
        <a class="link" href="#/experiments">查看 E1–E6 实验结果 ↗</a>
      </div>`;

    /* ----- 事件与图表 ----- */
    const radarHost = document.getElementById("home-radar");
    if (PS.radar) PS.radar.mount(radarHost, summary?.radar, meta, rp);
    else radarHost.innerHTML = `<p role="alert" class="note warn">热点雷达脚本未加载，请刷新页面重试。仍可<a href="#/discovery">检索论文</a>。</p>`;
    const csvBtn = document.getElementById("ov-csv");
    if (csvBtn) {
      csvBtn.addEventListener("click", () => {
        if (!hasMonthlyRows) { PS.toast("没有月度表，无法导出：E6 未提供 monthly_trends。", "err"); return; }
        exportMonthlyCsv(months, parsed, partial);
        PS.toast("已导出 PaperScope-E6-monthly.csv（UTF-8 BOM，含 month / partial_month / all 与 5 个主题列）", "ok");
      });
    }
    if (!canChart) return;

    const chartEl = document.getElementById("ov-monthly");
    const labels = months.map((m) => periodAxisLabel(m, "month", partial[m], multiYear));
    const allVals = () => months.map((m) => cell(parsed, m, "all"));
    const topicVals = (k) => months.map((m) => cell(parsed, m, k));
    const shareVals = (k) => months.map((m) => {
      const a = cell(parsed, m, "all");
      const v = cell(parsed, m, k);
      return (a != null && a > 0 && v != null) ? v / a * 100 : null;
    });
    const anyPartial = months.some((m) => partial[m]);
    const legendNote = anyPartial
      ? (partialInfo.unknown ? "* 首尾月份部分覆盖（缺数据时间窗口）" : "* 带星号月份仅覆盖部分日期")
      : "* 首尾月份均覆盖完整自然月";

    function legendHtml() {
      const metaT = PS.TOPIC_META[selectedTopic] || { label: selectedTopic };
      const items = [];
      if (metricMode === "count") {
        items.push(`<span><i class="dot" style="background:var(--chart-bar)"></i>全部论文（柱）</span>`);
      }
      items.push(`<span><i class="dot" style="background:${esc(PS.topicFill(selectedTopic))}"></i>${esc(metaT.label)}${metricMode === "share" ? " · 当月占比" : "（折线）"}</span>`);
      items.push(`<em>${esc(legendNote)}</em>`);
      return items.join("");
    }

    function updateAria() {
      if (!chartEl || !selectedTopic) return;
      const name = PS.topicLabel(selectedTopic);
      const av = allVals();
      const tv = topicVals(selectedTopic);
      const sv = shareVals(selectedTopic);
      const parts = months.map((m, i) => `${periodFullLabel(m, "month", partial[m])}（${partialInfo.coverage[m].text}） 全部 ${av[i] == null ? "暂无数据" : fmtNum(av[i]) + " 篇"}，${name} ${tv[i] == null ? "暂无数据" : fmtNum(tv[i]) + " 篇"}，占比 ${sv[i] == null ? "暂无数据" : sv[i].toFixed(1) + "%"}`);
      chartEl.setAttribute("aria-label", `月度论文分布（${metricMode === "count" ? "篇数" : "占比"}模式，当前主题：${name}）：${parts.join("；")}`);
    }

    function drawChart() {
      if (!chartEl || !selectedTopic) return;
      const instance = PS.charts.chart("ov-monthly", drawChart);
      if (!instance) return;
      const tMeta = PS.TOPIC_META[selectedTopic] || { label: selectedTopic };
      const color = PS.topicColor(selectedTopic);
      const tv = topicVals(selectedTopic);
      const sv = shareVals(selectedTopic);
      const av = allVals();
      const opt = PS.charts.baseOption();
      opt.grid = { left: 4, right: 14, top: 28, bottom: 6, containLabel: true };
      opt.tooltip.axisPointer = metricMode === "count"
        ? { type: "shadow", shadowStyle: { color: "rgba(160,184,231,0.10)" } }
        : { type: "line", lineStyle: { color: PS.PALETTE.axis } };
      opt.tooltip.formatter = (params) => {
        const i = params && params.length ? params[0].dataIndex : -1;
        if (i < 0) return "";
        const a = av[i];
        const v = tv[i];
        const s = sv[i];
        const row = (label, val) => `${esc(label)}　${val == null ? "暂无数据" : esc(val)}<br>`;
        const m = months[i];
        return `${esc(periodFullLabel(m, "month", partial[m]))}　<span style="color:#b9c6dd">覆盖：${esc(partialInfo.coverage[m].text)}</span><br>` +
          row("全部论文", a == null ? null : fmtNum(a) + " 篇") +
          row(tMeta.label, v == null ? null : fmtNum(v) + " 篇") +
          row("当月占比", s == null ? null : s.toFixed(1) + "%");
      };
      opt.xAxis = PS.charts.categoryAxis(labels, { axisLabel: { color: PS.PALETTE.label, fontSize: 12, interval: 0 } });
      if (metricMode === "count") {
        const yMax = niceMax([...av, ...tv], 10);
        const barData = av.map((v, i) => ({
          value: v,
          itemStyle: { color: partial[months[i]] ? PS.PALETTE.allBarEdge : PS.PALETTE.allBar,
            borderWidth: 1, borderColor: PS.PALETTE.edge, borderRadius: [5, 5, 0, 0] },
        }));
        opt.yAxis = PS.charts.valueAxis({
          min: 0, max: yMax,
          axisLabel: { color: PS.PALETTE.label, fontSize: 12, formatter: (v) => (v >= 1000 ? (v % 1000 === 0 ? (v / 1000) + "k" : fmtNum(v)) : String(v)) },
        });
        opt.series = [
          { name: "全部论文", type: "bar", data: barData, barWidth: "52%", barMaxWidth: 64, z: 1,
            label: { show: true, position: "top", fontSize: 11, color: PS.PALETTE.text, formatter: (p) => (p.value == null ? "" : fmtNum(p.value)) } },
          { name: `${tMeta.label}（折线）`, type: "line", data: tv, connectNulls: false, symbol: "circle", symbolSize: 8,
            itemStyle: { color: PS.PALETTE.paper, borderColor: color, borderWidth: 2.5 }, lineStyle: { color, width: 2.6 }, z: 3 },
        ];
      } else {
        const yMax = Math.min(100, niceMax(sv, 10));
        opt.yAxis = PS.charts.valueAxis({
          min: 0, max: yMax,
          axisLabel: { color: PS.PALETTE.label, fontSize: 12, formatter: (v) => v + "%" },
        });
        opt.series = [
          { name: `${tMeta.label} · 当月占比`, type: "line", data: sv, connectNulls: false, symbol: "circle", symbolSize: 8,
            itemStyle: { color: PS.PALETTE.paper, borderColor: color, borderWidth: 2.5 }, lineStyle: { color, width: 2.7 },
            areaStyle: { color, opacity: 0.10 }, z: 3,
            label: { show: true, position: "top", color, fontSize: 11.5, formatter: (p) => (p.value == null ? "" : p.value.toFixed(1) + "%") } },
        ];
      }
      instance.setOption(opt, true);
      if (!chartEl.__psLinkBound) {
        // 只绑定一次：点击只响应 series 数据项（柱形 → 当月全部论文；折线/占比点 → 当月该主题），
        // 图例（HTML）与空白区不绑定跳转；来源未核验/不可用时处理器直接返回。
        chartEl.__psLinkBound = true;
        instance.on("click", onChartClick);
        instance.on("mouseover", onChartHover);
        instance.on("globalout", () => { hoverMonth = null; updateHint(); });
      }
      updateAria();
    }

    function onChartClick(params) {
      if (!linkageEnabled || !params || params.componentType !== "series") return;
      const idx = params.dataIndex;
      if (idx == null || idx < 0 || idx >= months.length) return;
      if (params.value == null) return;
      const m = months[idx];
      const topicKey = params.seriesType === "bar" ? "all" : params.seriesType === "line" ? selectedTopic : null;
      if (!topicKey) return;
      const href = linkHref(m, topicKey);
      if (!href) return;
      saveOverviewState(m);
      location.hash = href;
    }
    function onChartHover(params) {
      if (!params || params.componentType !== "series" || params.dataIndex == null) return;
      const m = months[params.dataIndex];
      if (!m) return;
      hoverMonth = m;
      updateHint();
    }

    function drawInsight() {
      const box = document.getElementById("ov-insight");
      if (!box) return;
      if (!selectedTopic || !months.length) {
        box.className = "insight neutral";
        box.innerHTML = `<span class="insight-icon" aria-hidden="true">${PS.icon("info", 16)}</span><span class="muted">暂无月度数据，无法比较。</span>`;
        return;
      }
      const pair = findComparison(months, parsed, selectedTopic, partial, !!partialInfo.verified);
      box.className = "insight" + (pair ? "" : " neutral");
      box.innerHTML = insightHtml(pair, selectedTopic, !!partialInfo.verified);
    }

    function refreshTopicView() {
      const legend = document.getElementById("ov-legend");
      if (legend) legend.innerHTML = legendHtml();
      drawChart();
      drawInsight();
      // 文字入口与交叉表链接依赖当前主题/指标/所选主题上下文：同步重建（同一 href 生成函数）
      const entries = document.getElementById("ov-chart-entries");
      if (entries) {
        const html = canChart && linkageEnabled ? entriesRowsHtml() : "";
        entries.innerHTML = html;
        entries.hidden = !html;
      }
      const cross = document.getElementById("ov-cross");
      if (cross) cross.innerHTML = crossTableHtml();
      updateHint();
    }

    /** 主题 / 指标变化后同步地址栏（replaceState：不新增历史、不触发 hashchange / 不重复请求）。 */
    function syncOverviewUrl() {
      if (!PS.router.setHash) return;
      const p = {};
      if (selectedTopic && selectedTopic !== defaultTopic) p.topic = selectedTopic;
      if (metricMode === "share") p.metric = metricMode;
      if (rp.month && months.includes(rp.month)) p.month = rp.month;
      PS.router.setHash(PS.router.buildHash("overview", p), { replace: true });
    }

    const ranking = document.getElementById("ov-ranking");
    const topicSelect = document.getElementById("ov-topic-select");
    function selectTopic(key, focusTarget) {
      if (!topicRows.some((t) => t.key === key)) return;
      selectedTopic = key;
      if (ranking) {
        ranking.innerHTML = rankingHtml();
        if (focusTarget === "ranking") {
          const btn = ranking.querySelector(`[data-topic="${key}"]`);
          if (btn) btn.focus();
        }
      }
      if (topicSelect && topicSelect.value !== key) topicSelect.value = key;
      refreshTopicView();
      syncOverviewUrl();
    }
    if (ranking) {
      ranking.addEventListener("click", (event) => {
        const btn = event.target.closest("[data-topic]");
        if (!btn) return;
        selectTopic(btn.dataset.topic, "ranking");
      });
      ranking.addEventListener("keydown", (event) => {
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        const buttons = [...ranking.querySelectorAll("[data-topic]")];
        const idx = buttons.indexOf(document.activeElement);
        if (idx < 0) return;
        event.preventDefault();
        let next = idx;
        if (event.key === "ArrowDown") next = Math.min(buttons.length - 1, idx + 1);
        if (event.key === "ArrowUp") next = Math.max(0, idx - 1);
        if (event.key === "Home") next = 0;
        if (event.key === "End") next = buttons.length - 1;
        if (next !== idx) selectTopic(buttons[next].dataset.topic, "ranking");
      });
    }
    if (topicSelect) {
      topicSelect.addEventListener("change", () => selectTopic(topicSelect.value, "select"));
    }
    main.querySelectorAll("[data-metric]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.dataset.metric === metricMode) return;
        metricMode = btn.dataset.metric;
        main.querySelectorAll("[data-metric]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.metric === metricMode)));
        refreshTopicView();
        syncOverviewUrl();
      });
    });
    // 文字入口 / 交叉表链接点击前记录当前主题、指标、月份与滚动位置，供「返回分析」恢复原图
    const linksBox = document.getElementById("ov-chart-links");
    if (linksBox) {
      linksBox.addEventListener("click", (event) => {
        const a = event.target && event.target.closest ? event.target.closest("a[data-ov-link]") : null;
        if (a) saveOverviewState(null);
      });
    }
    const crossDetails = document.getElementById("ov-cross");
    if (crossDetails) {
      crossDetails.addEventListener("click", (event) => {
        const a = event.target && event.target.closest ? event.target.closest("a[data-ov-link]") : null;
        if (a) saveOverviewState(null);
      });
    }
    refreshTopicView();
    /* 从论文探索「返回分析」：主题 / 指标 / 月份已按路由参数恢复；再恢复原图滚动位置。
     * 新标签直达（无内存状态）时定位到图表卡片；从未离开过的首次打开（无参数）不滚动。 */
    if (rp.from === "discovery" && !PS.router.stale(token)) {
      const st = PS.state.overview || {};
      if (st.topic === selectedTopic && st.metric === metricMode && typeof st.scrollY === "number") {
        window.scrollTo(st.scrollX || 0, st.scrollY);
      } else {
        const chartCard = document.querySelector(".chart-card");
        if (chartCard) {
          const y = chartCard.getBoundingClientRect().top + (window.scrollY || 0) - 70;
          window.scrollTo(0, Math.max(0, y));
        }
      }
    }
  };
})();
