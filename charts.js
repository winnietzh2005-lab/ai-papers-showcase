/* PaperScope · 图表生命周期与统一配色（本地 ECharts 5.5.1；无 CDN）。
 * DOM 直接引用 CSS 变量，Canvas 在首次绘制和切换主题时读取同一套颜色。
 */
(function () {
  "use strict";
  const PS = window.PS;

  const PALETTE = {};
  function readPalette() {
    const css = getComputedStyle(document.documentElement);
    const color = name => css.getPropertyValue("--" + name).trim();
    Object.assign(PALETTE, {
      allBar: color("chart-bar"), allBarEdge: color("chart-partial"), edge: color("chart-edge"),
      axis: color("border-strong"), split: color("border-soft"), label: color("text-muted"),
      text: color("text"), paper: color("surface"), onFill: color("on-primary"),
      tooltipBg: color("tooltip"), tooltipBorder: color("tooltip-border"),
    });
    for (const tone of ["blue", "cyan", "purple", "ochre", "rose", "slate"]) {
      PALETTE[tone] = color("chart-" + tone);
    }
  }
  readPalette();

  // 主题顺序：4 个 arXiv 学科分类 + 1 组生成式 AI 关键词（两类口径不同，不混称）。
  const TOPIC_ORDER = ["cs.LG", "cs.CL", "cs.AI", "cs.CV", "genai_keywords"];
  const TOPIC_META = {
    "cs.AI": { label: "人工智能", kind: "category", tone: "blue" },
    "cs.LG": { label: "机器学习", kind: "category", tone: "cyan" },
    "cs.CL": { label: "计算语言学", kind: "category", tone: "purple" },
    "cs.CV": { label: "计算机视觉", kind: "category", tone: "ochre" },
    genai_keywords: { label: "生成式 AI 关键词", kind: "keywords", tone: "rose" },
  };
  function topicLabel(key) { return (TOPIC_META[key] && TOPIC_META[key].label) || key; }
  function topicColor(key) { return PALETTE[TOPIC_META[key]?.tone || "slate"]; }
  function topicFill(key) { return "var(--chart-" + (TOPIC_META[key]?.tone || "slate") + ")"; }

  const charts = new Map(); // id -> { instance, observer, el }

  /** 取得（或创建）指定容器的 ECharts 实例；容器消失/实例释放后自动重建。 */
  // 模板内的本地脚本仅在进入图表页时装载，快速切换页面共用加载任务。
  let pending;
  function load() {
    if (window.echarts) return Promise.resolve();
    if (!pending) pending = new Promise((resolve,reject)=>{
      const script = document.createElement("script");
      script.src = document.getElementById("chart-module").content.querySelector("script").src;
      script.onload = resolve;
      script.onerror = () => {
        pending = null;
        script.remove();
        reject(new Error("图表组件加载失败，请刷新重试。"));
      };
      document.head.appendChild(script);
    });
    return pending;
  }

  function chart(id, redraw) {
    const el = document.getElementById(id);
    if (!el || typeof window.echarts === "undefined") return null;
    let entry = charts.get(id);
    if (entry && (entry.instance.isDisposed() || entry.el !== el)) {
      if (entry.observer) entry.observer.disconnect();
      if (!entry.instance.isDisposed()) entry.instance.dispose();
      charts.delete(id);
      entry = null;
    }
    if (!entry) {
      const instance = window.echarts.init(el, null, { renderer: "canvas" });
      let observer = null;
      if (typeof ResizeObserver !== "undefined") {
        // 容器尺寸变化（侧栏折叠、窗口缩放、字体加载）触发 resize。
        observer = new ResizeObserver(() => { if (!instance.isDisposed()) instance.resize(); });
        observer.observe(el);
      }
      entry = { instance, observer, el };
      charts.set(id, entry);
    }
    entry.redraw = redraw;
    entry.instance.clear();
    return entry.instance;
  }

  /** 切换路由时释放全部图表实例、ResizeObserver 与监听。 */
  function disposeCharts() {
    for (const entry of charts.values()) {
      if (entry.observer) entry.observer.disconnect();
      if (!entry.instance.isDisposed()) entry.instance.dispose();
    }
    charts.clear();
  }

  const reducedMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)").matches : false;
  const FONT_STACK = '"Segoe UI", system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif';

  function baseOption() {
    return {
      animation: !reducedMotion,
      animationDuration: reducedMotion ? 0 : 220,
      textStyle: { fontFamily: FONT_STACK, color: PALETTE.text },
      tooltip: {
        trigger: "axis", confine: true, backgroundColor: PALETTE.tooltipBg,
        borderWidth: 1, borderColor: PALETTE.tooltipBorder,
        // 覆盖审计包含多渠道与日期，ECharts 默认不换行时会突破 confine 边界。
        extraCssText: "white-space:normal;overflow-wrap:anywhere;max-width:min(100%,380px);",
        textStyle: { color: "#ffffff", fontSize: 12 },
        axisPointer: { type: "shadow", shadowStyle: { color: "rgba(160,184,231,0.10)" } },
      },
      grid: { left: 8, right: 24, top: 30, bottom: 8, containLabel: true },
    };
  }

  function categoryAxis(data, extra) {
    return Object.assign({
      type: "category", data, axisTick: { show: false },
      axisLine: { lineStyle: { color: PALETTE.axis } },
      axisLabel: { color: PALETTE.label, fontSize: 12 },
    }, extra || {});
  }

  function valueAxis(extra) {
    return Object.assign({
      type: "value", axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: PALETTE.split } },
      axisLabel: { color: PALETTE.label, fontSize: 12 },
    }, extra || {});
  }

  // 不刷新路由或取数。仅重画仍挂载的图表，保留趋势图图例的选择与分页。
  window.addEventListener("paperscope:theme", () => {
    readPalette();
    for (const { el, instance, redraw } of charts.values()) {
      if (!el.isConnected || instance.isDisposed() || !redraw) continue;
      redraw(instance.getOption()?.legend?.[0]);
    }
  });

  window.addEventListener("resize", () => {
    for (const entry of charts.values()) if (!entry.instance.isDisposed()) entry.instance.resize();
  });

  PS.PALETTE = PALETTE;
  PS.TOPIC_ORDER = TOPIC_ORDER;
  PS.TOPIC_META = TOPIC_META;
  PS.topicLabel = topicLabel;
  PS.topicColor = topicColor;
  PS.topicFill = topicFill;
  PS.charts = { load, chart, disposeCharts, baseOption, categoryAxis, valueAxis, reducedMotion };
})();
