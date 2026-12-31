/* PaperScope · Pipeline 运行台账。仅在旧静态包缺少台账时保留 Phase 1.1 摘要。
 * - 汇总磁盘上已有的采集、清洗、增量合并与 E6 分析记录（运行目录 + metadata.json）；
 * - 「数据处理截至」保留 as_of 仅含 E1/E2/增量的语义；E6 分析生成时间单列；
 * - 增量阶段与总览 / 治理页共用同一证据分层（PS.incrementalState），不把计数一致当作文件已核验；
 * - 明确「只读运行台账 · 无实时调度器」，不显示实时心跳，不发起采集或触发实验。
 */
(function () {
  "use strict";
  const PS = window.PS;
  const { esc, fmtNum, shortDate, parseCount } = PS;

  function fmtUnknown(v) { return v == null ? "未知" : fmtNum(v); }
  function statusText(status) {
    return status ? esc(status) : "未提供 metadata（以产物文件为准）";
  }
  function timeRange(started, finished) {
    if (!started && !finished) return "—";
    return `${esc(started || "—")} → ${esc(finished || "—")}`;
  }

  PS.views = PS.views || {};
  async function renderLegacy(main, token) {
    const meta = await PS.loadMeta();
    const results = await Promise.all([
      PS.api("/api/overview/summary").then((d) => ({ ok: true, data: d })).catch((err) => ({ ok: false, error: err })),
      PS.api("/api/experiments").then((d) => ({ ok: true, data: d })).catch((err) => ({ ok: false, error: err })),
      PS.api("/api/analysis/e6").catch((err) => (err && err.status === 404 ? null : Promise.reject(err))),
    ]);
    if (PS.router.stale(token)) return;
    const summaryRes = results[0];
    const expsRes = results[1];
    const e6 = results[2];
    const summary = summaryRes.ok ? summaryRes.data : null;
    const exps = expsRes.ok ? expsRes.data : null;
    const ds = (meta && meta.dataset) || {};
    const dataset = (summary && summary.dataset) || ds;
    const datasetCount = parseCount(dataset.record_count);
    const e1 = summary ? summary.e1 : null;
    const e2 = summary ? summary.e2 : null;
    const rawInc = summary ? (summary.incremental || {}) : {};
    const ids = summary ? (summary.identities || {}) : {};
    const inc = PS.incrementalState(summary ? rawInc : null);
    const counts = inc.counts || {};
    const prov = (e6 && e6.provenance) || (meta && meta.provenance && meta.provenance.e6) || null;
    const provRun = prov && prov.run_dir ? prov : null;
    const asOf = summary ? summary.as_of : null;
    const e6GeneratedAt = provRun ? provRun.finished_at : null;

    const missing = [];
    if (!e1) missing.push("E1 采集摘要（e1_summary.json）");
    if (!e2) missing.push("E2 清洗质量报告（clean_quality.json）");
    if (!rawInc.available) missing.push("增量合并运行摘要（run_summary.json）");
    if (!e6) missing.push("E6 分析输出（topic_distribution.json / keywords_topk.json）");

    const markText = (ok) => (ok === true ? "✓ 通过" : ok === false ? "✗ 断开" : "— 数据不足");
    const linkA = ids.e1_e2_input === undefined ? null : ids.e1_e2_input;
    const linkB = ids.base_matches_e2_output === undefined ? null : ids.base_matches_e2_output;

    const stages = [];
    stages.push({
      name: "采集 · E1", icon: "download", found: !!e1, runDir: e1 ? e1.run_dir : null,
      status: e1 ? e1.status : null, times: e1 ? timeRange(e1.started_at, e1.finished_at) : "—",
      summary: e1
        ? `写入 ${fmtNum(e1.records_written_total)} 条 · 请求 ${fmtNum(e1.requests_total)} 次 / 成功 ${fmtNum(e1.http_success)} 次 · E1→E2 衔接：${markText(linkA)}`
        : "未发现 E1 运行产物",
      missingText: "缺少 E1 采集摘要",
      badge: e1 ? (linkA === false ? `<span class="badge warn">E1→E2 冲突</span>` : `<span class="badge ok">已有真实产物</span>`) : `<span class="badge neutral">缺失</span>`,
    });
    stages.push({
      name: "清洗与去重 · E2", icon: "layers", found: !!e2, runDir: e2 ? e2.run_dir : null,
      status: e2 ? e2.status : null, times: e2 ? timeRange(e2.started_at, e2.finished_at) : "—",
      summary: e2
        ? `输入 ${fmtNum(e2.input_records)} → 去重后 ${fmtNum(e2.output_records)}（剔除重复 ${fmtNum(e2.duplicate_records)}）· E2→增量基线：${markText(linkB)}`
        : "未发现 E2 运行产物",
      missingText: "缺少 E2 清洗质量报告",
      badge: e2 ? (linkB === false ? `<span class="badge warn">基线不符</span>` : `<span class="badge ok">已有真实产物</span>`) : `<span class="badge neutral">缺失</span>`,
    });
    stages.push({
      name: "增量合并 · OAI-PMH", icon: "plus", found: !!rawInc.available, runDir: rawInc.run_dir || null,
      status: rawInc.available ? rawInc.status : null, times: rawInc.available ? timeRange(rawInc.started_at, rawInc.finished_at) : "—",
      summary: counts
        ? `Δ 原始 ${fmtUnknown(counts.delta_input_records)} = 有效 ${fmtUnknown(counts.delta_valid_records)} + 无效 ${fmtUnknown(counts.delta_invalid_records)} + 读取错误 ${fmtUnknown(counts.delta_error_records)}；新增 ${fmtUnknown(counts.new_records)} · 更新 ${fmtUnknown(counts.updated_records)} · 合并重复 ${fmtUnknown(counts.merge_duplicate_records)} → 最终 ${fmtUnknown(counts.final_records)} · ${inc.arithmetic === "failed" || inc.arithmetic === "invalid" ? `${esc(inc.arithmeticLabel)} · ` : inc.arithmetic === "unknown" && !inc.legacyArithmetic ? `${esc(inc.arithmeticLabel)} · ` : ""}${esc(inc.linkLabel)}${inc.reason ? `（${esc(PS.reasonText(inc.reason))}）` : ""}`
        : `未发现与当前 clean 同目录的增量运行摘要${rawInc.reason ? "：" + PS.reasonText(rawInc.reason) : ""}`,
      missingText: "缺少增量合并 run_summary.json",
      badge: rawInc.available
        ? (inc.verified ? `<span class="badge ok">当前数据集已核验</span>` : `<span class="badge ${inc.hardFail ? "bad" : "warn"}">${esc(inc.linkLabel)}</span>`)
        : `<span class="badge neutral">缺失</span>`,
    });
    stages.push({
      name: "研究分析 · E6", icon: "graph", found: !!e6 && !!provRun, runDir: provRun ? provRun.run_dir : null,
      status: provRun ? provRun.run_status : null, times: provRun ? timeRange(provRun.started_at, provRun.finished_at) : "—",
      summary: e6
        ? `主题分析覆盖 ${fmtNum(parseCount(e6.topic_distribution && e6.topic_distribution.record_count))} 条记录 · 来源核验：${esc((prov && prov.label) || "未核验")}${e6GeneratedAt ? ` · 分析生成于 ${esc(e6GeneratedAt)}` : ""}`
        : "未发现可用的 E6 运行产物（最新运行未成功或缺少文件）",
      missingText: "缺少 E6 分析输出",
      badge: (!!e6 && !!provRun) ? (provRun.state === "verified" ? `<span class="badge ok">已有真实产物 · 来源已核验</span>` : `<span class="badge warn">已有真实产物 · ${esc((provRun && provRun.label) || "未核验")}</span>`) : `<span class="badge neutral">缺失</span>`,
    });

    const stageHtml = stages.map((s) => `
      <li class="stage${s.found ? " found" : " missing"}">
        <div class="stage-marker" aria-hidden="true">${PS.icon(s.icon, 18)}</div>
        <div class="stage-body">
          <div class="stage-head">
            <h3>${esc(s.name)}</h3>
            ${s.badge}
          </div>
          ${s.runDir ? `<div class="stage-run"><code>${esc(s.runDir)}</code> · 状态：${statusText(s.status)} · ${s.times}</div>` : ""}
          <p class="stage-sum">${s.summary}</p>
        </div>
        ${s.runDir ? "" : `<span class="stage-flag">${esc(s.missingText)}</span>`}
      </li>`).join("");

    const expRows = ["E1", "E2", "E3", "E4", "E5", "E6"].map((k) => {
      const block = exps && exps[k];
      const runDir = block && block.run_dir ? block.run_dir : null;
      const extra = k === "E5" && block && block.status ? ` · status=${esc(block.status)}` : "";
      return `<tr><th scope="row">${k}</th><td>${runDir ? `<code>${esc(runDir)}</code>${extra}` : `<span class="muted">未发现可用产物</span>`}</td><td>${runDir ? `<span class="badge ok">已有真实产物</span>` : `<span class="badge neutral">缺失</span>`}</td><td>${runDir ? "指标与口径见实验中心" : "不虚构运行状态"}</td></tr>`;
    }).join("");

    const watermark = rawInc.watermark && rawInc.watermark.after
      ? `<div class="fresh-cell"><small>增量水位线（${esc(rawInc.watermark.field || "watermark")}）</small><strong>${esc(shortDate(rawInc.watermark.after))}</strong><span class="fresh-sub">历史批次 ${rawInc.run_dir ? `<code>${esc(rawInc.run_dir)}</code>` : ""}${rawInc.watermark.before ? ` · 之前 ${esc(shortDate(rawInc.watermark.before))}` : ""}</span></div>`
      : `<div class="fresh-cell"><small>增量水位线</small><strong>—</strong><span class="fresh-sub">未发现增量运行摘要</span></div>`;

    const missingNote = missing.length
      ? `<div class="note warn"><strong>缺少的产物：</strong>${missing.map(esc).join("、")}。已发现的记录照常列出；缺失项不显示运行状态。可用实验入口：<a href="#/experiments">实验中心</a>。</div>`
      : "";

    main.innerHTML = `
      ${PS.ui.pageHeader({
        eyebrow: "数据与方法 · PIPELINE",
        title: "运行台账",
        subtitle: "只读运行台账 · 历史快照 · 本项目无实时调度器。",
        chips: [PS.ui.snapshotChip(), PS.ui.chip(asOf ? `数据处理截至：${esc(asOf)}` : "数据处理截至：未提供"), e6GeneratedAt ? PS.ui.chip(`E6 分析生成于：${esc(e6GeneratedAt)}`) : ""],
        actions: `<a class="btn" href="#/governance">数据治理</a><a class="btn primary" href="#/experiments">实验中心 ${PS.icon("arrow", 16)}</a>`,
        caliber: "口径：运行记录取自运行目录名与 <code>metadata.json</code>（UTC 时间）·「数据处理截至」仅含 E1 / E2 / 增量时间，E6 分析生成时间单列 · 不显示实时心跳，本页不会发起采集或触发实验",
      })}
      <div class="note info"><strong>如实声明：</strong>本页是只读历史台账摘要，汇总磁盘上已有的采集、清洗、增量合并与 E6 分析记录；不提供实时调度、流式监控或运行心跳，也不会发起采集或触发实验。增量阶段与总览、数据治理共用同一证据判定（计数一致 ≠ 文件已核验）。</div>
      ${missingNote}
      <section class="card" aria-label="数据新鲜度（历史快照）">
        <div class="freshness">
          <div class="fresh-cell"><small>最新论文发布</small><strong>${esc(shortDate(dataset.max_published_at))}</strong><span class="fresh-sub">published_at 最大值</span></div>
          <div class="fresh-cell"><small>最新采集时间</small><strong>${esc(shortDate(dataset.latest_collected_at))}</strong><span class="fresh-sub">collected_at 最大值</span></div>
          <div class="fresh-cell"><small>正式语料规模</small><strong>${datasetCount != null ? fmtNum(datasetCount) : "—"}</strong><span class="fresh-sub">当前 clean 数据集</span></div>
          ${watermark}
        </div>
      </section>
      <section class="card" style="margin-top:18px" aria-labelledby="pipe-stage-title">
        <div class="card-title-row"><div><h2 id="pipe-stage-title">阶段轨道</h2><p class="card-sub">采集 → 清洗与去重 → 增量合并 → 研究分析 · 每段显示最近一次真实记录与本段判定</p></div></div>
        ${summary
          ? `<ol class="stage-track">${stageHtml}</ol>`
          : `<div class="note neutral">未发现运行产物或摘要不可用（${esc((summaryRes.error && summaryRes.error.message) || "摘要不可用")}）。${exps ? "下方实验记录仍按已有产物列出。" : "可在实验中心查看可用记录。"}</div>`}
      </section>
      <section class="card" style="margin-top:18px" aria-labelledby="pipe-exp-title">
        <div class="card-title-row"><div><h2 id="pipe-exp-title">实验记录索引（E1–E6）</h2><p class="card-sub">与实验中心同源 · 只列出最新一次已有真实产物的运行</p></div><a class="link" href="#/experiments">实验中心 →</a></div>
        ${exps
          ? `<div class="table-wrap"><table class="data-table">
              <thead><tr><th scope="col">实验</th><th scope="col">最新运行目录</th><th scope="col">产物</th><th scope="col">说明</th></tr></thead>
              <tbody>${expRows}</tbody>
            </table></div>`
          : `<div class="note neutral">实验记录接口不可用：${esc((expsRes.error && expsRes.error.message) || "未知错误")}</div>`}
      </section>`;
  }

  const states = {
    completed: "已完成", failed: "失败", partial: "部分完成", empty: "空结果",
    probe_only: "仅探测", unavailable: "证据不足", running: "记录为运行中", incomplete: "未完成",
  };
  const labels = {
    input_records:"输入", output_records:"输出", valid_records:"有效", invalid_records:"无效",
    duplicate_records:"重复", error_records:"读取错误", repaired_records:"修复后有效", previous_output:"续采前累计",
    received_records:"本次收到", records_seen:"扫描记录", requests_total:"请求", requests_failed:"请求失败",
    requests_successful:"请求成功", retries:"重试次数", http_success:"HTTP 成功", http_failed:"HTTP 失败",
    records_written_total:"写出总量", new_records:"新增", updated_records:"更新", merge_duplicate_records:"合并重复",
    delta_input_records:"增量输入", delta_valid_records:"增量有效", delta_invalid_records:"增量无效",
    delta_error_records:"增量读取错误", delta_dedup_duplicates:"批内重复", base_records:"基线", final_records:"合并输出",
    total_records:"总量", d0_records:"历史段", d1_records:"新增段", passed:"通过", failed:"失败", other:"其他",
    record_count:"论文", multi_topic_records:"多主题", repeats:"重复轮数", field:"水位字段", before:"合并前", after:"合并后",
    batch_size:"批大小", batch_sizes:"批大小", t0:"E4 对照切分时间", resumed:"断点续采",
    page_size:"每页条数", max_records:"记录上限", search_query:"查询条件", set_spec:"OAI 集合",
    date_from:"起始日期", date_to:"结束日期", min_interval_seconds:"请求间隔（秒）",
    timeout_seconds:"超时（秒）", max_retries:"重试上限", pbkdf2_iterations:"密钥派生迭代次数",
    keyword_top_k:"关键词数量", spot_check_samples:"抽查数量", spot_check_seed:"抽查随机种子",
  };
  const checks = {
    requests:"请求 = 成功 + 失败", http:"HTTP 请求 = 成功 + 失败", received:"收到 = 有效 + 无效",
    valid:"输入 = 有效 + 无效", dedup:"有效 = 输出 + 重复", collection_output:"累计输出 = 续采前累计 + 本次有效 − 重复",
    delta:"增量输入 = 有效 + 无效 + 读取错误", events:"增量有效 = 批内重复 + 新增 + 更新 + 合并重复",
    merge:"合并输出 = 基线 + 新增", merge_csv:"合并事件表与报告计数一致", split:"总量 = 历史段 + 新增段",
    paper_id_unique:"论文编号唯一", read_identity:"读取行数核对", input_identity:"报告输入核对", valid_identity:"报告有效条数核对",
    delta_identity:"报告增量输入核对", delta_valid_identity:"报告增量有效条数核对", merge_identity:"报告合并事件核对",
    final_identity:"报告输出核对", consistent:"各轮输出一致", digest_match:"往返摘要一致", git_pass:"Git 安全检查",
  };
  const stamp = value => esc(value ? value.replace("T"," ").replace(/Z$/, "") : "—");
  const link = params => PS.router.buildHash("pipeline", params);
  const badge = key => `<span class="badge ${key === "completed" ? "ok" : key === "failed" ? "bad" : key ? "warn" : "neutral"}">${esc(states[key] || "无记录")}</span>`;
  const metrics = obj => Object.entries(obj).map(([k,v])=>`${esc(labels[k] || k)} ${fmtNum(v)}`).join(" · ") || "—";
  const duration = r => r.duration_seconds == null ? "—" : fmtNum(r.duration_seconds) + " s";
  const code = text => `<code>${esc(text || "—")}</code>`;
  function list(data) {
    const entries = Object.entries(data);
    return entries.length ? `<dl class="log-facts">${entries.map(([k,v]) => {
      const text = Array.isArray(v) ? v.map(fmtNum).join(" / ") : typeof v === "boolean" ? (v ? "是" : "否")
        : typeof v === "number" ? fmtNum(v) : esc(v ?? "—");
      return `<div><dt>${esc(labels[k] || k)}</dt><dd>${text}</dd></div>`;
    }).join("")}</dl>` : '<p class="muted">未记录可展示的分项。</p>';
  }

  // 仅解释记录中实际出现的 HTTP 状态，不从分页偏移推断故障原因。
  function explainFailure(code) {
    if(code==null) return "未取得 HTTP 响应。请核对原始日志中的连接和超时记录。";
    if(code===403) return "服务端拒绝访问。请检查接口使用条件与请求配置，暂停重复请求。";
    if(code===429) return "请求过于频繁。请按服务端要求等待并降低采集频率。";
    if(code>=500 && code<600) return "服务端处理失败。请复查对应分页和时间窗，遵守退避重试限制。";
    if(code>=400 && code<500) return "请求未获接受。请核对查询参数、资源地址及访问条件。";
    return "该请求记录为失败。请查阅原始日志确认原因。";
  }

  function detail(r) {
    const times = {reported:"报告耗时", timestamps:"由起止时间相减，精度取决于时间戳", resumed:"本次续采用时，起止时间覆盖历史批次"};
    const failures = r.errors.map(e => `<li>${e.http == null ? "无 HTTP 状态码" : "HTTP " + fmtNum(e.http)} · ${fmtNum(e.count)} 次${e.start == null ? "" : " · 分页偏移 start=" + esc(e.start)}<br>${explainFailure(e.http)}</li>`);
    const nature = {real_arxiv_oai_pmh:"真实采集",real_arxiv_api:"真实采集",test_sample:"测试样例",
      mock:"模拟数据",synthetic:"人工样例",fixture:"测试夹具"};
    const inputs = r.inputs.map(i => `<li>${code(i.path || "路径未提供或未公开")}
      ${i.sha256 ? `<details><summary title="${esc(i.sha256)}">SHA-256 · ${esc(i.sha256.slice(0,12))}…</summary>${code(i.sha256)}</details>` : '<div class="muted">无摘要</div>'}</li>`);
    return `<div class="log-id">${code(r.run_id)} ${badge(r.status)}</div>
      <p>开始　${stamp(r.started_at)} UTC<br>结束　${stamp(r.finished_at)} UTC<br>
      耗时　${duration(r)} · ${times[r.duration_basis] || "未记录"}</p>
      ${r.experiment ? `<a class="btn" href="${esc(PS.router.buildHash("experiments",{exp:r.experiment,run:r.run_id}))}">查看该次 ${esc(r.experiment)} 实验报告</a>` : ""}
      ${r.parameters.resumed ? '<p class="note info">请求与输出按累计数列示。收到、有效和重复只统计本次续采。</p>' : ""}
      ${r.warnings.map(w=>`<p class="note warn">${esc(w)}</p>`).join("")}
      ${failures.length ? `<h3>失败请求</h3><p class="muted">按状态码提供排查建议，具体原因需结合原始日志判断。</p><ul class="note warn">${failures.join("")}</ul>` : ""}
      <h3>关键计数</h3>${list(r.counts)}
      ${Object.keys(r.checks).length ? `<h3>一致性与检查结果</h3><ul class="identities">${Object.entries(r.checks).map(([k,v]) =>
        `<li><span>${esc(checks[k] || k)}</span>${PS.checkMark(v)}</li>`).join("")}</ul>` : ""}
      <h3>运行参数</h3>${list(r.parameters)}
      <h3>数据与来源</h3><p>${esc(nature[r.data_nature] || "数据性质未标注")} · ${code(r.source_path)}</p>
      <h3>输入与报告记录的摘要</h3>${inputs.length ? `<ul class="log-files">${inputs.join("")}</ul>` : '<p class="muted">没有可展示的输入文件记录。</p>'}
      <h3>输出清单</h3>${r.outputs.length ? `<ul class="log-files">${r.outputs.map(p=>`<li>${code(p)}</li>`).join("")}</ul>` : '<p class="muted">未提供可公开的输出路径。</p>'}`;
  }

  function overview(status) {
    const f = status.freshness, w = status.watermark, inc = PS.incrementalState(status.incremental);
    const item = (name,value,sub) => `<div class="fresh-cell"><small>${name}</small><strong>${esc(value)}</strong><span class="fresh-sub">${esc(sub)}</span></div>`;
    const pub = status.publication;
    return `<section class="card log-overview" aria-label="当前数据时间范围"><div class="freshness">
      ${item("最新论文发布",shortDate(f.latest_published_at),"按发布日期")}
      ${item("最新采集",shortDate(f.latest_collected_at),"按当前论文的采集时间")}
      ${item("当前平台语料",fmtNum(f.record_count),"已加载的论文数")}
      ${item("增量水位线",shortDate(w.value),inc.linkLabel)}
      </div><div class="log-dates"><span>数据处理截至 ${stamp(status.processing_as_of)}</span>
      <span>E6 分析生成于 ${stamp(status.e6_generated_at)}</span>
      ${pub ? `<span>静态发布记录 ${esc(pub.date)}（${esc(pub.decision)}）</span>` : ""}
      </div></section>
      <section class="card log-latest"><div class="card-title-row"><div><h2>各阶段最近运行</h2>
      <p class="card-sub">按开始时间选取，点击查看详情。增量水位线与 E4 实验切分时间分别记录。</p></div></div>
      <div class="log-stages">${status.stages.map(s => `<div><div class="log-heading"><b>${esc(s.name)}</b>${badge(s.status)}</div>
        ${s.last_run_id ? `<a href="${esc(link({stage:s.stage,run:s.last_run_id}))}" aria-label="查看${esc(s.name)}最近运行">${stamp(s.at)}</a>
        <small>${metrics(s.summary)}</small>` : '<small>没有可排序记录</small>'}</div>`).join("")}</div></section>`;
  }

  // 按真实路径的上游、当前节点、下游绘制有向无环图的局部视图。
  // 点击相邻节点可继续追踪，详情仍复用按运行编号校验的原有入口。
  function mountFlow(main,status,runs,params,token) {
    const host=main.querySelector("#flow");
    const edges=status.flow_edges || [];
    const index=new Map(runs.map(r=>[r.run_id,r]));
    const connected=new Set(edges.flatMap(e=>[e.source,e.target]));
    let current=([params.run,...runs.filter(r=>r.stage==="incremental" && connected.has(r.run_id)).map(r=>r.run_id),
      ...connected,...index.keys()]).find(id=>index.has(id));
    if (!current) { host.hidden=true; return; }
    const cards=(items,field)=>items.map(edge=>{
      const r=index.get(edge[field]);
      const uncertain=edge.relation==="resumed_overlap";
      return r ? `<button class="flow-item${uncertain?" flow-uncertain":""}" data-flow="${esc(r.run_id)}" title="${esc(edge.path)}">
        <b>${esc(r.name)}</b> · ${duration(r)}
        <small>${esc(edge.path.split("/").pop())}</small>
        ${uncertain?"<small>同路径续采 · 版本待核验</small>":""}</button>` : "";
    }).join("") || '<div class="flow-empty">无明确路径关联</div>';
    const side=(items,field)=>cards(items.slice(0,5),field)+(items.length>5
      ? `<details><summary>展开其余 ${items.length-5} 项</summary>${cards(items.slice(5),field)}</details>` : "");
    function render() {
      const r=index.get(current);
      const upstream=edges.filter(e=>e.target===current);
      const downstream=edges.filter(e=>e.source===current);
      host.innerHTML=`<div class="card-title-row"><div><h2>运行链路</h2>
        <p class="card-sub">按文件路径和时间顺序连接。点选上下游节点继续追踪，路径相同不能证明文件内容一致。</p></div>
        <select aria-label="追踪运行" id="flow-choice">${runs.map(x=>`<option value="${esc(x.run_id)}" ${x.run_id===current?"selected":""}>${esc(x.name)} · ${esc(x.run_id)}</option>`).join("")}</select></div>
        <div class="flow-layout">
          <div><h3>上游 · ${upstream.length}</h3>${side(upstream,"source")}</div>
          <span class="flow-arrow" aria-hidden="true">→</span>
          <div class="flow-focus"><h3>${esc(r.name)}</h3>${badge(r.status)} · ${duration(r)}
          <p>${esc(current)}</p><strong>${metrics(r.key_metrics)}</strong>
          <a class="btn small primary" id="flow-open" href="${esc(link({run:current}))}">查看输入、输出与检查</a></div>
          <span class="flow-arrow" aria-hidden="true">→</span>
          <div><h3>下游 · ${downstream.length}</h3>${side(downstream,"target")}</div>
        </div>
        <p class="card-sub">仅关联唯一且已完成的上游运行。续采结束晚于下游开始的记录以虚线标出，仅作查证线索。其他时间冲突或来源不唯一时不连线。历史增量输出核验请见<a href="#/governance">数据治理</a>。</p>`;
      host.querySelector("#flow-choice").onchange=e=>{current=e.target.value;render();host.querySelector("select").focus({preventScroll:true});};
      host.querySelectorAll("[data-flow]").forEach(btn=>btn.onclick=()=>{
        current=btn.dataset.flow; render(); host.querySelector("#flow-open").focus({preventScroll:true});
      });
    }
    render();
    const out=main.querySelector("#flow-check-result"), btn=main.querySelector("#flow-check");
    btn.onclick=async()=>{
      btn.disabled=true;
      out.textContent="正在检查…";
      try {
        if (PS.STATIC) {
          const response=await fetch("data/bundle.json",{cache:"no-store"});
          if (!response.ok) throw new Error("无法读取最新发布记录");
          const next=await response.json();
          if (!next.generated_at) throw new Error("缺少构建时间");
          if (PS.router.stale(token)) return;
          const original=await PS.loadStaticBundle();
          out.textContent=next.generated_at===original.generated_at ? "当前为最新返回的快照 · "+stamp(original.generated_at)+" UTC" : "发布快照已变更，请刷新页面加载。";
        } else {
          await PS.api("/api/pipeline/status?refresh=true");
          if (!PS.router.stale(token)) { PS.toast("运行档案已检查，论文与治理仍为启动快照。","ok"); PS.router.refresh(); }
        }
      } catch(err) { out.textContent="检查失败 · "+err.message; }
      finally { btn.disabled=false; }
    };
  }

  function mountMerges(host, runs, selected) {
    // 台账按开始时间倒序返回。只回放有真实采集标记的已完成批次。
    const batches = runs.filter(r=>r.stage==="incremental" && r.status==="completed" &&
      ["real_arxiv_api","real_arxiv_oai_pmh"].includes(r.data_nature) && r.started_at).reverse();
    if (!batches.length) {
      host.querySelector(".replay-output").textContent = "暂无可回放的真实合并批次，请在运行记录中核对数据性质、状态和时间。";
      return;
    }
    const selectedIndex = batches.findIndex(r=>r.run_id===selected);
    PS.ui.replay(host, batches.map((r,i)=>`${i+1} / ${batches.length} · ${r.run_id}`), async i=>{
      const batch = batches[i], id = batch.run_id;
      const r = await PS.api("/api/pipeline/runs/"+encodeURIComponent(id));
      if (["run_id","started_at","data_nature","status","stage"].some(k=>r[k]!==batch[k]))
        throw Error("批次与台账不符，请刷新运行档案。");
      const {counts:c, checks:v, parameters:w} = r;
      const count = k => fmtUnknown(c[k]);
      const check = k => `<span>${esc(checks[k])} ${PS.checkMark(v[k])}</span>`;
      return `<div class="log-heading"><b>${stamp(r.started_at)} UTC · ${duration(r)}</b>
          <a href="${esc(link({run:id}))}">核对该批来源与检查</a></div>
        <div class="replay-values">
          <div>基线论文<strong>${count("base_records")}</strong></div>
          <div>增量输入<strong>${count("delta_input_records")}</strong></div>
          <div>其中新增<strong>${count("new_records")}</strong></div>
          <div>合并输出<strong>${count("final_records")}</strong></div>
        </div>
        <p>有效 ${count("delta_valid_records")} · 无效 ${count("delta_invalid_records")} · 读取错误 ${count("delta_error_records")}。
          有效记录中，批内重复 ${count("delta_dedup_duplicates")}，更新 ${count("updated_records")}，合并重复 ${count("merge_duplicate_records")}。只有新增会增加论文数。</p>
        <div class="replay-checks">${["delta","events","merge","merge_csv","paper_id_unique"].map(check).join("")}</div>
        ${r.warnings.map(warning=>`<p class="note warn">${esc(warning)}</p>`).join("")}
        <p class="card-foot">合并水位（${esc(w.field || "字段缺失")}） ${timeRange(w.before,w.after)}。计数核对不能证明文件相同，输出摘要见<a href="#/governance">数据治理</a>。</p>`;
    }, Math.max(0,selectedIndex));
  }

  function table(rows, params) {
    return `<table class="data-table log-table"><thead><tr><th>阶段与运行编号</th><th>状态</th><th>开始时间 · UTC</th>
      <th>耗时</th><th>关键指标</th><th>来源文件</th></tr></thead><tbody>
      ${rows.map(r=>`<tr data-run="${esc(r.run_id)}">
        <th scope="row"><a href="${esc(link({...params,run:r.run_id}))}">${esc(r.name)}</a><small>${esc(r.run_id)}</small></th>
        <td>${badge(r.status)}${r.status==="completed" && r.attention ? '<small class="log-warning">需关注</small>' : ""}</td>
        <td>${stamp(r.started_at)}</td><td>${duration(r)}${r.duration_basis==="resumed" ? "<small>本次续采</small>" : r.duration_basis==="timestamps" ? "<small>起止差</small>" : ""}</td>
        <td>${metrics(r.key_metrics)}</td><td title="${esc(r.source_path)}">${esc(r.source_path?.split("/").pop() || "—")}</td>
      </tr>`).join("")}</tbody></table>`;
  }

  function bind(main, token, params) {
    const dialog = main.querySelector("dialog");
    const change = (key,value) => { location.hash = link({...params, [key]:value, run:null}); };
    main.querySelector("#log-stage").onchange = e=>change("stage",e.target.value);
    main.querySelector("#log-status").onchange = e=>change("status",e.target.value);
    let origin = null;
    dialog.onclose = () => {
      if (PS.router.stale(token)) return;
      PS.router.setHash(link({...params,run:null}),{replace:true});
      origin?.focus({preventScroll:true});
    };
    dialog.onclick = event => {
      if (event.target === dialog && event.clientX < dialog.getBoundingClientRect().left) dialog.close();
    };
    const open = async (id, anchor) => {
      origin = anchor;
      const content = dialog.querySelector(".log-content");
      const title = dialog.querySelector("h2");
      title.textContent = "运行详情";
      content.innerHTML = '<p role="status">正在读取运行记录…</p>';
      dialog.showModal();
      dialog.scrollTop = 0;
      try {
        const data = await PS.api("/api/pipeline/runs/"+encodeURIComponent(id));
        if (PS.router.stale(token) || !dialog.open || dialog.dataset.run !== id) return;
        title.textContent = data.name;
        content.innerHTML = detail(data);
      } catch (err) {
        if (dialog.dataset.run === id) content.innerHTML = PS.router.errorView(err);
      }
    };
    main.querySelectorAll("tr[data-run]").forEach(tr=>{
      tr.onclick = event=>{
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const a = tr.querySelector("a");
        PS.router.setHash(a.hash);
        dialog.dataset.run = tr.dataset.run;
        open(tr.dataset.run,a);
      };
    });
    if (params.run) {
      dialog.dataset.run = params.run;
      open(params.run,main.querySelector('tr[data-run="'+params.run+'"] a'));
    }
  }

  PS.views.pipeline = async function(main, token) {
    await PS.loadMeta();
    let status;
    try {
      status = await PS.api("/api/pipeline/status");
    } catch (error) {
      if (error.status === 404) return renderLegacy(main, token);
      throw error;
    }
    if (PS.router.stale(token)) return;
    const {params,issues} = PS.router.currentRoute();
    const data = await PS.api("/api/pipeline/runs");
    if (PS.router.stale(token)) return;
    const rows = data.runs.filter(r=>(!params.stage || params.stage===r.stage) && (!params.status || (params.status==="attention" ? r.attention : r.status===params.status)));
    const option = (key,text,current)=>`<option value="${esc(key)}" ${key===current ? "selected" : ""}>${esc(text)}</option>`;
    main.innerHTML = PS.ui.pageHeader({
      title:"运行台账",
      subtitle:`只读历史快照 · 非实时 · 最近记录 ${stamp(status.as_of)} UTC`,
      actions:'<a class="btn" href="#/governance">数据治理</a><a class="btn primary" href="#/experiments">实验中心</a>',
    }) + `<div class="grid log-page">${status.warnings.map(w=>`<div class="note warn">${esc(w)}</div>`).join("")}
      ${issues.length ? '<div class="note warn">已忽略无效的筛选条件或运行编号。</div>' : ""}
      <div class="lib-ops"><button class="btn small" id="flow-check" ${!data.runs.length?"disabled":""}>${PS.STATIC?"检查发布更新":"刷新运行档案"}</button>
        <span class="muted" role="status" id="flow-check-result">${PS.STATIC?"仅检查已发布的快照，不连接采集进程。":"重新读取落盘记录，10 秒内复用检查结果。论文与治理保持启动快照。"}</span></div>
      ${overview(status)}
      <section id="merge-replay" class="card replay">
        <div class="card-title-row"><h2>增量合并回放 · 历史运行</h2>
          <a class="btn small" href="#/experiments?exp=E4">查看 E4 逐轮对照 →</a></div>
        <p class="card-sub">按开始时间回放已完成的真实批次，独立于下方筛选。部分运行复用了相同基线或输入，新增量不能跨批累加。当前快照 ${fmtUnknown(status.freshness.record_count)} 篇。</p>
        <div class="replay-controls"></div><div class="replay-output" aria-live="polite"></div>
      </section>
      <section class="card" id="flow" aria-label="运行链路"></section>
      <section class="card log-history"><div class="card-title-row">
      <div><h2>运行记录 <span class="meta">${rows.length} / ${status.total}</span></h2>
      <p class="card-sub">按开始时间倒序，缺失时间排在末尾。包含重复运行与探测。</p></div>
      <div class="log-tools"><select aria-label="筛选阶段" id="log-stage"><option value="">全部阶段</option>
      ${status.stages.map(s=>option(s.stage,s.name+"（"+s.count+"）",params.stage)).join("")}</select>
      <select aria-label="筛选状态" id="log-status"><option value="">全部状态</option>
      ${Object.entries({attention:"需关注",...states}).map(([k,v])=>option(k,v,params.status)).join("")}</select>
      <a href="#/pipeline">重置</a></div></div>
      ${rows.length ? table(rows,params) : `<p class="note neutral">${status.total ? "没有符合条件的运行记录。请调整阶段或状态。" : "未发现运行产物。"}</p>`}</section></div>
      <dialog class="log-dialog" aria-labelledby="log-title">
        <form method="dialog"><h2 id="log-title">运行详情</h2><button class="btn small" autofocus>关闭</button></form>
        <div class="log-content"></div></dialog>`;
    mountMerges(main.querySelector("#merge-replay"),data.runs,params.run);
    mountFlow(main,status,data.runs,params,token);
    bind(main, token, params);
  };
})();
