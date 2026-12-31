/* PaperScope · My Library 我的文献（Phase 6B）。
 * - 动态版：角色 readonly 显示为「读者」，按 meta.capabilities 提示个人操作是否可用；
 *   保留接口角色值（readonly / admin / none）、RBAC 与「演示身份，未登录认证」警告；
 *   管理员存储详情默认折叠。
 * - 静态版：个人文献库经用户开启后只保存在浏览器。未开启时提供论文探索与研究总览
 *   （导出月度数据）的引导，技术说明默认折叠。
 */
(function () {
  "use strict";
  const PS = window.PS;
  const { esc, fmtNum, shortDate } = PS;

  function staticLibraryHtml(meta, bundle) {
    const s = (bundle && bundle.storage) || {};
    const count = meta && meta.dataset ? meta.dataset.record_count : null;
    return `
      ${PS.ui.pageHeader({
        eyebrow: "研究工作台 · MY LIBRARY",
        title: "我的文献",
        subtitle: "静态只读快照不提供订阅 / 已读 / 收藏与用户态存储；可继续浏览论文或查看研究总览导出月度数据。",
        chips: [PS.ui.chip("静态只读 · 不收集用户数据"), count != null ? PS.ui.snapshotChip() : ""],
        actions: `<a class="btn primary" href="#/discovery">前往论文探索 ${PS.ui.icon("arrow", 16)}</a>
                  <a class="btn" href="#/overview">研究总览 · 导出月度数据</a>`,
        caliber: "口径：静态版不含用户态与管理接口，不提供任何写入控件；详细说明与加密存储参数默认折叠。",
      })}
      <div class="grid cols-2">
        <section class="card" aria-labelledby="lib-static-title">
          <div class="card-title-row"><div><h2 id="lib-static-title">只读快照能做什么</h2><p class="card-sub">优先入口与能力边界</p></div></div>
          <div class="card-body-plain">
            <p>当前页面是<b>静态只读展示版</b>：${count != null ? fmtNum(count) + " 条" : "全部"}论文的浏览 / 检索（标题、作者、分类、编号，<b>不检索摘要</b>）/ 详情 / BibTeX、E6 分析、E1–E6 实验记录与数据治理/运行台账只读摘要均可使用。</p>
            <p>关键词与领域订阅、站内提醒、已读和收藏需要本机完整版（FastAPI + SQLite）。静态版不提供写入、用户态加密存储与 RBAC 角色切换。</p>
            <div class="page-actions" style="justify-content:flex-start">
              <a class="btn small" href="#/discovery">浏览论文</a>
              <a class="btn small" href="#/analytics">查看科研分析</a>
              <a class="btn small" href="#/governance">查看数据治理</a>
            </div>
          </div>
        </section>
        <section class="card" aria-labelledby="lib-static-crypto">
          <div class="card-title-row"><div><h2 id="lib-static-crypto">完整版本机版与加密存储说明</h2><p class="card-sub">静态版仅展示说明，不含用户数据</p></div></div>
          <details class="fold" id="lib-static-details">
            <summary>展开：完整版本机版运行方式与用户态加密存储参数</summary>
            <div class="fold-body">
              <p class="muted">需要完整交互时在项目本机运行：</p>
              <pre class="code-block"><code>cd ai-paper-bigdata-pipeline
.\\.venv\\Scripts\\python.exe -X utf8 -m ai_papers serve</code></pre>
              <div class="table-wrap"><table class="facts">
                <tbody>
                  <tr><th scope="row">加密算法</th><td>${esc(s.cipher || "AES-256-GCM（cryptography 库）")}</td></tr>
                  <tr><th scope="row">密钥派生</th><td>${esc(s.key_derivation || "PBKDF2-HMAC-SHA256")}${s.iterations ? `（迭代 ${fmtNum(s.iterations)} 次）` : ""}</td></tr>
                  <tr><th scope="row">AAD 绑定</th><td><code>${esc(s.aad_rule || "user_state:<user_hash>:<kind>:<paper_hash>")}</code></td></tr>
                  <tr><th scope="row">索引方式</th><td>${esc(s.indexing || "user_hash/paper_hash = SHA-256 摘要索引；kind 明文；payload 整体加密")}</td></tr>
                  <tr><th scope="row">记录上限</th><td>${fmtNum(s.max_records)} 条（完整版防滥用上限）</td></tr>
                </tbody>
              </table></div>
              <div class="note neutral" style="margin-bottom:0">
                <strong>如实声明（课程演示级）：</strong>
                ${(s.limitations || [
                  "用户标识来自请求头（演示级，可被伪造），不构成真实认证",
                  "SHA-256 摘要对低熵用户 / 论文 ID 存在字典攻击可能",
                  "本实现为课程演示级，不宣称为生产级匿名化或认证系统",
                ]).map((l) => `<div>· ${esc(l)}</div>`).join("")}
              </div>
            </div>
          </details>
        </section>
      </div>`;
  }

  const watchApi = "/api/user/watchlist";
  const tabLabels = {
    matches:"订阅动态", alerts:"新提醒", recent:"最近发表",
    subscriptions:"单篇订阅", favorites:"收藏", read:"已读",
  };

  // 私人筛选词仅保留在本次视图内，不写入链接、localStorage 或访问日志。
  function personalPage(us, view, status, query, page, size) {
    const read = new Set(us.read.map(r=>r.paper_id));
    const q = query.trim().toLowerCase();
    const filtered = [...us[view]].reverse().filter(row =>
      (status === "all" || read.has(row.paper_id) === (status === "read")) &&
      [row.title,row.paper_id,...(row.categories || [])].some(s=>String(s||"").toLowerCase().includes(q)));
    page = Math.min(page,Math.max(1,Math.ceil(filtered.length/size)));
    return {items:filtered.slice((page-1)*size,page*size), total:filtered.length,page};
  }

  function renderRule(rule, active, canWrite) {
    const id = esc(rule.id);
    return `<div class="lib-rule">
      <button class="lib-select" data-rule="${id}" aria-pressed="${active}">
        <span>${rule.field==="category"?"领域":"关键词"}</span>
        <strong>${esc(rule.value)}</strong>
        <small>${fmtNum(rule.count)} 篇${rule.alerts ? ` · ${fmtNum(rule.alerts)} 条新提醒` : ""}</small>
      </button>
      ${canWrite ? `<div class="lib-ops">
        ${rule.alerts ? `<button class="btn small" data-ack="${id}">确认该订阅全部提醒</button>` : ""}
        <button class="btn small ghost" data-cancel="${id}" aria-label="取消订阅 ${esc(rule.value)}">取消订阅</button>
      </div>` : ""}
    </div>`;
  }

  function renderPaper(item, rules, read, canWrite) {
    const id = esc(item.paper_id), known = !!item.title;
    const reasons = (item.matches || []).map(key =>
      `<span class="cat-tag">${(item.alerts||[]).includes(key)?"新 · ":""}${esc(rules.get(key))}</span>`).join("");
    return `<article class="lib-item">
      <div class="lib-line"><span class="badge ${read?"slate":"blue"}">${read?"已读":"未读"}</span>
        <span>${id}</span><span>发布 ${esc(shortDate(item.published_at))}</span>
        ${item.collected_at?`<span>采集 ${esc(shortDate(item.collected_at))}</span>`:""}
        ${item.created_at?`<span>记录于 ${esc(shortDate(item.created_at))}</span>`:""}</div>
      <h3><a href="https://arxiv.org/abs/${encodeURIComponent(item.paper_id)}" target="_blank" rel="noopener noreferrer">${esc(item.title || item.paper_id)} ↗</a></h3>
      <div class="lib-line">${known ? esc((item.categories || []).join(" / ")) : "当前快照未收录，保留原个人记录"}
        ${reasons?`<span>命中</span>${reasons}`:""}</div>
      <div class="lib-ops">
        ${known?`<button class="btn small" data-open="${id}">详情</button>`:""}
        ${canWrite ? ["read","favorites","subscriptions"].map(kind=>{
          const on = PS.hasUserKind(kind,item.paper_id);
          if (!known && !on) return "";
          const label = on ? {read:"标为未读",favorites:"取消收藏",subscriptions:"取消单篇订阅"}[kind]
            : {read:"标为已读",favorites:"收藏",subscriptions:"订阅单篇"}[kind];
          return `<button class="btn small ${on?"on":""}" data-paper="${id}" data-kind="${kind}" aria-pressed="${on}">${label}</button>`;
        }).join("") : ""}
      </div></article>`;
  }

  async function mountWatchlist(root, token, canWrite) {
    const local=PS.localLibrary?.active() ? PS.localLibrary : null;
    let view="matches", status="all", query="", selected="", page=1, seq=0;
    let data, busy=false;
    const epoch = PS.identity.epoch;
    const stale = () => PS.router.stale(token) || PS.identity.epoch!==epoch || !root.isConnected;
    const personal = () => ["subscriptions","read","favorites"].includes(view);

    function draw() {
      const us = PS.state.userState;
      const rules = new Map(data.rules.map(r=>[r.id,r.value]));
      const totals = {...data.totals, subscriptions:us.subscriptions.length, favorites:us.favorites.length, read:us.read.length};
      const result = personal() ? personalPage(us,view,status,query,page,data.page_size) : data;
      page = result.page;
      const pages = Math.ceil(result.total/data.page_size);
      const hint = {
        matches:"标题或摘要包含关键词，或任一分类命中。多条订阅命中同一篇时合并展示。",
        alerts:"订阅或上次确认后采集的匹配记录，可能含旧文更新。确认提醒不会标记论文已读。",
        recent:data.recent_from ? `全库发表日期 ${data.recent_from} 至 ${data.recent_to}（UTC），以快照最晚发表日为准。` : "当前快照没有有效发表日期。",
        subscriptions:"按加入顺序倒排。取消单篇订阅会保留收藏与阅读状态。",
        favorites:"按收藏顺序倒排，可搜索标题、编号或分类。",
        read:"按标记顺序倒排。标为未读后仍会保留其他个人记录。",
      }[view];
      const noRules = !data.rules.length && (view==="matches" || view==="alerts");
      root.innerHTML = `<div class="lib-layout">
        <details class="card lib-interests" ${window.innerWidth>800 || !data.rules.length ? "open" : ""}>
          <summary>研究订阅 <span class="muted">${data.rules.length} / ${data.limit}</span></summary>
          ${canWrite ? `<form id="lib-create">
            <label>订阅类型<select name="field"><option value="keyword">关键词</option><option value="category">研究领域</option></select></label>
            <input name="keyword" aria-label="订阅关键词" placeholder="例如 diffusion model" minlength="2" maxlength="80" required autocomplete="off">
            <select name="category" aria-label="订阅领域" hidden disabled>
              ${data.categories.map(c=>`<option value="${esc(c)}">${esc(c)}</option>`).join("")}
            </select>
            <button class="btn primary">添加订阅</button>
          </form>` : ""}
          <p class="card-sub">关键词按标题或摘要连续文本匹配，忽略大小写。领域按 arXiv 分类匹配。</p>
          ${data.rules.length?`<button class="lib-select lib-all" data-rule="" aria-pressed="${!selected && ["matches","alerts"].includes(view)}">全部订阅</button>`:""}
          ${data.rules.map(r=>renderRule(r,r.id===selected,canWrite)).join("")}
        </details>
        <section class="card lib-feed">
          <div class="lib-tabs" role="group" aria-label="文献列表">
            ${Object.entries(tabLabels).map(([key,label])=>`<button data-view="${key}" aria-pressed="${view===key}">${label} <b>${fmtNum(totals[key])}</b></button>`).join("")}
          </div>
          <p class="card-sub">${esc(hint)}</p>
          <div class="lib-tools">
            ${selected ? `<button class="btn small" data-rule="">${esc(rules.get(selected))} ×</button>` : ""}
            ${view!=="read"?`<select id="lib-status" aria-label="阅读状态">
              ${[["all","全部状态"],["unread","仅未读"],["read","仅已读"]].map(([key,label])=>`<option value="${key}" ${status===key?"selected":""}>${label}</option>`).join("")}
            </select>`:""}
            ${personal()?`<form id="lib-find"><input type="search" aria-label="搜索个人文献" placeholder="标题、编号或分类" maxlength="200" value="${esc(query)}"><button class="btn small">搜索</button></form>`:""}
            ${personal() && result.items.length ? '<button type="button" class="btn small" data-bib>下载本页 .bib</button>' : ""}
            <strong role="status">${fmtNum(result.total)} 篇</strong>
          </div>
          ${result.items.map(item=>renderPaper(item,rules,PS.hasUserKind("read",item.paper_id),canWrite)).join("") ||
            `<div class="empty-block">${noRules?"添加关键词或研究领域，跟踪感兴趣的论文。":view==="alerts" && !totals.alerts?"暂无新提醒。快照更新后可在这里查看新采集或更新的论文。":"当前列表没有符合条件的论文。"}
            <div class="lib-ops"><a class="btn small" href="#/discovery">前往论文探索</a>
            ${view!=="recent"?`<button class="btn small" data-view="recent">浏览最近发表</button>`:""}</div></div>`}
          ${pages>1?`<div class="lib-ops"><button class="btn small" data-page="${page-1}" ${page===1?"disabled":""}>上一页</button>
            ${page} / ${pages}<button class="btn small" data-page="${page+1}" ${page===pages?"disabled":""}>下一页</button></div>`:""}
        </section></div>`;
    }

    async function reload() {
      if (stale()) return;
      const request = ++seq;
      const params = new URLSearchParams({view:personal()?"matches":view,status,page});
      if (selected) params.set("rule_id",selected);
      root.setAttribute("aria-busy","true");
      try {
        const progress=(done,total)=>{
          if (!stale() && request===seq) {
            const el=root.querySelector(".lib-progress") || document.createElement("p");
            el.className="lib-progress note info";
            el.textContent=`正在核对自定义关键词 · 已加载 ${done} / ${total} 个摘要分块`;
            if(!el.parentNode) root.prepend(el);
          }
        };
        const next = local ? await local.feed(params,progress) : await PS.api(watchApi+"?"+params);
        if (stale() || request!==seq) return;
        if (PS.state.userState.error) throw new Error("用户记录读取失败，请检查服务和密钥后重试。");
        data = next;
        draw();
      } catch (err) {
        if (stale() || request!==seq) return;
        root.innerHTML = `<div role="alert" class="note danger">${esc(err.message)} <button class="btn small" data-retry>重新加载</button></div>`;
      } finally {
        if (!stale() && request===seq) root.setAttribute("aria-busy","false");
      }
    }

    async function change(action) {
      if (busy || stale() || !canWrite) return;
      busy=true;
      root.inert=true;
      try {
        const message = await action();
        if (stale()) return;
        if (message) PS.toast(message,"ok");
        await reload();
      } catch (err) {
        if (!stale()) PS.toast(err.message,"err");
      } finally { busy=false; root.inert=false; }
    }

    root.onchange = e => {
      if (e.target.name==="field") {
        const fields = e.target.form.elements;
        fields.keyword.hidden = fields.keyword.disabled = e.target.value!=="keyword";
        fields.category.hidden = fields.category.disabled = e.target.value!=="category";
      }
      if (e.target.id==="lib-status") {
        status=e.target.value; page=1;
        if (personal()) { seq++; root.setAttribute("aria-busy","false"); draw(); } else reload();
      }
    };
    root.onsubmit = e => {
      e.preventDefault();
      if (e.target.id==="lib-find") {
        query=e.target.querySelector("input").value; page=1; draw(); return;
      }
      const fields=e.target.elements, field=fields.field.value;
      const value=fields[field].value.trim();
      change(async()=>{
        const response=await PS.addWatch(field,value);
        view="matches"; page=1; selected=response.rule.id; status="all";
        return response.created?"已添加研究订阅":"已订阅该条件，原提醒进度已保留。";
      });
    };
    root.onclick = async e => {
      const btn=e.target.closest("button");
      if (!btn || busy || stale()) return;
      const d=btn.dataset;
      if ("retry" in d) { PS.router.refresh(); return; }
      if ("bib" in d) {
        const ids=[...root.querySelectorAll("[data-open]")].map(x=>x.dataset.open);
        if (!ids.length) PS.toast("本页没有可导出的在库论文。","err");
        else await PS.ui.downloadBib(ids,btn);
        return;
      }
      if (d.open) { PS.ui.openDetail(d.open,btn,reload); return; }
      if (d.kind) { change(()=>PS.toggleUserKind(d.kind,d.paper)); return; }
      if (d.ack || d.cancel) {
        const id=d.ack||d.cancel;
        const rule=data.rules.find(r=>r.id===id);
        if (!rule || !window.confirm(d.ack ? `确认「${rule.value}」的全部 ${rule.alerts} 条提醒？论文阅读状态保持不变。`
          : `取消订阅「${rule.value}」？单篇订阅、收藏和阅读状态保持不变。`)) return;
        change(async()=>{
          if (d.ack) {
            if (local) await local.update(id,true);
            else await PS.api(`${watchApi}/${id}/ack?snapshot=${encodeURIComponent(data.snapshot)}`,{method:"POST"});
            return "提醒已确认";
          }
          if (local) await local.update(id,false);
          else await PS.api(`${watchApi}/${id}`,{method:"DELETE"});
          if (selected===id) selected="";
          page=1;
          return "已取消研究订阅";
        });
        return;
      }
      if (d.view) {
        if (![view,d.view].every(v=>["matches","alerts"].includes(v))) selected="";
        view=d.view; page=1; status="all"; query="";
      } else if ("rule" in d) {
        if (view!=="alerts") view="matches";
        selected=d.rule; status="all"; page=1;
      } else if (d.page) page=Number(d.page);
      else return;
      if (personal()) { seq++; root.setAttribute("aria-busy","false"); draw(); } else await reload();
      if (!stale() && (d.page || ("rule" in d && window.innerWidth<800)))
        root.querySelector(".lib-feed")?.scrollIntoView({block:"start"});
    };
    await reload();
  }

  PS.views = PS.views || {};
  PS.views.library = async function renderLibrary(main, token) {
    const meta = await PS.loadMeta();
    if (PS.STATIC || (meta && meta.mode === "static_readonly")) {
      let bundle = null;
      try { bundle = await PS.loadStaticBundle(); } catch (_) { /* 极端情况下仅展示文字说明 */ }
      if (PS.router.stale(token)) return;
      const local=PS.localLibrary;
      if (!local?.supported()) {
        main.innerHTML=staticLibraryHtml(meta,bundle);
        return;
      }
      if (PS.campus) {
        await PS.campus.library(main, token);
        if (!PS.router.stale(token) && local.active())
          await mountWatchlist(main.querySelector("#lib-work"),token,true);
        return;
      }
      local.refresh();
      const active=local.active();
      main.innerHTML=PS.ui.pageHeader({
        eyebrow:"研究工作台 · MY LIBRARY", title:"我的文献",
        subtitle:`公开快照 · 采集截至 ${esc(shortDate(meta.dataset.latest_collected_at))}。新提醒随快照更新，首次订阅只建立基线。`,
        actions:'<a class="btn" href="#/discovery">探索论文</a>',
      })+`<section class="card lib-local">
        <div><h2>${active?"本机文献库已开启":"把感兴趣的研究保存在这台设备上"}</h2>
        <p class="card-sub">可收藏、标记已读、订阅单篇或跟踪标题或摘要关键词与领域。记录仅存在当前浏览器，未加密，不跨设备同步。请勿填写敏感信息。非常用关键词首次匹配需加载全部摘要。</p></div>
        ${active || local.error()?'<button class="btn small" id="lib-clear">清除本机文献库</button>':'<button class="btn primary" id="lib-enable">开启本机文献库</button>'}
        <details class="fold" id="lib-static-details"><summary>存储与提醒说明</summary>
          <p>浏览器使用 localStorage 保存论文编号、添加时间、订阅条件和采集水位。手动保存的阅读路线仅含编号顺序和快照摘要。同源页面可以读取，清理站点数据会删除记录。此站不向服务器提交个人记录。请勿在公用电脑上保留个人资料。</p>
          <p>在同一浏览器和站点重新打开更新后的快照，晚于订阅或上次确认水位采集的匹配论文会进入“新提醒”，其中可能有旧文更新。要查看当前快照最近七天的论文，请点“最近发表”。</p>
        </details><div id="lib-error" role="alert" ${local.error()?"":"hidden"} class="note danger">${esc(local.error())}</div>
        </section>${active?'<div id="lib-work"><p class="spin">正在匹配订阅…</p></div>':""}`;
      main.querySelector(".lib-local").onclick=event=>{
        const id=event.target.id;
        try {
          if (id==="lib-enable") local.enable();
          else if (id==="lib-clear" && confirm("清除当前浏览器的全部订阅、收藏、阅读记录和路线？此操作无法撤销。")) local.clear();
          else return;
          PS.router.refresh();
        } catch (err) {
          const box=main.querySelector("#lib-error"); box.hidden=false; box.textContent=err.message;
        }
      };
      const trails = PS.state.userState.trails || [];
      if (active && trails.length) {
        const work = main.querySelector("#lib-work");
        work.insertAdjacentHTML("beforebegin", `<section class="card saved-trails"><h2>本机阅读路线</h2>
          ${trails.map(({snap,trail},i)=>`<div>
            ${snap===meta.dataset.sha256 ? `<a href="${esc(PS.router.buildHash("discovery",{snap,trail}))}">继续阅读 · ${trail.split(",").length} 篇</a>` : "其他快照，无法恢复"}
            <span>${esc(trail.split(",").join(" → "))}</span>
            <button class="btn small" data-forget="${i}">移除路线</button></div>`).join("")}</section>`);
        main.querySelectorAll("[data-forget]").forEach(btn=>btn.onclick=()=>{
          if (!confirm("从本机文献库移除这条路线？")) return;
          try { local.saveTrail(trails[btn.dataset.forget],true); PS.router.refresh(); }
          catch (err) { PS.toast(err.message,"err"); }
        });
      }
      if (active) await mountWatchlist(main.querySelector("#lib-work"),token,true);
      return;
    }

    const caps = (meta && meta.capabilities) || {};
    if (caps.user_state) await PS.refreshUserState();
    if (PS.router.stale(token)) return;
    const us = PS.state.userState;
    const role = PS.identity.role;
    const roleName = PS.roleLabel(role);
    const canWrite = PS.canWrite();
    const header = PS.ui.pageHeader({
      eyebrow: "研究工作台 · MY LIBRARY",
      title: "我的文献",
      subtitle: `演示用户 <code>${esc(us.user_id || PS.identity.user)}</code> · 采集截至 ${esc(shortDate(meta.dataset?.latest_collected_at))}。站内提醒随快照更新，无实时推送。`,
      chips: [PS.ui.chip("演示身份，未登录认证"), PS.ui.chip(`当前身份：${esc(roleName)}（${esc(role)}）`)],
      caliber: "订阅和文献记录加密存储。演示身份可被伪造，请勿填写敏感信息。",
    });
    if (!caps.user_state) {
      const reason = !caps.user_state_configured
        ? "用户态存储未配置（启动 serve 时需提供加密密钥）。"
        : `当前演示身份「${esc(roleName)}」（${esc(role)}）无权访问用户态数据；请在右上角切换演示角色（读者 / 管理员）。`;
      main.innerHTML = `${header}<div class="note danger"><strong>访问被拒绝：</strong>${reason}</div>`;
      return;
    }

    main.innerHTML = `${header}
      <div id="lib-work"><p class="spin">正在匹配订阅…</p></div>
      <section class="card lib-security" aria-labelledby="lib-storage-title">
        <div class="card-title-row"><h2 id="lib-storage-title">用户态加密存储说明</h2></div>
        <div id="lib-storage"><p class="spin">加载中…</p></div>
      </section>`;
    await mountWatchlist(main.querySelector("#lib-work"),token,canWrite);
    if (PS.router.stale(token)) return;

    const storageBox = document.getElementById("lib-storage");
    if (role === "admin" && caps.admin) {
      try {
        const info = await PS.api("/api/admin/storage");
        if (PS.router.stale(token) || !storageBox || !storageBox.isConnected) return;
        const s = info.storage;
        // 管理员详情默认折叠：先渲染折叠容器，展开后查看参数表
        storageBox.innerHTML = `<details class="fold" id="lib-admin-details">
          <summary>展开管理员存储参数详情（数据库相对路径、加密算法、KDF、AAD、索引与记录统计）</summary>
          <div class="fold-body">
            <div class="table-wrap"><table class="facts">
              <tbody>
                <tr><th scope="row">数据库文件</th><td><code>${esc(s.db_path)}</code></td></tr>
                <tr><th scope="row">加密算法</th><td>${esc(s.cipher)}</td></tr>
                <tr><th scope="row">密钥派生</th><td>${esc(s.key_derivation)}（迭代 ${fmtNum(s.iterations)} 次）</td></tr>
                <tr><th scope="row">AAD 绑定</th><td><code>${esc(s.aad_rule)}</code></td></tr>
                <tr><th scope="row">索引方式</th><td>${esc(s.indexing)}</td></tr>
                <tr><th scope="row">记录统计</th><td>共 ${fmtNum(s.total_records)} 条（上限 ${fmtNum(s.max_records)}）· ${fmtNum(s.user_count)} 个用户 · ${esc(JSON.stringify(s.kind_counts))}</td></tr>
              </tbody>
            </table></div>
            <div class="note neutral" style="margin-bottom:0"><strong>如实声明（课程演示级）：</strong>${(s.limitations || []).map((l) => `<div>· ${esc(l)}</div>`).join("")}</div>
          </div>
        </details>`;
      } catch (err) {
        if (PS.router.stale(token) || !storageBox || !storageBox.isConnected) return;
        storageBox.innerHTML = `<div class="note danger">存储详情加载失败：${esc(err.message)}</div>`;
      }
    } else if (storageBox) {
      storageBox.innerHTML = `<div class="note info">当前演示身份为 <b>${esc(roleName)}</b>（${esc(role)}）${canWrite ? "，可管理个人订阅 / 已读 / 收藏" : "，个人操作不可用"}。用户态数据（订阅 / 已读 / 收藏）在 SQLite 中以 AES-256-GCM 加密（PBKDF2 密钥派生、SHA-256 摘要索引、AAD 防跨记录替换）。切换到 <code>admin</code>（管理员）可查看存储参数详情。</div>`;
    }
  };
})();
