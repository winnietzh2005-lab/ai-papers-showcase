/* PaperScope · 实验中心。每个报告只使用所选运行的实测记录。 */
(function () {
  "use strict";
  const PS = window.PS;
  const { esc, fmtNum: num, fmtShare: share, fmtPct: pct, shortDate } = PS;
  const names = {
    E1: "采集成功率与耗时", E2: "清洗与去重", E3: "批次大小对照",
    E4: "全量重算与增量更新", E5: "AES-GCM 与安全测试", E6: "研究主题与时间趋势",
  };
  const states = {
    completed: "已完成", failed: "运行失败", probe_only: "仅探测", running: "运行中",
    partial: "部分完成", incomplete: "未完成", unavailable: "证据缺失或冲突", legacy: "旧版摘要",
  };
  const units = {
    duration_seconds: "墙钟耗时 (s)", peak_memory_mib: "分配峰值 (MiB)",
    cpu_seconds: "CPU 时间 (s)", throughput_records_per_second: "吞吐量 (条/s)",
  };
  const label = g => ({no_batching:"无分批", full_path:"全量", incremental_path:"增量"})[g] || num(g);
  const href = (exp, run) => esc(PS.router.buildHash("experiments", {exp, run}));
  const body = (question, conclusion, content, note) => ({question, conclusion, content, note});
  const rqBlock = q => ({text:q, html:`<div class="exp-rq"><span class="exp-label">研究问题</span><p>${esc(q)}</p></div>`});
  const conclusionBlock = text => ({text:text, html:`<div class="exp-conclusion"><span class="exp-label exp-label-ok">实测结论</span><p>${esc(text)}</p></div>`});
  const verdict = value => value === true ? "通过" : value === false ? "未通过" : "待核验";
  const fold = (title, html) => `<details class="fold"><summary>${esc(title)}</summary><div class="fold-body">${html}</div></details>`;

  function table(headers, rows) {
    return `<div class="table-wrap"><table class="data-table"><thead><tr>${headers.map(h =>
      `<th scope="col">${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(([first, ...rest]) =>
      `<tr><th scope="row">${esc(first)}</th>${rest.map(v => `<td>${esc(v ?? "—")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  function reportText(exp, d) {
    switch (exp) {
      case "E1": {
        const s = d.settings;
        return body(rqBlock("限速与重试条件下，哪些请求失败了？"),
          conclusionBlock(`最终 HTTP 成功率 ${share(d.http_success, d.requests_total, 2)}（${num(d.http_success)}/${num(d.requests_total)}），写入 ${num(d.records_written_total)} 条。每请求墙钟中位 ${num(d.wall.median)} s。`),
          table(["查询", "请求数", "写入条数", "失败偏移量 / 状态码 / 重试次数"], d.queries.map(q =>
            [q.label, q.requests, num(q.output_records), q.failures.map(f => [f.start, f.status_code, f.retries].map(v => v ?? "—").join(" / ")).join("、") || "—"])) +
          `<p>HTTP 分布 ${esc(Object.entries(d.codes).map(([k,v]) => `${k} × ${v}`).join(" · "))}，重试挽回 ${num(d.retry_recovery_count)} 次。</p>`,
          `每页 ${num(s.page_size)} 条，最小间隔 ${num(s.min_interval_seconds)} s，最多重试 ${num(s.max_retries)} 次。按 manifest 统计，续采可复用历史请求。分页失败计入分母，无法据此推断全站可靠性。`);
      }
      case "E2":
        return body(rqBlock("规范化与按 paper_id 去重后，保留了多少条记录？"),
          conclusionBlock(`输入 ${num(d.input_records)} 条，输出 ${num(d.output_records)} 条。重复 ${num(d.duplicate_records)} 条，占有效记录的 ${share(d.duplicate_records, d.valid_records, 2)}。`),
          `<p>有效 ${num(d.valid_records)} · 修复 ${num(d.repaired_records)} · 无效 ${num(d.invalid_records)} · 读取错误 ${num(d.error_records)}</p>` +
          table(["字段", "清洗前完整率", "清洗后完整率"], Object.keys(d.raw).map(k => [k, pct(d.raw[k], 2), pct(d.clean[k], 2)])),
          "修复计数与保留计数可重叠。字段存在不代表内容正确。此处只统计该次清洗输出。");
      case "E3": {
        const base = d.stats.no_batching;
        const others = d.groups.filter(g => g !== "no_batching").map(g => d.stats[g].peak_memory_mib.median);
        const range = base && others.length
          ? `无分批峰值中位 ${num(base.peak_memory_mib.median)} MiB，分批为 ${num(Math.min(...others))}–${num(Math.max(...others))} MiB。`
          : `测量 ${d.groups.length} 个配置，缺少完整的分批与无分批对照。`;
        return body(rqBlock("批大小如何影响内存、CPU 时间和吞吐量？"),
          conclusionBlock(d.consistent ? `${range}${d.samples.length} 份输出 SHA-256 一致。` : "输出摘要或条数不一致，请先排查各轮输出，暂停性能结论。"),
          `<p>固定 clean 输入 · 每档 ${num(d.repeats)} 轮 · 首轮输出 ${num(d.samples[0].output_records)} 条。吞吐量按输出条数除以当轮墙钟耗时计算。</p>`,
          "按轮次交错执行，包含批处理管线读写。各档的输出文件按 SHA-256 比对。仅对当前输入与环境有效。");
      }
      case "E4": {
        const full = d.stats.full_path.duration_seconds.median;
        const inc = d.stats.incremental_path.duration_seconds.median;
        const diff = inc - full;
        const times = new Map(d.samples.map(row => [row.group + row.repeat, row.duration_seconds]));
        const faster = d.comparisons.filter(c =>
          times.get("incremental_path" + c.repeat) < times.get("full_path" + c.repeat)).length;
        const delta = diff === 0 ? "两路径中位耗时相同" :
          `增量${diff > 0 ? "多用" : "少用"} ${num(Math.abs(diff))} s${full > 0 ? `（${pct(Math.abs(diff)/full)}）` : ""}${diff > 0 ? "，未获得耗时优势" : ""}`;
        const s = d.data_scale;
        return body(rqBlock("复用已有的 D0 清洗结果时，增量与全量的成本和输出有何差异？"),
          conclusionBlock(d.consistent ? `全量中位 ${num(full)} s，增量中位 ${num(inc)} s。${delta}。${d.repeats} 轮中有 ${faster} 轮增量更快。各轮输出逐记录、逐字段一致。` :
            "两路径输出不一致，请核对逐轮差异，暂停性能结论。"),
          `<p>按发布时间切分于 <code>${esc(d.t0)}</code>。共 ${num(s.total_records)} 条，历史 D0 ${num(s.d0_records)} 条，新增窗口 D1 ${num(s.d1_records)} 条（${share(s.d1_records,s.total_records)}），其中时间未定 ${num(s.undetermined_records)} 条。读取错误 ${num(s.read_errors)} 条。</p>` +
          table(["轮次", "全量输出", "增量输出", "缺失", "新增", "字段差异", "一致性"], d.comparisons.map(c =>
            [c.repeat, num(c.left_records), num(c.right_records), c.missing_in_right, c.added_in_right, c.changed_fields, verdict(c.consistent)])),
          `${d.design ? "各轮交替安排全量和增量的先后次序" : "每轮先全量清洗，再清洗 D1 并合并"}，排除 D0 首次清洗（未跟踪内存，参考 ${num(d.d0_seconds)} s）。按 paper_id 检查唯一性与字段，行序可使文件摘要不同。本次离线切分不代表网络增量采集成本。`);
      }
      case "E5":
        return body(rqBlock("安全测试、加解密往返与 Git 排除检查结果如何？"),
          conclusionBlock(`安全测试套件 ${num(d.passed)} passed / ${num(d.failed)} failed，往返摘要校验${verdict(d.digest_match)}，Git 排除检查${verdict(d.git_pass)}。`),
          table(["测量项", "记录值"], [
            ["输入字节数", num(d.smoke.source_size_bytes)], ["加解密冒烟耗时 (s)", num(d.smoke.elapsed_seconds)],
            ["PBKDF2 迭代次数", num(d.smoke.iterations)], ["微基准样本数", num(d.micro.samples)],
            ["一次性调用总耗时 (s)", num(d.micro.one_off_total_seconds)], ["复用密钥总耗时 (s)", num(d.micro.reused_total_seconds)],
          ]), "安全测试数对应该次历史运行。单进程微基准未计 SQLite I/O。演示身份请求头可伪造，不能提供生产认证。");
      case "E6": {
        const state = {verified:"来源已核验", mismatch:"历史快照，与当前数据集不匹配", unverified:"来源待核验"}[d.source];
        return body(rqBlock("样本覆盖哪些主题和时间窗口？"),
          conclusionBlock(`${state || "来源不可用"}。${shortDate(d.window[0])} 至 ${shortDate(d.window[1])} 共 ${num(d.record_count)} 条，其中 ${num(d.multi_topic_records)} 条命中多个主题。`),
          table(["主题", "记录数", "样本占比"], Object.entries(d.topics).map(([k,v]) =>
            [PS.topicLabel(k), num(v), share(v,d.record_count,2)])) + `<p>标题高频词（至多五项） · ${esc(d.keywords.join("、"))}</p>`,
          "分类与关键词组独立计数，占比之和可能超过 100%。定向采集和分页限制使样本无法代表整个学界。");
      }
    }
  }

  function bars(d, key) {
    const values = d.groups.map(g => d.stats[g][key].median);
    const max = Math.max(...values);
    return `<div class="bench-bars" aria-label="${esc(units[key])}">${values.map((value,i) =>
      `<div><span>${esc(label(d.groups[i]))}</span><span class="bench-track"><i style="width:${max > 0 ? 100*value/max : 0}%"></i></span><b>${num(value)}</b></div>`).join("")}</div>`;
  }

  function chart(d, key) {
    const base = d.stats.no_batching || d.stats.full_path;
    const ref = base?.[key].median;
    return bars(d,key) + table(["配置", "中位数", "相对基线", "Q1", "Q3", "IQR", "最小", "最大"],
      d.groups.map(g => {
        const s = d.stats[g][key];
        const change = ref > 0 ? (s.median - ref)/ref : null;
        return [label(g), num(s.median), base === d.stats[g] ? "基线" : change == null || !d.consistent ? "—" :
          (change > 0 ? "+" : "") + pct(change,2), ...[s.q1,s.q3,s.iqr,s.min,s.max].map(num)];
      }));
  }

  function designSummary(d) {
    if (!d.design) return "";
    const {seed, warmup, rounds, resamples} = d.design;
    const interval = x => [num(x.median), `${num(x.low)} 至 ${num(x.high)}`];
    const times = d.groups.map(g => [label(g), ...interval(d.stats[g].duration_seconds.ci)]);
    if (d.paired && d.consistent) times.push(["同轮增量 − 全量", ...interval(d.paired)]);
    const sequence = items => items.map(label).join(" → ");
    return `<div class="bench-design"><h3>耗时不确定性 · ${rounds.length} 轮</h3>
      ${table(["配置", "中位数 (s)", "95% Bootstrap 区间 (s)"], times)}
      <p class="card-foot">每组先预热一次，预热结果单独保存。正式轮次按区组随机轮换顺序，种子 ${seed}。从正式轮次有放回抽样 ${num(resamples)} 次，取中位数分布的 2.5% 与 97.5% 分位。${d.paired ? "同轮差值先相减再取中位数。" : ""}轮数少，区间仅供描述本机波动。</p>
      ${fold("核对执行顺序",table(["轮次","从先到后"],[["预热",sequence(warmup)], ...rounds.map((order,i)=>[i+1,sequence(order)])]))}</div>`;
  }

  function benchmark(d) {
    const available = Object.keys(units).filter(k => d.stats[d.groups[0]][k]);
    const initial = d.stats.full_path ? "duration_seconds" : "peak_memory_mib";
    return `<section class="card">
      <div class="card-title-row"><h2>性能对照 · 中位数</h2><div class="bench-actions">${available.map(k =>
        `<button class="btn small" data-measure="${k}" aria-pressed="${k===initial}">${units[k]}</button>`).join("")}</div></div>
      <div id="bench-chart" aria-live="polite">${chart(d,initial)}</div>
      <p class="card-foot">相对变化 =（本组中位数 − 基线中位数）÷ 基线中位数。各指标独立从零绘制。${available.includes("cpu_seconds") ? "CPU 为进程累计时间。" : "此运行未测 CPU 时间。"}${available.includes("peak_memory_mib") ? "tracemalloc 跟踪 Python 分配，会影响计时，峰值不等于进程总内存。" : "此运行未跟踪内存。"}</p>
      ${designSummary(d)}
      ${fold("逐轮测量 · " + d.samples.length + " 条", table(["配置","轮次",...available.map(k=>units[k]),"输出条数","SHA-256 前缀"],
        d.samples.map(r=>[label(r.group), r.repeat,...available.map(k=>r[k]),num(r.output_records),r.clean_sha256.slice(0,12)])))}
    </section>`;
  }

  function metadata(r) {
    const env = r.environment || {};
    const values = obj => Object.entries(obj || {}).filter(([,v])=> v!=null).map(([k,v])=>`${k} ${v}`).join(" · ") || "未记录";
    const hashes = r.detail?.input_sha256 || [];
    return fold("实验方法与来源", `<dl class="bench-meta">
      <dt>运行目录</dt><dd><code>data/results/${esc(r.exp)}/${esc(r.run)}/</code></dd>
      <dt>证据文件</dt><dd>${esc(r.files?.join(" · ") || "未找到")}</dd>
      <dt>开始 / 结束</dt><dd>${esc(r.started || "—")} / ${esc(r.finished || "—")}</dd>
      <dt>运行环境</dt><dd>${esc(env.os || "—")} · ${esc(env.machine || "—")} · ${num(env.cpu_count)} 逻辑处理器 · Python ${esc(env.python_version || "—")}</dd>
      <dt>依赖</dt><dd>${esc(values(env.dependencies))}</dd>
      <dt>版本</dt><dd><code>${esc(env.commit || "未记录")}</code> ${env.dirty === true ? "（含未提交修改）" : env.dirty === false ? "（工作区干净）" : ""}</dd>
      <dt>主要参数</dt><dd>${esc(values(r.parameters))}</dd>
      ${r.detail?.samples ? `<dt>计时与统计</dt><dd>单机 Python · time.perf_counter 墙钟${env.cpu_timer ? " · " + esc(env.cpu_timer) : ""}。${r.detail.design ? "另存预热轮，" : "保留首轮，"}以 statistics.quantiles 的 exclusive 法计算四分位数。IQR = Q3 − Q1。</dd>` : ""}
      <dt>输入 SHA-256</dt><dd>${hashes.map(h=>`<code>${esc(h || "未记录")}</code>`).join("<br>") || "未记录"}</dd>
    </dl>`);
  }

  function overview(history) {
    return `<div class="grid cols-2 bench-index">${["E3","E4","E1","E2","E5","E6"].map(exp => {
      const runs = history[exp] || [];
      const r = runs[0], d = r?.detail;
      const metric = exp === "E3" ? "peak_memory_mib" : "duration_seconds";
      const preview = d?.stats ? `<div class="card-sub">${units[metric]} · 中位数 · 每组 ${d.repeats} 轮${d.samples[0].peak_memory_mib != null ? " · 已启用内存跟踪" : ""}</div>${bars(d,metric)}` : "";
      return `<section class="card exp-card">
        <div class="card-title-row"><h2><span>${exp}</span> ${names[exp]}</h2>
        <span class="badge ${d && d.consistent !== false ? "ok":"warn"}">${r ? d?.consistent === false ? "输出不一致" : states[r.status] : "待运行"}</span></div>
        ${preview}<p>${d ? esc(reportText(exp,d).conclusion.text) : r ? "当前运行无可用结论，可查看历史记录。" : "暂无运行目录。"}</p>
        <div class="bench-link"><span class="meta">${esc(PS.runDate(r?.run) || "—")} · ${runs.length} 次记录</span>
        ${r ? `<a class="link" href="${href(exp,r.run)}">查看 ${exp} 报告 →</a>` : ""}</div></section>`;
    }).join("")}</div>`;
  }

  function save(name, type, text) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], {type}));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function exportRows(r) {
    const keys = ["group","repeat",...Object.keys(units),"output_records","clean_sha256"];
    const rows = [["experiment","run",...keys], ...r.detail.samples.map(row =>
      [r.exp,r.run,...keys.map(k=>row[k] ?? "")])];
    save(`PaperScope-${r.run}.csv`, "text/csv;charset=utf-8", "\uFEFF" + rows.map(line=>line.join(",")).join("\r\n"));
  }

  function detail(main, exp, runs, run) {
    const r = run ? runs.find(item=>item.run===run) : runs[0];
    if (!r) {
      main.insertAdjacentHTML("beforeend", `<p class="note warn">未找到指定运行，请核对实验编号和运行目录。</p>`);
      return;
    }
    const d = r.detail;
    const info = d && reportText(exp,d);
    const controls = `<div class="card bench-controls"><label>运行历史
      <select id="bench-history">${runs.map(item =>
        `<option value="${esc(item.run)}" ${item===r?"selected":""}>${esc(item.run)} · ${states[item.status]}</option>`).join("")}</select></label>
      <div class="bench-actions">${d?.samples ? '<button class="btn" id="bench-csv">逐轮 CSV</button>' : ""}
      <button class="btn primary" id="bench-json">${PS.icon("download",16)} 导出报告 JSON</button></div></div>`;
    const nature = r.data_nature && r.data_nature !== "real_arxiv_api"
      ? `<p class="note warn">输入标记 ${esc(r.data_nature)}，请单独解读。</p>` : "";
    main.insertAdjacentHTML("beforeend", `<div class="bench-detail">${controls}${nature}
      ${!d ? `<p class="note warn">${states[r.status]}，本次运行不提供实测结论。请选择其他记录。</p>` :
        `<section class="card exp-card">${info.question.html}${info.conclusion.html}
          <div class="bench-body">${info.content}</div><p class="card-foot">${esc(info.note)}</p></section>
        ${d.stats ? benchmark(d) : ""}`}
      ${metadata(r)}</div>`);
    main.querySelector("#bench-history").onchange = ev => {
      location.hash = PS.router.buildHash("experiments", {exp,run:ev.target.value});
    };
    main.querySelector("#bench-json").onclick = () => save(`PaperScope-${r.run}.json`, "application/json",
      JSON.stringify({...r,title:names[exp],question:info?.question.text, conclusion:info?.conclusion.text, limitations:info?.note, units:d?.samples ? units : undefined},null,2));
    if (!d?.samples) return;
    main.querySelector("#bench-csv").onclick = () => exportRows(r);
    const buttons = main.querySelectorAll("[data-measure]");
    buttons.forEach(btn=>btn.onclick = () => {
      buttons.forEach(b=>b.setAttribute("aria-pressed", String(b===btn)));
      main.querySelector("#bench-chart").innerHTML = chart(d,btn.dataset.measure);
    });
  }

  function legacy(data) {
    return `<p class="note">此版本仅提供各实验摘要。查看历史和逐轮指标需更新静态包或服务。</p>
      <div class="grid cols-2">${Object.entries(names).filter(([exp])=>data?.[exp]).map(([exp,title])=>{
        const d = data[exp];
        const metrics = {
          E1: `HTTP 成功率 ${pct(d.metrics?.final_http_success_rate,2)}`,
          E2: `输入 ${num(d.input_records)} 条，输出 ${num(d.output_records)} 条`,
          E3: Object.entries(d.per_config || {}).map(([k,v])=>`${label(k)} · ${num(v.duration_median_s)} s / ${num(v.peak_memory_median_mib)} MiB`).join("，"),
          E4: `全量 ${num(d.per_method?.full_path?.durations_seconds?.median)} s，增量 ${num(d.per_method?.incremental_path?.durations_seconds?.median)} s，逐记录一致性${verdict(d.consistency?.all_rounds_consistent)}`,
          E5: `${num(d.pytest?.passed)} passed / ${num(d.pytest?.failed)} failed`,
          E6: `样本数 ${num(d.record_count)} 条`,
        };
        return `<section class="card"><h2>${exp} ${title}</h2>${esc(metrics[exp])}<p class="meta">${esc(d.run_dir)}</p></section>`;
      }).join("")}</div>`;
  }

  PS.views = PS.views || {};
  PS.views.experiments = async function(main, token) {
    await PS.loadMeta();
    const data = await PS.api("/api/experiments?history=1");
    if (PS.router.stale(token)) return;
    const {params, issues} = PS.router.currentRoute();
    const exp = params.exp;
    const invalid = issues.length || (params.run && !exp);
    main.innerHTML = PS.ui.pageHeader({
      eyebrow: "数据与方法 · EXPERIMENTS", title: exp ? `${exp} ${names[exp]}` : "实验中心",
      subtitle: exp ? "按运行目录查看实验条件、结果与可复现证据。" : "先看批处理和增量更新的性能，再按运行记录查阅六组实验。",
      actions: (exp === "E5" ? '<a class="btn" href="#/governance">数据治理</a>' : "")
        + (exp || invalid ? '<a class="btn" href="#/experiments">← 全部实验</a>' : ""),
      caliber: "单机 Python 实验 · 各卡采用各自最新目录，历史输入规模与测量工具可能不同，请在同次运行内比较。",
    });
    if (invalid) main.insertAdjacentHTML("beforeend", `<p class="note warn">实验链接参数无效，请返回全部实验重新选择。</p>`);
    else if (!data?.history) main.insertAdjacentHTML("beforeend", legacy(data));
    else if (exp) detail(main,exp,data.history[exp] || [],params.run);
    else main.insertAdjacentHTML("beforeend", overview(data.history));
  };
})();
