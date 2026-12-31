/* PaperScope · 应用入口：构建侧栏导航、身份面板、抽屉与启动 hash 路由。
 * 页面视图与取数/转义/图表/路由已分别拆分为 format.js、api.js、charts.js、ui.js、
 * router.js 与 views/*.js（普通 <script>，无构建、无模块打包、无外部 CDN）。
 */
(function () {
  "use strict";
  const PS = window.PS;
  const { esc, fmtNum, shortDate } = PS;

  function renderNav() {
    const nav = document.getElementById("nav");
    if (!nav) return;
    let html = "";
    let currentGroup = null;
    for (const r of PS.ROUTES) {
      if (r.group !== currentGroup) {
        if (currentGroup !== null) html += "</div>";
        const group = PS.GROUPS[r.group] || { caption: r.group };
        html += `<div class="nav-group"><div class="caption">${esc(group.caption)}</div>`;
        currentGroup = r.group;
      }
      html += `<a class="nav-item" href="#/${r.name}" data-route="${r.name}">`
        + `${PS.icon(r.icon, 19)}`
        + `<span class="nav-text"><span class="nav-en">${esc(r.en)}</span><span class="nav-zh">${esc(r.zh)}</span></span>`
        + `</a>`;
    }
    if (currentGroup !== null) html += "</div>";
    nav.innerHTML = html;
  }

  function applyMeta(meta) {
    const isStatic = PS.STATIC || !!(meta && meta.mode === "static_readonly");
    const modeChip = document.getElementById("mode-chip");
    if (modeChip) modeChip.innerHTML = PS.ui.modeChip();
    // 静态模式：隐藏身份面板（不提供身份切换，也不请求用户态/管理接口）。
    const identity = document.getElementById("identity");
    if (identity) identity.hidden = isStatic;
    const staticNote = document.getElementById("static-note");
    if (staticNote) staticNote.hidden = !isStatic;
    const sideMode = document.getElementById("side-mode");
    if (sideMode) sideMode.innerHTML = isStatic
      ? `<span class="badge slate">静态只读</span>`
      : `<span class="badge blue">动态版</span>`;
    const snap = document.getElementById("side-snapshot");
    if (snap) {
      const ds = (meta && meta.dataset) || {};
      const range = ds.min_published_at && ds.max_published_at
        ? `${shortDate(ds.min_published_at)} – ${shortDate(ds.max_published_at)}`
        : "时间范围未提供";
      const count = ds.record_count != null ? `${fmtNum(ds.record_count)} 条` : "条数未提供";
      snap.innerHTML = `<div class="aside-snap-title">arXiv 数据快照</div><div>${esc(range)}</div><div>${esc(count)}${meta && meta.legacy_bundle ? " · 旧版构建包" : ""}</div>`;
    }
    const footer = document.getElementById("footer");
    if (footer) {
      footer.innerHTML = isStatic
        ? `<p>PaperScope 静态只读展示版：数据为构建时快照（clean 数据集与 <code>data/results</code> 实验输出），前端不硬编码数据点。${meta?.browser_features?.local_library ? "本机文献库由你选择开启，记录仅存于当前浏览器，未加密。" : "本快照未启用本机文献库。"}本站不请求服务端用户态或管理接口。${meta && meta.legacy_bundle ? "（当前为旧版构建包，能力按保守处理。）" : ""}</p>`
        : `<p>PaperScope · 所有图表数据均来自真实运行输出（clean 数据集与 <code>data/results</code> E1–E6 实验记录），前端不硬编码数据点。演示级安全：<code>X-Role</code> / <code>X-User</code> 请求头可被伪造，仅用于课堂演示（界面角色文字：readonly＝读者 / admin＝管理员 / none＝无权限，接口角色值不变）；订阅 / 已读 / 收藏 payload 在 SQLite 中以 AES-256-GCM 加密存储。</p>`;
    }
  }

  async function onIdentityChanged() {
    const epoch = ++PS.identity.epoch;
    PS.state.userState = {subscriptions:[], read:[], favorites:[]};
    if (PS.meta) {
      PS.meta = {...PS.meta, capabilities:{...PS.meta.capabilities, user_state:false, writes:false, admin:false}};
      PS.router.refresh();
    }
    await PS.refreshMeta().catch(() => {});
    if (epoch !== PS.identity.epoch) return;
    await PS.refreshUserState();
    if (epoch !== PS.identity.epoch) return;
    applyMeta(PS.meta);
    PS.router.refresh();
  }

  function bindIdentity() {
    const roleSelect = document.getElementById("role-select");
    const userInput = document.getElementById("user-input");
    if (roleSelect) {
      roleSelect.addEventListener("change", async () => {
        PS.identity.role = roleSelect.value;
        const roleName = PS.roleLabel(PS.identity.role);
        PS.toast(
          PS.identity.role === "none"
            ? "角色已切换为 none（无权限）：所有请求将被拒绝（演示 RBAC）"
            : `角色已切换为 ${PS.identity.role}（${roleName}，演示身份，未登录认证）`,
        );
        await onIdentityChanged();
      });
    }
    if (userInput) {
      userInput.addEventListener("change", async () => {
        const user = userInput.value.trim() || "demo";
        if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(user)) {
          userInput.value = PS.identity.user;
          PS.toast("用户标识仅支持英文、数字、下划线、点和短横线。", "err");
          return;
        }
        PS.identity.user = user;
        userInput.value = PS.identity.user;
        await onIdentityChanged();
      });
    }
  }

  function bindShell() {
    const toggle = document.getElementById("nav-toggle");
    const shade = document.getElementById("shade");
    if (toggle) {
      toggle.innerHTML = PS.icon("menu", 20);
      toggle.addEventListener("click", () => {
        if (PS.ui.isDrawerOpen()) PS.ui.closeDrawer(true);
        else PS.ui.openDrawer();
      });
    }
    if (shade) shade.addEventListener("click", () => PS.ui.closeDrawer(true));
    window.addEventListener("resize", () => {
      if (window.innerWidth >= 960 && PS.ui.isDrawerOpen()) PS.ui.closeDrawer(false);
      // 桌面端始终展开身份设置；退出移动端后恢复字段可见
      const idDetails = document.getElementById("identity-details");
      if (idDetails && window.innerWidth >= 800) idDetails.open = true;
    });
    // 移动端身份设置默认折叠，但「演示身份，未登录认证」徽章始终显示
    const idDetails = document.getElementById("identity-details");
    if (idDetails && window.innerWidth < 800) idDetails.open = false;
    const skip = document.getElementById("skip-link");
    if (skip) {
      skip.addEventListener("click", (event) => {
        event.preventDefault();
        const main = document.getElementById("main");
        if (main) main.focus();
      });
    }
  }

  async function boot() {
    renderNav();
    bindShell();
    bindIdentity();
    let meta = null;
    try {
      meta = await PS.loadMeta();
    } catch (err) {
      applyMeta(PS.meta);
      const main = document.getElementById("main");
      if (main) {
        main.innerHTML = PS.router.errorView(err)
          + '<p>无法读取站点快照。请检查网络或离线站点服务是否已启动，再重新加载。</p>'
          + '<button class="btn" id="retry-boot">重新加载站点</button>';
        main.querySelector("#retry-boot").onclick = () => location.reload();
      }
      return;
    }
    applyMeta(meta);
    await PS.refreshUserState();
    PS.router.start();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
