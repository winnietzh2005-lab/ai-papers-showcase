/* PaperScope · Governance 数据治理。仅对缺少治理接口的旧包保留 Phase 1.1 摘要。
 * - 与总览 / 运行台账共用同一套计数规则与增量证据分层（PS.incrementalState）；
 * - 默认展示：输入、去重、更新、输出与异常摘要；
 * - 完整血缘阶段表、恒等式校验、E6 来源核验与运行路径放在可展开区域，逐行查看；
 * - 缺失产物时展示缺失项与可用实验入口，不虚构运行状态。
 */
(function () {
  "use strict";
  const PS = window.PS;
  const { esc, fmtNum, fmtPct, parseCount } = PS;

  function fmtUnknown(v) { return v == null ? "未知" : fmtNum(v); }
  function stateTag(inc) {
    const cls = inc.verified ? "ok" : inc.status === "mismatch" || inc.status === "not_linked" || inc.status === "unavailable" ? "warn"
      : "warn";
    const text = inc.verified ? "当前数据集已核验" : inc.linkLabel;
    return `<span class="badge ${cls}">${esc(text)}</span>`;
  }

  PS.views = PS.views || {};
  async function renderLegacy(main, token) {
    const meta = await PS.loadMeta();
    const results = await Promise.all([
      PS.api("/api/overview/summary").then((d) => ({ ok: true, data: d })).catch((err) => ({ ok: false, error: err })),
      PS.api("/api/experiments").then((d) => ({ ok: true, data: d })).catch((err) => ({ ok: false, error: err })),
      PS.api("/api/analysis/e6").catch((err) => {
        if (err && err.status === 404) return null;
        throw err;
      }),
    ]);
    if (PS.router.stale(token)) return;
    const summaryRes = results[0];
    const expsRes = results[1];
    const e6 = results[2];
    const summary = summaryRes.ok ? summaryRes.data : null;
    const exps = expsRes.ok ? expsRes.data : null;
    const ds = (meta && meta.dataset) || {};
    const datasetCount = parseCount(ds.record_count) != null
      ? parseCount(ds.record_count)
      : (summary && summary.dataset ? parseCount(summary.dataset.record_count) : null);
    const cleanFile = ds.clean_file || (summary && summary.dataset ? summary.dataset.clean_file : null);
    const datasetSha = ds.sha256 || (summary && summary.dataset ? summary.dataset.sha256 : null);
    const e1 = summary ? summary.e1 : null;
    const e2 = summary ? summary.e2 : null;
    const rawInc = summary ? (summary.incremental || {}) : {};
    const ids = summary ? (summary.identities || {}) : {};
    const inc = PS.incrementalState(summary ? rawInc : null);
    const counts = inc.counts || {};
    const prov = (e6 && e6.provenance) || (meta && meta.provenance && meta.provenance.e6) || null;
    const provState = e6 ? ((prov && prov.state) || "unverified") : "unavailable";
    const baselineDir = inc.baseline && inc.baseline.dir_name ? inc.baseline.dir_name : null;
    const checks = (rawInc && rawInc.identities) || {};

    /* ----- 缺失产物与异常摘要 ----- */
    const missing = [];
    if (!summary) missing.push("数据处理链路摘要（/api/overview/summary 不可用：缺少 run_summary.json / e1_summary.json / clean_quality.json，或为旧版静态构建包）");
    else {
      if (!e1) missing.push("E1 采集摘要（e1_summary.json）");
      if (!e2) missing.push("E2 清洗质量报告（clean_quality.json）");
      if (!rawInc.available) missing.push(`增量合并运行摘要（run_summary.json）—— ${PS.reasonText(rawInc.reason)}`);
    }
    if (!e6) missing.push("E6 分析输出（topic_distribution.json / keywords_topk.json）");

    const anomalies = [];
    const pushAnomaly = (level, text) => anomalies.push({ level, text });
    if (!summary) pushAnomaly("warn", `未取得数据处理链路摘要：${(summaryRes.error && summaryRes.error.message) || "摘要不可用"}`);
    if (summary) {
      if (!e1) pushAnomaly("warn", "缺少 E1 采集摘要（e1_summary.json），E1→E2 连线未衔接。");
      if (!e2) pushAnomaly("warn", "缺少 E2 清洗质量报告（clean_quality.json），E2 输出相关连线未衔接。");
      if (ids.e1_e2_input === false) pushAnomaly("bad", `E1 写出 ${fmtNum(e1 && e1.records_written_total)} 与 E2 输入 ${fmtNum(e2 && e2.input_records)} 冲突，E1→E2 连线已断开。`);
      if (ids.e2_counts === false) pushAnomaly("bad", "E2 计数恒等式未通过（输入 = 有效 + 无效；有效 = 输出 + 重复）。");
      if (ids.base_matches_e2_output === false) pushAnomaly("bad", `E2 输出 ${fmtNum(e2 && e2.output_records)} 与增量基线 ${fmtNum(counts.base_records)} 不符，E2→增量基线连线已断开。`);
      if (inc.invalidFields.length) pushAnomaly("bad", `增量报告含非法计数：${inc.invalidFields.join("、")}（负数、布尔值或非整数均拒绝关联）。`);
      if (inc.missingFields.length) pushAnomaly("warn", `增量报告缺字段：${inc.missingFields.join("、")}（不按 0 处理，未检项为未知）。`);
      if (inc.status === "count_only") pushAnomaly("warn", `该批次记录新增 ${fmtUnknown(counts.new_records)} 篇，输出文件未核验（计数一致，文件未核验）。`);
      else if (inc.status === "mismatch") pushAnomaly("bad", `增量输出摘要与当前 clean 不一致，已拒绝关联：${PS.reasonText(inc.reason)}`);
      else if (inc.status === "not_linked" && inc.reason === "incomplete_fields") pushAnomaly("warn", `增量计数证据不完整，未与当前数据集建立关联：${PS.reasonText(inc.reason)}（缺失项保持未知，不补 0）`);
      else if (inc.status === "not_linked") pushAnomaly("bad", `增量计数校验未通过，未建立关联：${PS.reasonText(inc.reason)}`);
      else if (inc.status === "unavailable" && rawInc.available) pushAnomaly("warn", `增量记录不可用：${PS.reasonText(inc.reason)}`);
      else if (inc.status === "unavailable") pushAnomaly("warn", `未发现与当前 clean 同目录的增量运行摘要：${PS.reasonText(inc.reason)}`);
      if (inc.arithmetic === "failed" && inc.status !== "not_linked") pushAnomaly("bad", "增量计数校验未通过，已断开与当前数据集的关联。");
      if (inc.arithmetic === "unknown" && !inc.legacyArithmetic && inc.status === "not_linked" && inc.reason !== "incomplete_fields") pushAnomaly("warn", "增量计数校验含未知项，未宣称校验通过。");
      if (inc.legacyArithmetic) pushAnomaly("warn", "旧报告缺有效 / 无效 / 读取错误字段：仅保留旧算术作为有限证据，未检项为未知。");
      if (inc.legacyBundle) pushAnomaly("warn", "旧版静态构建包缺少分层核验字段，按保守口径降级（不显示当前净新增）。");
    }
    if (!e6) pushAnomaly("warn", "未发现可用的 E6 分析输出。");
    else if (provState === "mismatch") pushAnomaly("warn", "E6 为历史快照：metadata 记录的数据集摘要与当前数据集不一致。");
    else if (provState === "unverified") pushAnomaly("warn", "E6 来源未核验：metadata 未提供可与当前数据集比对的数据摘要。");

    /* ----- 默认可见：输入 / 去重 / 更新 / 输出 四格摘要 ----- */
    const e1e2Mark = PS.checkMark(ids.e1_e2_input === undefined ? null : ids.e1_e2_input);
    const tile = (label, value, lines, extra) => `<div class="gov-tile">
      <div class="gov-tile-k">${esc(label)}${extra || ""}</div>
      <strong class="gov-tile-v">${value}</strong>
      ${lines.map((l) => `<div class="gov-tile-l">${l}</div>`).join("")}
    </div>`;
    const inputTile = tile(
      "输入 · E1 原始采集", e1 ? fmtNum(e1.records_written_total) : "—",
      [
        e2
          ? `E2 输入 ${fmtUnknown(e2.input_records)}（有效 ${fmtUnknown(e2.valid_records)} · 无效 ${fmtUnknown(e2.invalid_records)} · 重复 ${fmtUnknown(e2.duplicate_records)}）`
          : "未发现 E2 运行产物",
        `E1→E2 衔接 ${e1e2Mark}`,
      ],
    );
    const dedupTile = tile(
      "去重后 · E2 输出", e2 ? fmtNum(e2.output_records) : "—",
      [
        e2
          ? `重复 ${fmtUnknown(e2.duplicate_records)} 条（重复率 ${fmtPct(e2.duplicate_rate, 2)}，分母=有效记录）`
          : "未发现 E2 运行产物",
        `E2 计数校验 ${PS.checkMark(ids.e2_counts === undefined ? null : ids.e2_counts)} · 与增量基线 ${PS.checkMark(ids.base_matches_e2_output === undefined ? null : ids.base_matches_e2_output)}`,
      ],
    );
    const incTile = tile(
      "增量更新 · 历史批次", counts.new_records != null ? fmtNum(counts.new_records) : "—",
      [
        `新增 ${fmtUnknown(counts.new_records)} · 更新 ${fmtUnknown(counts.updated_records)} · 合并重复 ${fmtUnknown(counts.merge_duplicate_records)}`,
        `Δ 原始 ${fmtUnknown(counts.delta_input_records)} = 有效 ${fmtUnknown(counts.delta_valid_records)} + 无效 ${fmtUnknown(counts.delta_invalid_records)} + 读取错误 ${fmtUnknown(counts.delta_error_records)}`,
      ],
      ` <span class="tag ${inc.verified ? "tag-ok" : inc.hardFail ? "tag-bad" : "tag-warn"}">${esc(inc.verified ? "已核验" : inc.linkLabel)}</span>`,
    );
    const outputTile = tile(
      "输出 · 当前数据集", datasetCount != null ? fmtNum(datasetCount) : "—",
      [
        summary
          ? `增量最终 ${fmtUnknown(counts.final_records)} vs 当前 ${fmtNum(datasetCount)}：${PS.checkMark(ids.incremental_count_matches_dataset === undefined ? null : ids.incremental_count_matches_dataset)}`
          : "无增量摘要",
        `文件核验：${esc(inc.fileLabel)}`,
      ],
    );

    /* ----- 展开区：血缘阶段表 ----- */
    const stageRows = [];
    const row = (stage, value, note, source, run) => stageRows.push({ stage, value, note, source, run });
    row("E1 原始采集（去重前）", e1 ? fmtNum(e1.records_written_total) : "—",
      e1 ? `请求 ${fmtNum(e1.requests_total)} 次 / 成功 ${fmtNum(e1.http_success)} 次 · ${e1.queries_total != null ? fmtNum(e1.queries_total) + " 个查询" : "查询数未记录"} · HTTP 成功率 ${fmtPct(e1.final_http_success_rate, 2)}` : "缺少 E1 运行产物",
      e1 ? e1.source : null, e1 ? e1.run_dir : null);
    row("E2 输入（有效 + 无效）", e2 ? fmtNum(e2.input_records) : "—",
      e2 ? `有效 ${fmtUnknown(e2.valid_records)} + 无效 ${fmtUnknown(e2.invalid_records)} · repaired ${fmtUnknown(e2.repaired_records)}（规范化修复后保留，不是删除）` : "缺少 E2 运行产物",
      e2 ? e2.source : null, e2 ? e2.run_dir : null);
    row("E2 去重后（写入 clean）", e2 ? fmtNum(e2.output_records) : "—",
      e2 ? `剔除完全重复 ${fmtUnknown(e2.duplicate_records)} 条（重复率 ${fmtPct(e2.duplicate_rate, 2)}，分母 = 有效记录）` : "缺少 E2 运行产物",
      e2 ? e2.source : null, e2 ? e2.run_dir : null);
    if (summary) {
      row("增量 Δ 原始（OAI-PMH）", fmtUnknown(counts.delta_input_records),
        `有效 ${fmtUnknown(counts.delta_valid_records)} + 无效 ${fmtUnknown(counts.delta_invalid_records)} + 读取错误 ${fmtUnknown(counts.delta_error_records)} · 关联状态：${esc(inc.linkLabel)}`,
        rawInc.source || null, rawInc.run_dir || null);
      row("增量内重复", fmtUnknown(counts.delta_dedup_duplicates), "有效记录内的重复行（去重后进入合并）", rawInc.source || null, rawInc.run_dir || null);
      row("增量唯一有效记录", counts.delta_valid_records != null && counts.delta_dedup_duplicates != null ? fmtNum(counts.delta_valid_records - counts.delta_dedup_duplicates) : "未知",
        "有效记录 − 增量内重复", rawInc.source || null, rawInc.run_dir || null);
      row("其中 · 新增", fmtUnknown(counts.new_records), "Δ 唯一中基线不存在的论文", rawInc.source || null, rawInc.run_dir || null);
      row("其中 · 更新已有论文", fmtUnknown(counts.updated_records), "原位替换（collected_at 更新口径），不增加总篇数", rawInc.source || null, rawInc.run_dir || null);
      row("其中 · 与基线重复", fmtUnknown(counts.merge_duplicate_records), "同版本同内容，保留基线与首次出现者", rawInc.source || null, rawInc.run_dir || null);
    } else {
      row("增量 Δ 原始（OAI-PMH）", "—", "缺少数据处理链路摘要", rawInc.source || null, null);
    }
    row("正式数据集（当前 clean）", datasetCount != null ? fmtNum(datasetCount) : "—",
      `文件核验：${esc(inc.fileLabel)}${baselineDir ? ` · 增量基线目录：${esc(baselineDir)}` : ""}`,
      cleanFile, null);
    const stageTable = stageRows.map((r) => `<tr>
      <th scope="row">${esc(r.stage)}</th>
      <td class="num">${esc(r.value)}</td>
      <td>${esc(r.note)}</td>
      <td>${r.run ? `<code>${esc(r.run)}</code><br>` : ""}<code class="src-path">${r.source ? esc(r.source) : "（缺失）"}</code></td>
    </tr>`).join("");

    /* ----- 展开区：恒等式与证据分层（与总览同一判定） ----- */
    const breakdownMissing = ["delta_valid_records", "delta_invalid_records", "delta_error_records"]
      .filter((key) => summary && counts[key] == null);
    const identityRows = [
      ["E1→E2 衔接：E1 产出 = E2 输入", ids.e1_e2_input],
      ["E2 计数：输入 = 有效 + 无效；有效 = 输出 + 重复", ids.e2_counts],
      [`E2↔增量基线（${baselineDir || "同口径对照"}）：E2 输出 = 基线（仅计数一致，非文件直传证据）`, ids.base_matches_e2_output],
      [`增量输入：Δ 原始 = 有效 + 无效 + 读取错误${breakdownMissing.length ? `（缺字段：${breakdownMissing.join("、")}，未按 0 处理）` : ""}`, inc.legacyArithmetic ? null : checks.delta_input_breakdown],
    ];
    if (inc.legacyArithmetic) {
      identityRows.push(["增量旧算术（有限证据）：Δ 原始 − 重复 = 新增 + 更新 + 合并重复", checks.legacy_delta_unique]);
    } else {
      identityRows.push(["增量有效记录：有效 − 增量内重复 = 新增 + 更新 + 合并重复", checks.delta_unique]);
    }
    identityRows.push(
      ["合并总量：基线 + 新增 = 最终（更新只替换，不增加总篇数）", checks.merge_total],
      ["条数一致：增量最终 = 当前数据集条数（仅说明数量一致）", checks.count_matches_dataset],
      [`输出文件核验：${inc.fileLabel}`, inc.fileVerification === "verified" ? true : inc.fileVerification === "mismatch" ? false : null],
    );
    const identityList = identityRows.map(([label, ok]) => `<li><span>${esc(label)}</span>${PS.checkMark(ok)}</li>`).join("");

    /* ----- 展开区：E6 来源核验 ----- */
    const provRows = prov ? [
      ["核验状态", `${PS.ui.provenanceBadge(prov)} ${esc(prov.label || "")}`],
      ["E6 运行目录", prov.run_dir ? `<code>${esc(prov.run_dir)}</code>` : "—"],
      ["运行状态（metadata）", esc(prov.run_status || "未提供")],
      ["当前数据集摘要", prov.dataset_sha256 ? `<code title="${esc(prov.dataset_sha256)}">${esc(prov.dataset_sha256.slice(0, 16))}…</code>` : "—"],
      ["E6 metadata 记录的数据集摘要", prov.e6_clean_file_sha256 ? `<code title="${esc(prov.e6_clean_file_sha256)}">${esc(prov.e6_clean_file_sha256.slice(0, 16))}…</code>` : "未提供"],
      ["是否历史快照", prov.is_historical_snapshot ? `<span class="badge warn">是 · 历史快照</span>` : "否"],
      ["运行时间（UTC）", `${esc(prov.started_at || "—")} → ${esc(prov.finished_at || "—")}`],
    ].map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${v}</td></tr>`).join("") : "";
    const e6Sources = (prov && prov.sources) || {};
    const e6SourceRows = Object.keys(e6Sources).map((name) => {
      const p = e6Sources[name];
      return `<tr><th scope="row"><code>${esc(name)}</code></th><td>${p ? `<code class="src-path">${esc(p)}</code>` : `<span class="badge neutral">缺失</span>`}</td></tr>`;
    }).join("");

    /* ----- 展开区：实验记录索引 ----- */
    const expRows = ["E1", "E2", "E3", "E4", "E5", "E6"].map((k) => {
      const block = exps && exps[k];
      const runDir = block && block.run_dir ? block.run_dir : null;
      return `<tr><th scope="row">${k}</th><td>${runDir ? `<code>${esc(runDir)}</code>` : `<span class="muted">未发现可用产物</span>`}</td><td>${runDir ? `<span class="badge ok">已有真实产物</span>` : `<span class="badge neutral">缺失</span>`}</td></tr>`;
    }).join("");

    const missingNote = missing.length
      ? `<div class="note warn"><strong>缺失的产物：</strong><ul class="plain-list">${missing.map((m) => `<li>· ${esc(m)}</li>`).join("")}</ul>可用实验入口：<a href="#/experiments">前往实验中心</a> 查看已有实验记录；本页不虚构运行状态。</div>`
      : "";
    const provNote = provState === "mismatch"
      ? `<div class="note warn"><strong>E6 为历史快照：</strong>E6 metadata 记录的数据集摘要与当前数据集不一致；E6 指标与图表仅代表该历史快照，已在科研分析页分开展示。</div>`
      : provState === "unverified"
        ? `<div class="note neutral"><strong>E6 来源未核验：</strong>metadata 未提供可与当前数据集比对的数据摘要，不凭条数相同认定同一版本。</div>`
        : "";
    const anomalyHtml = anomalies.length
      ? `<ul class="anomaly-list">${anomalies.map((a) => `<li class="anomaly-${a.level}"><span class="badge ${a.level === "bad" ? "bad" : "warn"}">${a.level === "bad" ? "冲突 / 拒绝" : "注意"}</span><span>${esc(a.text)}</span></li>`).join("")}</ul>`
      : `<p class="muted anomaly-ok">按已提供的证据未发现异常；文件核验状态与环境限制见下方展开区。</p>`;

    main.innerHTML = `
      ${PS.ui.pageHeader({
        eyebrow: "数据与方法 · GOVERNANCE",
        title: "数据治理",
        subtitle: "历史产物只读摘要：输入、去重、更新、输出与异常一屏可见，详细公式与来源路径按需展开。",
        chips: [PS.ui.snapshotChip(), PS.ui.chip("口径：只读历史快照")],
        actions: `<a class="btn" href="#/pipeline">查看运行台账</a><a class="btn primary" href="#/experiments">实验中心 ${PS.icon("arrow", 16)}</a>`,
        caliber: "口径：E1 原始采集（去重前）≠ 平台语料 · E2 去重后为阶段口径 · 正式数据集由 OAI-PMH 增量合并得到 · 仅计数一致不表示文件已核验 · 路径为项目相对 POSIX 路径",
      })}
      <div class="note info">旧版快照仅提供治理摘要。完整字段对照与来源清单需要新版静态包或服务。</div>
      ${missingNote}
      ${provNote}
      <section class="card" aria-labelledby="gov-summary-title">
        <div class="card-title-row"><div><h2 id="gov-summary-title">治理摘要</h2><p class="card-sub">输入 → 去重 → 增量更新 → 输出 · 每格附本段校验与核验状态</p></div><span class="meta">${esc(inc.linkLabel)}</span></div>
        <div class="gov-grid">${inputTile}${dedupTile}${incTile}${outputTile}</div>
      </section>
      <section class="card" style="margin-top:18px" aria-labelledby="gov-anomaly-title">
        <div class="card-title-row"><div><h2 id="gov-anomaly-title">异常与待核验事项（${anomalies.length}）</h2><p class="card-sub">冲突 / 拒绝关联优先；未核验与缺失项如实列出</p></div></div>
        ${anomalyHtml}
      </section>
      <details class="fold caliber-fold" id="gov-detail">
        <summary>完整血缘阶段表、恒等式校验、E6 来源核验与运行路径（展开查看）</summary>
        <div class="fold-body">
          <h3>数据血缘与阶段口径</h3>
          ${summary
            ? `<div class="table-wrap"><table class="data-table lineage-table">
                <caption class="sr-only">数据血缘阶段、数值、口径说明与来源</caption>
                <thead><tr><th scope="col">阶段</th><th scope="col">数值</th><th scope="col">口径说明</th><th scope="col">运行目录 / 来源</th></tr></thead>
                <tbody>${stageTable}</tbody>
              </table></div>`
            : `<div class="note neutral">未取得数据处理链路摘要：${esc((summaryRes.error && summaryRes.error.message) || "摘要不可用")}。可前往 <a href="#/experiments">实验中心</a> 查看已有实验记录。</div>`}
          <p class="chain-src">当前 clean 文件：<code>${esc(cleanFile || "—")}</code>${datasetSha ? ` · SHA-256 <code title="${esc(datasetSha)}">${esc(String(datasetSha).slice(0, 16))}…</code>` : ""}。以上为历史产物快照（只读），不重新计算实验指标。</p>
          <h3>恒等式与证据分层（与总览同一判定）</h3>
          <ul class="identities">${identityList}
            <li><span>综合关联状态：${esc(inc.linkLabel)}${inc.reason ? `（${esc(PS.reasonText(inc.reason))}）` : ""}</span><span class="${inc.verified ? "id-ok" : inc.hardFail ? "id-bad" : "id-na"}">${inc.verified ? "✓ 已核验" : inc.hardFail ? "✗ 未关联" : (inc.status === "not_linked" ? "— 未建立关联" : "— 未核验")}</span></li>
          </ul>
          <h3>E6 来源核验</h3>
          ${prov
            ? `<div class="table-wrap"><table class="facts"><tbody>${provRows}</tbody></table></div>
               ${e6SourceRows ? `<p class="hint">E6 来源文件：</p><div class="table-wrap"><table class="facts facts-auto"><tbody>${e6SourceRows}</tbody></table></div>` : ""}`
            : `<div class="note neutral">${e6 ? "E6 metadata 未提供可比对的数据集摘要 → 未核验。" : "未发现 E6 运行产物；可在实验中心查看已有记录。"}</div>`}
          <h3>已有实验记录（E1–E6）</h3>
          ${exps
            ? `<div class="table-wrap"><table class="data-table">
                <thead><tr><th scope="col">实验</th><th scope="col">最新运行目录</th><th scope="col">产物状态</th></tr></thead>
                <tbody>${expRows}</tbody>
              </table></div>`
            : `<div class="note neutral">实验记录接口不可用：${esc((expsRes.error && expsRes.error.message) || "未知错误")}</div>`}
        </div>
      </details>`;
  }
  const num = fmtNum;
  const code = value => `<code class="src-path">${esc(value || "—")}</code>`;
  const names = {
    E1:"原始采集", E2:"清洗去重", delta:"增量去重", merge:"合并基线",
    final:"当前数据集", verify:"全量重算对照", E6:"主题分析",
  };
  const reasons = {
    exact_duplicate:"完全重复", version_conflict:"版本冲突", collected_at_conflict:"采集时间冲突",
    missing_paper_id:"缺论文编号", missing_title:"缺标题", missing_abstract:"缺摘要",
    missing_authors:"缺作者", missing_categories:"缺分类", bad_published_at:"发布日期无效",
  };
  const fieldNames = {
    paper_id:"论文编号", title:"标题", abstract:"摘要", authors:"作者", published_at:"发布日期",
    categories:"分类", source:"来源", collected_at:"采集时间", validation_status:"校验状态",
    version:"版本号", updated_at:"更新时间", arxiv_primary_category:"主分类",
  };
  // 日期统一取 UTC 日历日。缺少采集时间时不能用构建时间替代。
  function dimensions(doc, inc, ds, today) {
    const q=doc.quality, f=q.final, n=f.record_count;
    const fields=q.field_completeness;
    const filled=fields.reduce((v,x)=>v+x.final.present,0), slots=n*fields.length;
    const valid=(f.validation_status_counts.valid||0)+(f.validation_status_counts.repaired||0);
    const checks=doc.lineage.identities, ok=checks.filter(x=>x.ok===true).length;
    const missing=checks.filter(x=>x.ok==null).length, failed=checks.length-ok-missing;
    const collected=ds?.latest_collected_at;
    const day=collected && Number.isFinite(Date.parse(collected)) ? new Date(collected).toISOString().slice(0,10) : "";
    const age=day ? (Date.parse(today)-Date.parse(day))/86400000 : null;
    const files=doc.provenance.sources, hashed=files.filter(x=>x.sha256).length;
    const e6=doc.provenance.e6.state;
    const rate=(a,b)=>b>0 && a!=null ? fmtPct(a/b,2) : "未知";
    const score=(a,b)=>!b || a==null?"未知":a===b?"通过":"需复核";
    return [
      ["完整性",rate(filled,slots),slots && filled<slots?"有缺失":score(filled,slots),
       "非空字段数 ÷ 全部字段数",`共 ${num(slots)} 个字段值，缺失 ${num(slots-filled)} 个，含可选字段。`,".gov-fields","字段明细"],
      ["唯一性",rate(f.unique_ids,n),score(f.unique_ids,n),"不同论文编号数 ÷ 论文数",
       `当前 ${num(f.unique_ids)} 个编号，重复 ${num(n-f.unique_ids)} 条。`,'[data-step="final"]',"去重核对"],
      ["有效性",rate(valid,n),score(valid,n),"直接或修复后通过数 ÷ 论文数",
       `校验通过 ${num(valid)} 篇，含修复后通过 ${num(f.validation_status_counts.repaired||0)} 篇。`,".gov-mix","校验分布"],
      ["一致性",`${ok} / ${checks.length}`,failed?"冲突":missing?"待核验":score(ok,checks.length),
       "通过的恒等式数 ÷ 全部检查数",`失败 ${failed} 项，未知 ${missing} 项。`,".gov-lineage","逐项检查"],
      ["时效性",age==null || age<0?"未知":`${age} 天`,age==null?"未知":age<0?"日期异常":age>=7?"已满一周":"一周内",
       "访问日 − 最近采集日（UTC）",day?`最近采集于 ${day}，按自然日计算。`:"缺少采集时间。","#gov-files","采集水位"],
      ["可追溯性",`${hashed} / ${files.length}`,inc.hardFail || e6==="mismatch"?"冲突":
        inc.verified && e6==="verified" && hashed===files.length && hashed?"已核验":"待核验",
       "有摘要的来源文件数 ÷ 已列来源数",`E6 ${e6==="verified"?"已核验":e6==="mismatch"?"不匹配":"待核验"}。增量${inc.fileLabel}。`,"#gov-files","来源与摘要"],
    ];
  }

  function qualityCards(rows,today) {
    return `<section class="card quality-panel"><div class="card-title-row"><div><h2>六维数据质量</h2>
      <p class="card-sub">截至 ${esc(today)} UTC · 按当前语料和已有记录分项核对</p></div>
      <button class="btn small" id="gov-csv">导出六维 CSV</button></div>
      <div class="quality-grid">${rows.map(([name,value,state,formula,note,target,link],i)=>{
        const tone=["通过","已核验","一周内"].includes(state)?"ok":state==="冲突"?"bad":"warn";
        return `<article><div><b>${name}</b><span class="q-${tone}">${esc(state)}</span></div>
          <strong>${esc(value)}</strong><p>${esc(formula)}</p><small>${esc(note)}</small>
          <button type="button" data-quality="${i}">${link} →</button></article>`;
      }).join("")}</div></section>`;
  }

  function downloadQuality(rows,today,sha) {
    const data=[["维度","数值","状态","计算口径","明细","访问日 UTC","数据集 SHA-256"],
      ...rows.map(row=>[...row.slice(0,5),today,sha])];
    const quote=v=>'"'+String(v).replace(/"/g,'""')+'"';
    const csv="\ufeff"+data.map(r=>r.map(quote).join(",")).join("\r\n")+"\r\n";
    const a=document.createElement("a");
    a.download=`PaperScope-quality-${today}.csv`;
    a.href=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }

  function metric(label, value, note, source) {
    return `<div class="gov-tile"><div class="gov-tile-k">${label}</div>
      <strong class="gov-tile-v">${num(value)}</strong><div class="gov-tile-l">${note}</div>
      <div class="gov-tile-l">${esc(source?.split("/").pop() || "缺少来源")}</div></div>`;
  }

  function lineage(doc, stages, inc) {
    const checks = doc.lineage.identities;
    const ok = checks.filter(x => x.ok === true).length;
    const rows = Object.entries(names).map(([key, title]) => {
      const stage = stages[key], c = stage?.counts || {};
      const list = checks.filter(x => x.stage === key);
      const checked = list.filter(x => x.ok === true).length;
      const conflict = list.some(x => x.ok === false);
      const summary = {
        E1: `${num(c.queries_total)} 个查询，${num(c.requests_total)} 次请求，成功 ${num(c.http_success)} 次`,
        E2: `有效 ${num(c.valid_records)}，无效 ${num(c.invalid_records)}，重复 ${num(c.duplicate_records)}`,
        delta: `输入 ${num(c.delta_input_records)}，批内重复 ${num(c.delta_dedup_duplicates)}，唯一 ${num(c.unique)}`,
        merge: `历史批次新增 ${num(c.new_records)}，更新 ${num(c.updated_records)}，合并重复 ${num(c.merge_duplicate_records)}`,
        final: `${num(c.record_count)} 篇，${num(c.unique_ids)} 个不同编号`,
        verify: `${num(c.input_records)} 条输入，${num(c.output_records)} 条输出，字段差异 ${num(c.changed_fields)}`,
        E6: `${num(c.record_count)} 篇 · ${esc(doc.provenance.e6.label)}`,
      };
      return `<details class="gov-step" data-step="${key}">
        <summary><span><b>${title}</b><span class="gov-detail">${stage ? summary[key] : "缺少可用记录"}</span></span>
          <span class="gov-result ${conflict ? "id-bad" : checked === list.length && checked ? "id-ok" : "id-na"}">
          ${conflict ? "有冲突" : list.length ? checked + "/" + list.length + " 通过" : "待核验"}</span></summary>
        <div class="gov-evidence">
          ${key === "merge" ? `<p>更新只替换已有论文。输出文件核验 · ${esc(inc.fileLabel)}</p>` : ""}
          ${key === "verify" ? "<p>与增量文件同路径的历史记录，仅作同口径对照。未重新比对文件。</p>" : ""}
          <ul class="identities">${list.map(x => `<li><span>${esc(x.label)}
            ${x.terms?.length && x.terms.every(n => n != null) && x.result != null
              ? `<span class="gov-detail">${x.terms.map(num).join(" + ")} ${x.ok === false ? "≠" : "="} ${num(x.result)}</span>` : ""}
            </span>${PS.checkMark(x.ok)}</li>`).join("")}</ul>
          ${stage ? `<p>${code(stage.source)}</p>` : ""}
        </div></details>`;
    });
    return `<section class="card gov-lineage"><div class="card-title-row"><div>
      <h2>数据血缘</h2><p class="card-sub">展开各阶段查看等式与文件。计数和文件摘要分别核验。</p></div>
      <button type="button" class="btn" id="gov-expand">全部展开</button></div>
      <p class="gov-score">${ok} / ${checks.length} 项检查通过</p>${rows.join("")}</section>`;
  }

  function distribution(title, counts, total, labels) {
    return `<h3>${title}</h3>${Object.entries(counts).map(([key, n]) =>
      `<div class="gov-group"><span>${esc(labels[key] || key)}</span>
       <meter min="0" max="${total || 1}" value="${n}" aria-label="${esc(labels[key] || key)}"></meter>
       <b>${num(n)}</b><span>${PS.fmtShare(n, total, 2)}</span></div>`).join("") || "暂无记录"}`;
  }
  function countsText(data) {
    if (!data) return "未提供分项";
    return Object.entries(data).map(([k,v]) => `${esc(reasons[k] || k)} ${num(v)}`).join("，") || "报告未列出原因";
  }
  function composition(q) {
    const f = q.final, e = q.e2;
    const v = q.field_completeness.find(r => r.field === "version").final;
    return `<section class="card gov-mix"><div class="card-title-row"><div>
      <h2>当前数据构成</h2><p class="card-sub">按已加载的 ${num(f.record_count)} 篇论文计算占比</p></div></div>
      ${distribution("数据来源", f.source_counts, f.record_count, {arxiv_api:"arXiv API",arxiv_oai_pmh:"OAI-PMH"})}
      ${distribution("校验状态", f.validation_status_counts, f.record_count, {valid:"直接通过",repaired:"修复后通过"})}
      <h3>版本号</h3>
      <p>有版本号 ${num(v.present)} 篇，缺失 ${num(f.record_count - v.present)} 篇。其中 ${num(f.oai_without_version)} 篇来自 OAI-PMH。版本号为可选字段。</p>
      <details><summary>查看各版本数量</summary><p>${Object.entries(f.version_counts).map(([k,n]) =>
        (k === "None" ? "缺失" : "v" + esc(k)) + " · " + num(n)).join("　")}</p></details>
      <h3>E2 清洗记录</h3>${e ? `<p>去重前有 ${num(e.repaired_records)} 条经规范化后通过校验。修复记录仍参与去重。</p>
      <p>去重原因 · ${countsText(e.drop_reason_counts)}</p>
      <p>无效 ${num(e.invalid_records)} 条${e.invalid_records ? " · " + countsText(e.removal_reasons) : ""}</p>` : "<p>本快照缺少 E2 清洗报告。</p>"}
      <a href="#/experiments?exp=E2">查看 E2 清洗报告</a></section>`;
  }

  function fields(q) {
    const a = q.e2?.output_records, b = q.final.record_count;
    const cell = item => item ? `<td class="num">${num(item.present)}</td><td class="num">${fmtPct(item.rate,2)}</td>` : '<td class="num">—</td><td class="num">—</td>';
    const rows = q.field_completeness.map(r => {
      const missing = b - r.final.present;
      return `<tr class="${missing ? "gov-gap" : ""}"><th scope="row">${fieldNames[r.field]} <small>${esc(r.field)}</small></th>
        ${cell(r.e2)}${cell(r.final)}<td class="num">${missing>0 ? `<button class="btn small" data-gap="${esc(r.field)}">${num(missing)} · 明细</button>` : num(missing)}</td></tr>`;
    });
    return `<section class="card"><div class="card-title-row"><div>
      <h2>字段完整率</h2><p class="card-sub">非空记录数 ÷ 本阶段输出条数。空值、空白文本和空列表均算缺失。</p></div>
      <label><input type="checkbox" id="gov-filter"> 只看当前有缺失的字段</label></div>
      <div class="table-wrap" tabindex="0" role="region" aria-label="字段完整率对照表">
      <table class="data-table gov-fields"><thead><tr><th rowspan="2" scope="col">字段</th>
        <th colspan="2" scope="colgroup">E2 去重后 · ${num(a)} 条</th>
        <th colspan="3" scope="colgroup">当前数据集 · ${num(b)} 篇</th></tr>
        <tr>${["非空","完整率","非空","完整率","缺失"].map(k=>`<th class="num" scope="col">${k}</th>`).join("")}</tr>
      </thead><tbody>${rows.join("")}</tbody></table></div>
      <div id="gov-drill" class="gov-drill" hidden aria-live="polite"></div>
      <p id="gov-status" role="status">当前统计与 stats.json 对照　${PS.checkMark(q.stats_match)}</p></section>`;
  }

  function provenance(doc) {
    const {sources, watermark, e6} = doc.provenance, r = doc.rules;
    const evidence = sources.map(s => `<tr><th scope="row">${esc(s.name)}</th><td>${code(s.path)}
      <br>${code(s.sha256)}</td><td>${esc(s.generated_at || "—")}</td><td class="num">${num(s.record_count)}</td></tr>`);
    return `<details class="fold" id="gov-files"><summary>来源文件与 SHA-256 摘要</summary><div class="fold-body">
      <p>增量水位线（${esc(watermark.field || "字段未知")}）从 ${esc(watermark.before || "—")} 到 ${esc(watermark.after || "—")}。</p>
      <p>E6 输入摘要　${code(e6.e6_clean_file_sha256)}　${esc(e6.label)}</p>
      <p>下表列出本次读取的文件摘要和对应运行的结束时间。未记录的时间留空。报告文件摘要不能代替其输出文件摘要。</p>
      <div class="table-wrap" tabindex="0" role="region" aria-label="来源清单"><table class="data-table gov-sources"><thead><tr>
      <th>阶段</th><th>项目路径与文件摘要</th><th>运行结束时间</th><th>记录数</th></tr></thead><tbody>${evidence.join("")}</tbody></table></div>
      </div></details>
      <details class="fold"><summary>清洗、去重与分析规则</summary><div class="fold-body">
      <h3>E2 清洗规则 ${esc(r.cleaning_rules_version || "版本未知")} · 数据字典 ${esc(r.data_dictionary_version || "版本未知")}</h3>
      <p>清理空白，统一日期格式，整理分类。以下情况判为无效，保留原始记录供核查。</p>
      <ul>${r.invalid_reasons.map(k=>`<li>${esc(reasons[k])} ${code(k)}</li>`).join("")}</ul>
      <h3>按论文编号去重</h3><ol>${r.dedup_policy.map(v=>`<li>${esc(v)}</li>`).join("")}</ol>
      <h3>主题与关键词</h3><p>${esc(r.topics_rule)}${esc(r.keyword_method)}</p></div></details>
      <details class="fold" id="gov-security"><summary>样本局限与用户数据保护</summary><div class="fold-body">
      <ul>${doc.limitations.map(t=>`<li>${esc(t)}</li>`).join("")}</ul>
      <h3>本地版用户库配置</h3>
      <p>用户状态使用 AES-256-GCM，PBKDF2-HMAC-SHA256 迭代 ${num(doc.security.iterations)} 次。用户与论文编号用 SHA-256 摘要索引，库容量上限为 ${num(doc.security.max_records)} 条。</p>
      <p>请求头 X-Role 和 X-User 仅用于演示，不能认证身份。公开论文不在加密范围内，静态版不写入用户库。</p>
      <a href="#/experiments?exp=E5">查看 E5 安全测试</a></div></details>`;
  }

  PS.views.governance = async function(main, token) {
    await PS.loadMeta();
    let doc;
    try {
      doc = await PS.api("/api/governance");
    } catch (error) {
      if (error.status === 404) return renderLegacy(main, token);
      throw error;
    }
    if (PS.router.stale(token)) return;
    const stages = Object.fromEntries(doc.lineage.stages.map(s => [s.stage, s]));
    const q = doc.quality, inc = PS.incrementalState(doc.incremental);
    const e = q.e2, input = stages.E1?.counts;
    const today=new Date().toISOString().slice(0,10);
    const quality=dimensions(doc,inc,PS.meta?.dataset,today);
    const dates = doc.provenance.window.map(PS.shortDate).join(" 至 ");
    main.innerHTML = PS.ui.pageHeader({
      title:"数据治理", subtitle:`论文发布日期 ${esc(dates)} · 数据处理截至 ${esc(PS.shortDate(doc.as_of))}`,
      actions:`<a class="btn" href="#/pipeline">运行台账</a>
        <button class="btn primary" id="gov-download">${PS.icon("download",16)} 导出治理报告 · JSON</button><button class="btn" id="gov-print">打印 / PDF</button>`,
    }) + `<div class="grid gov-report">${qualityCards(quality,today)}<section class="card" aria-label="各阶段规模"><div class="gov-grid">
      ${metric("E1 原始采集",input?.records_written_total,"去重前的记录数",stages.E1?.source)}
      ${metric("E2 剔除重复",e?.duplicate_records,`占有效记录 ${fmtPct(e?.duplicate_rate,2)}`,stages.E2?.source)}
      ${metric("E2 去重后",e?.output_records,"本阶段写入量",stages.E2?.source)}
      ${metric("当前平台语料",q.final.record_count,"当前加载的论文数",stages.final.source)}
      </div></section>
      <section class="gov-notices ${inc.hardFail || doc.lineage.identities.some(c=>c.ok===false) ? "conflict" : doc.warnings.length ? "" : "clear"}">
        <strong>异常与待核验事项（${doc.warnings.length}）</strong>
        <div>${doc.warnings.map(w=>`<div>${esc(w)}</div>`).join("")}
        ${inc.reason ? esc(PS.reasonText(inc.reason)) : ""}
        ${!doc.warnings.length ? esc(inc.linkLabel) : ""}</div></section>
      <div class="grid cols-2 gov-panels">${lineage(doc,stages,inc)}${composition(q)}</div>
      ${fields(q)}</div>${provenance(doc)}`;
    main.querySelector("#gov-csv").onclick=()=>downloadQuality(quality,today,stages.final.sha256);
    main.querySelector("#gov-print").onclick=()=>window.print();
    main.querySelectorAll("[data-quality]").forEach(btn=>btn.onclick=()=>{
      const selector=quality[Number(btn.dataset.quality)][5];
      const target=main.querySelector(selector);
      if(target.tagName==="DETAILS") target.open=true;
      if(selector===".gov-lineage") target.querySelectorAll("details").forEach(s=>s.open=true);
      target.scrollIntoView({block:"start"});
      target.tabIndex=-1;
      target.focus({preventScroll:true});
    });
    const expand = main.querySelector("#gov-expand");
    const steps = [...main.querySelectorAll(".gov-step")];
    const refresh = () => { expand.textContent = steps.every(s=>s.open) ? "全部收起" : "全部展开"; };
    steps.forEach(step => step.addEventListener("toggle", refresh));
    expand.onclick = () => {
      const open = !steps.every(s=>s.open);
      steps.forEach(s => { s.open = open; });
      refresh();
    };
    const status = main.querySelector("#gov-status"), initial = status.innerHTML;
    main.querySelector("#gov-filter").onchange = ev => {
      const filtered = ev.target.checked;
      main.querySelectorAll(".gov-fields tbody tr:not(.gov-gap)").forEach(r => { r.hidden = filtered; });
      const n = main.querySelectorAll(".gov-gap").length;
      status.innerHTML = filtered ? (n ? `当前有 ${n} 个字段存在缺失。` : "当前没有字段缺失。") : initial;
    };
    // 只在点击后查缺失记录，核对总数再渲染，防止旧版忽略参数返回全库。
    const drill=main.querySelector("#gov-drill");
    let seq=0;
    async function showMissing(field,page) {
      const request=++seq;
      const expected=q.final.record_count-q.final.field_completeness[field].present;
      drill.hidden=false;
      drill.textContent="正在核对缺失记录…";
      try {
        const params=new URLSearchParams({missing_field:field,page,page_size:10,sort:"published_desc"});
        const data=await PS.api("/api/papers?"+params);
        if(request!==seq || PS.router.stale(token)) return;
        if (data.total!==expected) throw new Error("列表与字段报告数量不符，已停止展示。请检查快照版本。");
        const pages=Math.ceil(data.total/10);
        drill.innerHTML=`<div class="card-title-row"><h3>${esc(fieldNames[field])}缺失 · ${num(expected)} 篇</h3>
          <button class="btn small" data-hide>收起明细</button></div>
          <p class="card-sub">按发表日期倒序。${field==="version"?"版本号为可选字段，缺失不代表论文无效。":""}</p>
          ${data.items.map(p=>`<div class="gap-row"><span>${esc(p.source||"来源未知")} · ${esc(p.paper_id||"无编号")}</span>
            ${p.paper_id?`<a href="${esc(PS.router.buildHash("discovery",{detail:p.paper_id}))}">${esc(p.title||p.paper_id)}</a>`:esc(p.title||"标题缺失")}</div>`).join("")}
          <div class="lib-ops"><button class="btn small" data-gap-page="${page-1}" ${page===1?"disabled":""}>上一页</button>
          ${page} / ${pages}<button class="btn small" data-gap-page="${page+1}" ${page===pages?"disabled":""}>下一页</button></div>`;
        drill.querySelector("[data-hide]").onclick=()=>{drill.hidden=true;};
        drill.querySelectorAll("[data-gap-page]").forEach(btn=>btn.onclick=()=>showMissing(field,Number(btn.dataset.gapPage)));
        drill.scrollIntoView({block:"start"});
      } catch(err) { if(request===seq) drill.textContent=err.message; }
    }
    main.querySelectorAll("[data-gap]").forEach(btn=>btn.onclick=()=>showMissing(btn.dataset.gap,1));
    main.querySelector("#gov-download").onclick = () => {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(doc,null,2)], {type:"application/json"}));
      link.download = "paperscope-governance-" + stages.final.sha256.slice(0,12) + ".json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
  };
})();
