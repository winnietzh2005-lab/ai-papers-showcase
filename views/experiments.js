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

  function pairedNote(d) {
    if (!d.paired || !d.design) return "本次未记录配对区间，无法据此判断耗时差异是否稳定。";
    const {median,low,high} = d.paired;
    return `同轮差值（增量 − 全量）的中位数为 ${num(median)} s，95% Bootstrap 区间为 ${num(low)} 至 ${num(high)} s。` +
      (low<=0 && high>=0 ? "区间包含 0，无法判断哪条路径稳定更快。" : "区间仅描述本机这些轮次的波动。");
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
        const others = d.groups.filter(g => g !== "no_batching").map(g => d.stats[g].peak_memory_mib?.median);
        const range = base?.peak_memory_mib && others.length && others.every(Number.isFinite)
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
          conclusionBlock(d.consistent ? `全量中位 ${num(full)} s，增量中位 ${num(inc)} s。按两组中位数之差，${delta}。${d.repeats} 轮中有 ${faster} 轮增量更快。各轮输出逐记录、逐字段一致。${pairedNote(d)}` :
            "两路径输出不一致，请核对逐轮差异，暂停性能结论。"),
          `<p>按发布时间切分于 <code>${esc(d.t0)}</code>。共 ${num(s.total_records)} 条，历史 D0 ${num(s.d0_records)} 条，新增窗口 D1 ${num(s.d1_records)} 条（${share(s.d1_records,s.total_records)}），其中时间未定 ${num(s.undetermined_records)} 条。读取错误 ${num(s.read_errors)} 条。</p>` +
          table(["轮次", "全量输出", "增量输出", "缺失", "新增", "字段差异", "一致性"], d.comparisons.map(c =>
            [c.repeat, num(c.left_records), num(c.right_records), c.missing_in_right, c.added_in_right, c.changed_fields, verdict(c.consistent)])),
          `${d.design ? "按区组随机安排全量和增量的先后次序" : "每轮先全量清洗，再清洗 D1 并合并"}，排除 D0 首次清洗（未跟踪内存，参考 ${num(d.d0_seconds)} s）。按 paper_id 检查唯一性与字段，行序可使文件摘要不同。本次离线切分不代表网络增量采集成本。`);
      }
      case "E5":
        return body(rqBlock("安全测试、加解密往返与 Git 排除检查结果如何？"),
          conclusionBlock(`安全测试套件 ${num(d.passed)} passed / ${num(d.failed)} failed${d.other ? "，跳过或预期失败 " + num(d.other) + " 项" : ""}，往返摘要校验${verdict(d.digest_match)}，Git 排除检查${verdict(d.git_pass)}。`),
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
    const initial = !d.stats.full_path && available.includes("peak_memory_mib") ? "peak_memory_mib" : "duration_seconds";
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
      const metric = exp === "E3" && d?.stats?.[d.groups[0]].peak_memory_mib ? "peak_memory_mib" : "duration_seconds";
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

  const scenarios = [
    ["normal", "正常读取", "使用加密时的密钥和逻辑文件名，核对还原文件与原文件的 SHA-256。"],
    ["wrong_key", "错误密钥", "文件保持原样，改用另一份随机密钥读取。"],
    ["ciphertext", "密文篡改", "保留原密钥和认证标签，只翻转密文正文中的一位。"],
    ["tag", "标签篡改", "保留原密钥和密文正文，只翻转认证标签中的一位。"],
  ];

  function authReplay(d) {
    if (!d.file_auth_cases)
      return '<p class="note">这次运行没有逐项文件认证记录。可在运行历史中选择含认证演示的记录。</p>';
    const source = d.same_snapshot === true ? "当前快照" : d.same_snapshot === false ? "其他快照" : "快照未核验";
    return `<section id="auth-replay" class="card replay">
      <div class="card-title-row"><h2>文件认证 · AES-256-GCM 实测回放</h2>
        <a class="btn small" href="${href("E4")}">对照两条处理路径</a></div>
      <p>清洗文件（${source}）· ${num(d.smoke.source_size_bytes)} 字节，加解密前后摘要校验${verdict(d.digest_match)}。</p>
      <h3>切换人工样例，查看认证结果</h3>
      <div class="bench-actions" role="group" aria-label="文件认证场景">${scenarios.map(([key,label]) =>
        `<button class="btn small" data-auth="${key}" aria-pressed="${key==="normal"}">${label}</button>`).join("")}</div>
      <div class="replay-output" aria-live="polite"></div>
      <p class="card-foot">每项在独立临时目录使用一次性密钥。先写临时文件，认证通过后才生成目标文件。失败原因由实验条件给出，单凭认证失败无法区分密钥错误与文件改动。此处只回放脱敏记录。</p>
    </section>`;
  }

  function mountAuth(host, cases) {
    const buttons = host.querySelectorAll("[data-auth]");
    function show(i) {
      const [key, , explanation] = scenarios[i];
      const c = cases[key];
      const normal = key === "normal";
      buttons.forEach((b,j)=>b.setAttribute("aria-pressed", String(i===j)));
      const valid = c?.temp_clean === true && c.output_exists === normal &&
        c.outcome === (normal ? "verified" : "invalid_tag") && c.digest_match === (normal ? true : null);
      host.querySelector(".replay-output").innerHTML = !valid
        ? '<p class="note warn">认证证据缺失或冲突，无法核对此项。</p>'
        : `<p>${esc(explanation)}</p><div class="replay-values">
          <div>文件认证<strong>${normal ? "认证通过" : "认证失败"}</strong>${normal ? "摘要一致" : "拒绝读取"}</div>
          <div>目标文件<strong>${c.output_exists ? "已生成" : "未生成"}</strong>无临时文件残留</div>
        </div>`;
    }
    buttons.forEach((b,i)=>b.onclick = ()=>show(i));
    show(0);
  }

  function labNav(r) {
    const link = (exp,text)=>exp===r.exp
      ? `<span aria-current="page">${text}</span>` : `<a class="btn small" href="${href(exp)}">${text}</a>`;
    const ledger = PS.router.buildHash("pipeline",{run:r.run});
    return `<nav class="bench-actions lab-nav" aria-label="流水线对照">
      <strong>流水线对照</strong>${link("E3","E3 批大小")}${link("E4","E4 逐轮回放")}
      <a href="${esc(ledger)}">核对本次运行台账 →</a></nav>`;
  }

  const batchKeys = ["throughput_records_per_second","duration_seconds","peak_memory_mib"];
  const measured = v=>Number.isFinite(v) ? num(v) : "未测";
  function batchSizes(d) {
    return d.groups.filter(g=>/^[1-9]\d*$/.test(g) && d.stats[g]).sort((a,b)=>Number(a)-Number(b));
  }
  function batchLab(d) {
    const sizes = batchSizes(d), c = d.batch_counts;
    const counts = c ? `输入 ${num(c.input_records)} 条 · 读取错误 ${num(c.error_records)} · 无效 ${num(c.invalid_records)} · 有效 ${num(c.valid_records)} · 重复 ${num(c.duplicate_records)} · 输出 ${num(c.output_records)} 条`
      : "输入与清洗分项未测或各轮记录不完整，请查阅原记录。";
    const row = g=>`<tr data-batch="${g}"><th scope="row">${label(g)}</th>${batchKeys.map(k=>`<td>${measured(d.stats[g][k]?.median)}</td>`).join("")}</tr>`;
    return `<section class="card replay" id="batch-lab">
      <h2>批大小与处理成本</h2>
      <p>${counts}</p>
      <p class="card-sub">每档 ${num(d.repeats)} 轮 · 以下均为实测中位数。墙钟计入读写，吞吐量按各轮输出条数除以耗时统计。内存为 Python 分配峰值。</p>
      ${sizes.length ? `<label class="batch-label" for="batch-slider">每批 <output id="batch-size"></output> 条</label>
        <input type="range" id="batch-slider" min="0" max="${sizes.length-1}" step="1" value="0" ${sizes.length<2?"disabled":""}>
        <div class="batch-ticks">${sizes.map((g,i)=>`<button data-size="${i}">${num(g)}</button>`).join("")}</div>
        <div id="batch-readout" class="replay-values" aria-live="polite"></div>` : "<p>本次没有实测分批档位。</p>"}
      <div class="table-wrap"><table class="data-table"><thead><tr><th>每批条数</th><th>吞吐量 <span>(条/s)</span></th><th>耗时 <span>(s)</span></th><th>峰值 <span>(MiB)</span></th></tr></thead>
        <tbody>${sizes.map(row).join("")}</tbody>${d.stats.no_batching ? `<tfoot>${row("no_batching")}</tfoot>` : ""}</table></div>
      <p class="card-foot">${d.stats.no_batching?"无分批单列为基线。":"本次未测无分批基线。"}${d.consistent?"所有正式轮次输出条数与摘要一致。":"输出不一致，暂停性能结论。"}</p>
    </section>`;
  }
  function mountBatch(host,d) {
    const sizes = batchSizes(d);
    if (!sizes.length) return;
    const slider = host.querySelector("#batch-slider");
    function show(index) {
      const g = sizes[index];
      slider.value = index;
      slider.setAttribute("aria-valuetext",num(g)+" 条");
      host.querySelector("#batch-size").textContent = num(g);
      host.querySelectorAll("[data-size]").forEach(btn=>btn.setAttribute("aria-pressed",String(+btn.dataset.size===index)));
      host.querySelectorAll("[data-batch]").forEach(row=>row.classList.toggle("selected",row.dataset.batch===g));
      host.querySelector("#batch-readout").innerHTML = batchKeys.map(k=>{
        const v = d.stats[g][k]?.median, base = d.stats.no_batching?.[k]?.median;
        const change = d.consistent && base>0 && Number.isFinite(v)
          ? "较无分批 "+(v>base?"+":"")+pct((v-base)/base,2) : "";
        return `<div>${units[k]}<strong>${measured(v)}</strong>${change}</div>`;
      }).join("");
    }
    slider.oninput = ()=>show(+slider.value);
    host.querySelectorAll("[data-size]").forEach(btn=>btn.onclick=()=>show(+btn.dataset.size));
    show(0);
  }

  const stageNames = ["切分输入","清洗去重","生成输出","一致性核对"];
  function stages(d,c,full,inc) {
    const s=d.data_scale, f=d.flow;
    const counts = (n,unit=" 条")=>Number.isSafeInteger(n) ? num(n)+unit : "未测";
    const output = n=>`输出 ${counts(n)}`;
    return [
      [`历史 D0 ${counts(s.d0_records)} + 新窗口 D1 ${counts(s.d1_records)}，共 ${counts(s.total_records)}`,`复用 D0 清洗结果 ${counts(f?.base)}，读取 D1 原始记录 ${counts(s.d1_records)}`],
      [`重洗全部记录，无效 ${counts(f?.invalid)}，重复 ${counts(f?.full_duplicates)}`,`仅清洗 D1，保留 ${counts(f?.delta)} 参与合并`],
      [output(full.output_records),`新增 ${counts(f?.added)}，更新 ${counts(f?.updated)}，重复 ${counts(f?.duplicates)}。${output(inc.output_records)}`],
      [`按 paper_id 核对 ${counts(c.left_records)}，作为对照`,`逐字段核对${verdict(c.consistent)}，缺失 ${counts(c.missing_in_right)}，新增 ${counts(c.added_in_right)}，差异 ${counts(c.changed_fields," 个字段")}`],
    ];
  }
  function processPlayer(host) {
    const root = host.querySelector("#lab-process");
    const [prev,play,next,restart] = root.querySelectorAll("button");
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer = null, step = 0, frames, repeat;
    const last = stageNames.length-1;
    function paint() {
      prev.disabled = step===0;
      next.disabled = step===last;
      play.disabled = step===last || motion.matches;
      play.textContent = timer===null ? "播放" : "暂停";
      root.querySelector("small").textContent = motion.matches
        ? "已开启减少动效，使用单步查看。" : "动画节奏仅用于讲解，与实测耗时无关。";
      root.style.setProperty("--stage",step);
      root.querySelectorAll("li").forEach((li,i)=>li.setAttribute("aria-current",i===step?"step":"false"));
      root.querySelector(".lab-frame").innerHTML = `<strong>第 ${repeat} 轮 · ${stageNames[step]}</strong>
        ${frames[step].map((text,i)=>`<div><span>${i?"增量":"全量"}</span>${text}</div>`).join("")}`;
    }
    function stop() { clearInterval(timer); timer=null; }
    function move(to) { stop(); step=to; paint(); }
    function start() {
      if (!motion.matches && step<last) timer=setInterval(()=>{
        if (!root.isConnected || document.hidden || motion.matches) return move(step);
        if (++step===last) stop();
        paint();
      },2200);
      paint();
    }
    prev.onclick = ()=>move(step-1);
    next.onclick = ()=>move(step+1);
    play.onclick = ()=>timer===null ? start() : move(step);
    restart.onclick = ()=>{stop(); step=0; start();};
    const life = new AbortController();
    const pause = ()=>{if (frames) move(step);};
    motion.addEventListener("change",pause,{signal:life.signal});
    document.addEventListener("visibilitychange",pause,{signal:life.signal});
    PS.router.onCleanup(()=>{stop();life.abort();});
    return (round,data)=>{
      stop();
      root.hidden = !data;
      repeat = round;
      frames = data;
      if (frames) move(0);
    };
  }

  function roundReplay(r) {
    const d = r.detail;
    return `<section id="round-replay" class="card replay">
      <div class="card-title-row"><h2>E4 逐轮对照 · 历史运行</h2>
        <div class="bench-actions"><a class="btn small" href="#/pipeline">回看增量合并</a>
        <a class="btn small" href="${href("E5")}">查看文件认证</a></div></div>
      <p>实验输入 ${num(d.data_scale.total_records)} 条原始记录，按发布时间离线切分。当前快照有 ${num(PS.meta?.dataset?.record_count)} 篇去重论文。回放只读取所选运行，不用当前快照重新计时。</p>
      <div class="replay-controls"></div>
      ${d.flow ? `<div id="lab-process" hidden>
        <ol>${stageNames.map(s=>`<li>${s}</li>`).join("")}</ol>
        <div aria-live="polite" class="lab-frame"></div>
        <div class="bench-actions"><button class="btn small">上一步</button>
          <button class="btn small primary">播放</button><button class="btn small">下一步</button>
          <button class="btn small">重播</button></div>
        <small></small></div>` : '<p class="note neutral">阶段计数未测，仅展示逐轮结果。</p>'}
      <div class="replay-output" aria-live="polite"></div>
      <p class="card-foot">全量重新清洗 D0 和 D1。增量复用 D0，只清洗 D1 再合并，未计入首次清洗 D0 的时间。单轮耗时有波动，请结合下方全部轮次判断。</p>
    </section>`;
  }

  function mountRounds(host,d) {
    // 按路径和轮次配对，不能假定计时表的第一行固定为全量。
    const groups = new Map(d.samples.map(s=>[s.group+":"+s.repeat,s]));
    const update = d.flow ? processPlayer(host) : null;
    PS.ui.replay(host, d.comparisons.map(c=>`第 ${c.repeat} / ${d.repeats} 轮`), i=>{
      update?.(null,null);
      const c = d.comparisons[i];
      const full = groups.get("full_path:"+c.repeat), inc = groups.get("incremental_path:"+c.repeat);
      if (!full || !inc || full.output_records!==c.left_records || inc.output_records!==c.right_records)
        throw Error("逐轮测量与一致性报告不匹配。");
      update?.(c.repeat,stages(d,c,full,inc));
      const order = d.design?.rounds[i];
      const f = d.flow, scale = d.data_scale;
      const path = (name,s,steps)=>`<div>${name} · 墙钟耗时<strong>${num(s.duration_seconds)} s</strong>${steps}输出 ${num(s.output_records)} 条<br>分配峰值 ${s.peak_memory_mib==null?"未测":num(s.peak_memory_mib)+" MiB"}</div>`;
      const fullSteps = f ? `重洗 D0 和 D1 共 ${num(scale.total_records)} 条<br>无效 ${num(f.invalid)} · 去重 ${num(f.full_duplicates)}<br>` : "";
      const incSteps = f ? `复用 D0 已清洗的 ${num(f.base)} 条<br>D1 清洗 ${num(scale.d1_records)} 条，${num(f.delta)} 条参与合并<br>` : "";
      const diff = inc.duration_seconds - full.duration_seconds;
      return `<p>第 ${num(c.repeat)} 轮 · ${order ? "执行顺序 "+esc(order.map(label).join(" → ")) : "执行顺序见该次运行记录"}</p>
        <div class="replay-values">${path("全量",full,fullSteps)}${path("增量",inc,incSteps)}</div>
        ${f ? `<p>增量合并 · 新增 ${num(f.added)} · 更新 ${num(f.updated)} · 重复 ${num(f.duplicates)}</p>` : ""}
        ${d.consistent && c.consistent ? `<p>本轮耗时差（增量 − 全量）<b>${diff>0 ? "+" : ""}${num(diff)} s</b></p>` : ""}
        <p>逐记录、逐字段核对 ${PS.checkMark(c.consistent)} · 缺失 ${num(c.missing_in_right)} · 新增 ${num(c.added_in_right)} · 字段差异 ${num(c.changed_fields)}</p>
        ${!d.consistent || !c.consistent ? '<p class="note warn">输出未通过全部核对，暂停性能结论。</p>' : ""}`;
    });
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
    main.insertAdjacentHTML("beforeend", `<div class="bench-detail">${["E3","E4"].includes(exp)?labNav(r):""}${controls}${nature}
      ${!d ? `<p class="note warn">${states[r.status]}，本次运行不提供实测结论。请选择其他记录。</p>` :
        `${exp==="E3" ? batchLab(d) : exp==="E4" ? roundReplay(r) : exp==="E5" ? authReplay(d) : ""}
        <section class="card exp-card">${info.question.html}${info.conclusion.html}
          <div class="bench-body">${info.content}</div><p class="card-foot">${esc(info.note)}</p></section>
        ${d.stats ? benchmark(d) : ""}`}
      ${metadata(r)}</div>`);
    if (exp==="E3" && d) mountBatch(main.querySelector("#batch-lab"),d);
    if (exp==="E4" && d) mountRounds(main.querySelector("#round-replay"),d);
    if (exp==="E5" && d?.file_auth_cases) mountAuth(main.querySelector("#auth-replay"),d.file_auth_cases);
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
      subtitle: exp === "E5" ? "先在浏览器里验证一条样例，再看下方 Python 文件实验的运行记录。"
        : exp ? "按运行目录查看实验条件、结果与可复现证据。" : "选择实测批大小，逐步回放全量与增量处理，或切换文件认证场景。",
      actions: (!exp && !invalid && data?.history ? `<a class="btn" href="${href("E4")}">流水线对照</a><a class="btn primary" href="${href("E5")}">文件认证</a>` : "")
        + (exp === "E5" ? '<a class="btn" href="#/governance">数据治理</a>' : "")
        + (exp || invalid ? '<a class="btn" href="#/experiments">← 全部实验</a>' : ""),
      caliber: exp === "E5" ? "运行历史与报告导出仅包含单机 Python 实验记录。切换运行会清除浏览器演示。"
        : "单机 Python 实验 · 各卡采用各自最新目录，历史输入规模与测量工具可能不同，请在同次运行内比较。",
    });
    if (!invalid && exp === "E5") {
      main.insertAdjacentHTML("beforeend", '<section id="security-lab" class="card" aria-label="安全实验室"></section>');
      PS.mountSecurityLab(main.querySelector("#security-lab"));
    }
    if (invalid) main.insertAdjacentHTML("beforeend", `<p class="note warn">实验链接参数无效，请返回全部实验重新选择。</p>`);
    else if (!data?.history) main.insertAdjacentHTML("beforeend", legacy(data));
    else if (exp) detail(main,exp,data.history[exp] || [],params.run);
    else main.insertAdjacentHTML("beforeend", overview(data.history));
  };
})();
