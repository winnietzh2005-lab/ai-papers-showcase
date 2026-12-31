/* PaperScope · 通用界面组件：图标、toast、页头、徽章、详情对话框、移动端抽屉。 */
(function () {
  "use strict";
  const PS = window.PS;
  const { esc } = PS;

  const PATHS = {
    home: "M3 3h7v8H3z M14 3h7v5h-7z M3 15h7v6H3z M14 12h7v9h-7z",
    search: "M17 17l4 4 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0",
    graph: "M3 3v18h18 M7 16l4-6 4 3 6-9",
    semantic: "M2 5q5-2 10 1 5-3 10-1v14q-5-2-10 1-5-3-10-1z M12 6v14 M5 9h4 M5 13h3 M15 9h4 M15 13h3",
    db: "M3 5a9 3 0 1 0 18 0 9 3 0 1 0-18 0v14a9 3 0 0 0 18 0V5 M3 12a9 3 0 0 0 18 0",
    pipe: "M3 3h7v6H3z M14 15h7v6h-7z M6 9v6q0 3 3 3h5",
    lab: "M8 3h8 M10 3v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3 M8 14h8",
    book: "M5 3h14v18l-7-4-7 4z",
    download: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
    x: "M5 5l14 14M19 5 5 19",
    menu: "M3 6h18M3 12h18M3 18h18",
    spark: "M10 4q0 9 8 9-8 0-8 8 0-8-8-8 8 0 8-9M19 2v6m-3-3h6",
    layers: "M2 8l10-5 10 5-10 5z M2 12l10 5 10-5M2 16l10 5 10-5",
    plus: "M12 4v16M4 12h16",
    arrow: "M5 12h14m-6-6 6 6-6 6",
    doc: "M8 3h9l4 4v11H8z M3 7v15h13M12 10h5M12 14h5",
    table: "M3 5h18v14H3z M3 10h18M3 15h18M9 5v14",
    info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6M12 7h.01",
  };

  function icon(name, size = 18, cls = "") {
    const path = PATHS[name] || PATHS.doc;
    return `<svg class="icon ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${path}"/></svg>`;
  }

  function toast(message, kind = "") {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = message;
    el.className = "toast" + (kind ? " " + kind : "");
    el.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => { el.hidden = true; }, 3400);
  }

  /* ---------- 页头 / 徽章 ---------- */
  function chip(html, kind = "") {
    return `<span class="chip ${kind}">${html}</span>`;
  }
  function modeChip() {
    const meta = PS.meta;
    if ((meta && meta.mode === "static_readonly") || PS.STATIC) {
      return `<span class="badge slate">静态只读</span>`;
    }
    return `<span class="badge blue">动态版</span>`;
  }
  function snapshotChip() {
    const ds = (PS.meta && PS.meta.dataset) || {};
    if (ds.record_count == null) return "";
    const end = ds.max_published_at ? ` · 截至 ${esc(PS.shortDate(ds.max_published_at))}` : "";
    return chip(`数据快照：${esc(PS.fmtNum(ds.record_count))} 条${end}`);
  }
  function provenanceBadge(prov) {
    const state = prov ? prov.state : "unavailable";
    if (state === "verified") return `<span class="badge ok">来源已核验</span>`;
    if (state === "mismatch") return `<span class="badge warn">历史快照</span>`;
    if (state === "unverified") return `<span class="badge neutral">来源未核验</span>`;
    return `<span class="badge warn">E6 无可用产物</span>`;
  }
  /**
   * 统一页头：eyebrow → h1（每页唯一）→ 副说明 → 口径说明；右侧 chips 与操作。
   * subtitle / caliber / actions 为视图内构造的可信 HTML（动态值须先 esc）。
   */
  function pageHeader({ eyebrow, title, subtitle = "", chips = [], actions = "", caliber = "" }) {
    const chipHtml = chips.filter(Boolean).join("");
    return `<header class="page-head">
      <div class="page-head-main">
        ${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ""}
        <h1>${esc(title)}</h1>
        ${subtitle ? `<p class="page-sub">${subtitle}</p>` : ""}
        ${caliber ? `<p class="page-caliber">${caliber}</p>` : ""}
      </div>
      <div class="page-head-side">
        ${chipHtml ? `<div class="chips">${chipHtml}</div>` : ""}
        ${actions ? `<div class="page-actions">${actions}</div>` : ""}
      </div>
    </header>`;
  }

  /* ---------- 浏览器本地操作与动态用户库权限分别判断 ---------- */
  function kindButtons(paperId, { small = true } = {}) {
    if (PS.localLibrary?.active()) return kindControls(paperId,small);
    if (!PS.canWrite()) return "";
    return kindControls(paperId,small);
  }

  function kindControls(paperId,small) {
    const kinds = ["subscriptions", "read", "favorites"];
    return kinds.map((kind) => {
      const on = PS.hasUserKind(kind, paperId);
      return `<button type="button" class="btn ${small ? "small" : ""} ${on ? "on" : ""}" data-kind="${kind}" data-paper="${esc(paperId)}" aria-pressed="${on ? "true" : "false"}">${esc(PS.kindLabel(kind))}${on ? " ✓" : ""}</button>`;
    }).join("");
  }

  function saveBib(text,name) {
    const a=document.createElement("a");
    a.href=URL.createObjectURL(new Blob([text],{type:"application/x-bibtex;charset=utf-8"}));
    a.download="PaperScope-"+name.replace(/[^a-z0-9_.-]/gi,"_")+".bib";
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }

  async function downloadBib(ids, button, onError = message => toast(message,"err")) {
    if (!ids.length || button.disabled) return;
    button.disabled=true;
    const label=button.textContent;
    try {
      const rows=[];
      for(const id of new Set(ids)) {
        button.textContent=`引用 ${rows.length+1} / ${ids.length}`;
        const bib=await PS.api("/api/papers/"+encodeURIComponent(id)+"/bibtex");
        if(typeof bib!=="string" || !bib.trim().startsWith(`@misc{${id},`) ||
          bib.match(/^@/gm)?.length !== 1 ||
          bib.match(/^\s*eprint\s*=\s*\{([^}]+)\}/m)?.[1] !== id) throw new Error("引用内容或论文编号无效");
        rows.push(bib.trim());
      }
      saveBib(rows.join("\n\n")+"\n",ids.length===1 ? ids[0] : rows.length+"-papers");
    } catch (err) { onError("未生成文件："+err.message); }
    finally { button.disabled=false; button.textContent=label; }
  }

  function bindKindButtons(root, onChanged) {
    root.querySelectorAll("[data-kind][data-paper]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try { await PS.toggleUserKind(btn.dataset.kind, btn.dataset.paper); }
        catch (err) { PS.toast(err.message, "err"); return; }
        finally { btn.disabled = false; }
        if (onChanged) await onChanged();
      });
    });
  }

  /* ---------- 论文详情对话框（role=dialog + Esc + 焦点约束 + 关闭后焦点归还） ---------- */
  let activeDialog = null;

  function closeDialog() {
    if (!activeDialog) return;
    const { mask, onKeydown, restoreFocus, scrollX, scrollY } = activeDialog;
    document.removeEventListener("keydown", onKeydown, true);
    mask.remove();
    activeDialog = null;
    if (restoreFocus && typeof restoreFocus.focus === "function" && restoreFocus.isConnected) {
      try { restoreFocus.focus({ preventScroll: true }); } catch (_) { /* 触发元素已被重渲染 */ }
    }
    // 详情关闭后恢复打开前的列表滚动位置（避免焦点归还时浏览器滚动跳变）
    if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
      try { window.scrollTo(scrollX || 0, scrollY || 0); } catch (_) { /* 忽略 */ }
    }
  }

  function trapTab(mask, event) {
    const focusables = [...mask.querySelectorAll('a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  async function openDetail(paperId, trigger = null, onChanged = null) {
    // 在发起请求前记录当前列表滚动位置与触发元素（关闭时恢复焦点与滚动位置）
    const scrollX = typeof window !== "undefined" && typeof window.scrollX === "number" ? window.scrollX : 0;
    const scrollY = typeof window !== "undefined" && typeof window.scrollY === "number" ? window.scrollY : 0;
    const clickedFocus = trigger && typeof trigger.focus === "function" ? trigger : document.activeElement;
    let record;
    try {
      record = await PS.api(`/api/papers/${encodeURIComponent(paperId)}`);
    } catch (err) {
      toast(`加载详情失败：${err.message}`, "err");
      return;
    }
    if (trigger && !trigger.isConnected) return;
    closeDialog();
    const restoreFocus = clickedFocus && clickedFocus.isConnected ? clickedFocus : document.activeElement;
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    mask.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="detail-title" tabindex="-1">
        <div class="modal-head">
          <h2 id="detail-title">${esc(record.title)}</h2>
          <button type="button" class="btn ghost small" id="close-modal" aria-label="关闭详情">${icon("x", 16)} 关闭</button>
        </div>
        <div class="modal-meta">
          <span class="badge blue">${esc(record.paper_id)}</span>
          ${(record.categories || []).map((c) => `<span class="cat-tag">${esc(c)}</span>`).join(" ")}
        </div>
        <dl class="meta-grid">
          <div><dt>发布日期</dt><dd>${esc(PS.shortDate(record.published_at))}</dd></div>
          <div><dt>更新日期</dt><dd>${esc(PS.shortDate(record.updated_at))}</dd></div>
          <div><dt>版本</dt><dd>${esc(record.version ?? "—")}</dd></div>
          <div><dt>来源</dt><dd>${esc(record.source ?? "—")}</dd></div>
          <div><dt>校验状态</dt><dd>${esc(record.validation_status ?? "—")}</dd></div>
        </dl>
        <p class="modal-authors"><strong>作者：</strong>${esc((record.authors || []).join(", ") || "—")}</p>
        <a class="btn small" href="${esc(PS.router.buildHash("semantic",{paper_id:record.paper_id}))}">找相似论文</a>
        <div class="ai-reading"></div>
        <h3 class="abstract-title">摘要</h3>
        <div class="abstract">${esc(record.abstract || "（无摘要）")}</div>
        <div class="modal-actions">
          <a class="btn small" target="_blank" rel="noopener noreferrer" href="https://arxiv.org/abs/${encodeURIComponent(record.paper_id).replace("%2F","/")}">arXiv 页面 ↗</a>
          ${kindButtons(record.paper_id)}
          <button type="button" class="btn small" id="bibtex-btn">显示 BibTeX</button>
          <button type="button" class="btn small" id="bib-download">下载 .bib</button>
        </div>
        <div id="bibtex-area" class="bibtex-area" hidden></div>
      </div>`;
    const onKeydown = (event) => {
      if (event.key === "Escape") { event.preventDefault(); closeDialog(); return; }
      if (event.key === "Tab") trapTab(mask, event);
    };
    document.addEventListener("keydown", onKeydown, true);
    mask.addEventListener("click", (event) => { if (event.target === mask) closeDialog(); });
    PS.campus?.attachNotes(mask, record);
    PS.semantic.bindSummary(mask.querySelector(".ai-reading"), record);
    mask.querySelector("#close-modal").addEventListener("click", closeDialog);
    mask.querySelectorAll("[data-kind][data-paper]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await PS.toggleUserKind(btn.dataset.kind, btn.dataset.paper);
          const on = PS.hasUserKind(btn.dataset.kind, btn.dataset.paper);
          btn.classList.toggle("on", on);
          btn.setAttribute("aria-pressed", on ? "true" : "false");
          btn.textContent = PS.kindLabel(btn.dataset.kind) + (on ? " ✓" : "");
          if (onChanged) await onChanged();
        } catch (err) { PS.toast(err.message, "err"); }
        finally { btn.disabled = false; }
      });
    });
    mask.querySelector("#bib-download").onclick=e=>downloadBib([record.paper_id],e.currentTarget);
    mask.querySelector("#bibtex-btn").addEventListener("click", async () => {
      const area = mask.querySelector("#bibtex-area");
      area.hidden = false;
      try {
        const bib = await PS.api(`/api/papers/${encodeURIComponent(record.paper_id)}/bibtex`);
        area.innerHTML = `<textarea rows="8" readonly aria-label="BibTeX 条目">${esc(bib)}</textarea>`;
        navigator.clipboard?.writeText(bib).catch(() => {});
        toast("BibTeX 已显示（并尝试复制到剪贴板）", "ok");
      } catch (err) {
        area.innerHTML = `<div class="note danger">BibTeX 获取失败：${esc(err.message)}</div>`;
      }
    });
    document.body.appendChild(mask);
    activeDialog = { mask, onKeydown, restoreFocus, scrollX, scrollY };
    const dialog = mask.querySelector(".modal");
    if (dialog) dialog.focus();
  }

  /* ---------- 移动端抽屉导航（< 960px）---------- */
  const drawer = { open: false, onKeydown: null };

  function drawerFocusables(sidebar) {
    return [...sidebar.querySelectorAll('a[href], button:not([disabled])')].filter((el) => el.offsetParent !== null);
  }

  function openDrawer() {
    if (window.innerWidth >= 960) return;
    const sidebar = document.getElementById("sidebar");
    const shade = document.getElementById("shade");
    const toggle = document.getElementById("nav-toggle");
    if (!sidebar || !toggle) return;
    drawer.open = true;
    sidebar.classList.add("open");
    if (shade) shade.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    drawer.onKeydown = (event) => {
      if (event.key === "Escape") { event.preventDefault(); closeDrawer(true); return; }
      if (event.key !== "Tab") return;
      const items = drawerFocusables(sidebar);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !sidebar.contains(document.activeElement))) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !sidebar.contains(document.activeElement))) {
        event.preventDefault(); first.focus();
      }
    };
    document.addEventListener("keydown", drawer.onKeydown, true);
    const items = drawerFocusables(sidebar);
    if (items.length) items[0].focus();
  }

  function closeDrawer(restoreFocus = true) {
    if (!drawer.open) return;
    const sidebar = document.getElementById("sidebar");
    const shade = document.getElementById("shade");
    const toggle = document.getElementById("nav-toggle");
    drawer.open = false;
    if (drawer.onKeydown) document.removeEventListener("keydown", drawer.onKeydown, true);
    drawer.onKeydown = null;
    if (sidebar) sidebar.classList.remove("open");
    if (shade) shade.hidden = true;
    if (toggle) toggle.setAttribute("aria-expanded", "false");
    if (restoreFocus && toggle && window.innerWidth < 960) toggle.focus();
  }

  // 两种历史回放只按用户选择切换，不模拟实时进度。异步结果仅写入当前项。
  function replay(root, labels, render, initial = 0) {
    const controls = root.querySelector(".replay-controls");
    const output = root.querySelector(".replay-output");
    controls.innerHTML = `<select aria-label="选择回放记录">${labels.map((text,i)=>`<option value="${i}">${esc(text)}</option>`).join("")}</select>
      <button class="btn small" type="button">上一项</button>
      <button class="btn small" type="button">下一项</button>`;
    const [prev,next] = controls.querySelectorAll("button");
    const select = controls.querySelector("select");
    let sequence = 0;
    async function show(index) {
      const ticket = ++sequence;
      select.selectedIndex = index;
      prev.disabled = index === 0;
      next.disabled = index === labels.length-1;
      if (ticket>1 && (prev.disabled || next.disabled || output.contains(document.activeElement)))
        select.focus({preventScroll:true});
      output.textContent = "正在读取历史记录…";
      try {
        const html = await render(index);
        if (ticket === sequence && root.isConnected) output.innerHTML = html;
      } catch (err) {
        if (ticket !== sequence || !root.isConnected) return;
        output.innerHTML = `<p role="alert">无法核对此项历史记录。${esc(err.message)}</p><button class="btn small">重试</button>`;
        output.querySelector("button").onclick = () => show(index);
      }
    }
    select.onchange = () => show(select.selectedIndex);
    prev.onclick = () => show(select.selectedIndex-1);
    next.onclick = () => show(select.selectedIndex+1);
    show(initial);
  }

  PS.icon = icon;
  PS.toast = toast;
  PS.ui = {
    icon, chip, modeChip, snapshotChip, provenanceBadge, pageHeader, replay,
    kindButtons, bindKindButtons, openDetail, closeDialog, downloadBib, saveBib,
    openDrawer, closeDrawer,
    isDrawerOpen: () => drawer.open,
  };
})();
