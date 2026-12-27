/* PaperScope · 图表生命周期与统一配色（本地 ECharts 5.5.1；无 CDN）。
 * 颜色与 style.css 的 token 对应：--primary #1d4ed8、--analytics #6d5bd0 等；
 * 主题色映射集中在此定义，页面/视图不再散落硬编码色值。
 */
(function () {
  "use strict";
  const PS = window.PS;

  const PALETTE = {
    blue: "#1d4ed8", purple: "#6d5bd0", cyan: "#0e7490", ochre: "#b45309",
    slate: "#475569", green: "#15803d", rose: "#9f1239", olive: "#7c6f3a",
    allBar: "#c5d8fe", allBarEdge: "#e4ebf8",
    axis: "#cbd5e1", split: "#eef2f7", label: "#64748b", text: "#112343",
    tooltipBg: "#112343",
  };

  // 主题顺序：4 个 arXiv 学科分类 + 1 组生成式 AI 关键词（两类口径不同，不混称）。
  const TOPIC_ORDER = ["cs.LG", "cs.CL", "cs.AI", "cs.CV", "genai_keywords"];
  const TOPIC_META = {
    "cs.AI": { label: "人工智能", kind: "category", color: PALETTE.blue },
    "cs.LG": { label: "机器学习", kind: "category", color: PALETTE.cyan },
    "cs.CL": { label: "计算语言学", kind: "category", color: PALETTE.purple },
    "cs.CV": { label: "计算机视觉", kind: "category", color: PALETTE.ochre },
    genai_keywords: { label: "生成式 AI 关键词", kind: "keywords", color: PALETTE.rose },
  };
  function topicLabel(key) { return (TOPIC_META[key] && TOPIC_META[key].label) || key; }
  function topicColor(key) { return (TOPIC_META[key] && TOPIC_META[key].color) || PALETTE.slate; }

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

  function chart(id) {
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
        trigger: "axis", confine: true, backgroundColor: PALETTE.tooltipBg, borderWidth: 0,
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

  window.addEventListener("resize", () => {
    for (const entry of charts.values()) if (!entry.instance.isDisposed()) entry.instance.resize();
  });

  PS.PALETTE = PALETTE;
  PS.TOPIC_ORDER = TOPIC_ORDER;
  PS.TOPIC_META = TOPIC_META;
  PS.topicLabel = topicLabel;
  PS.topicColor = topicColor;
  PS.charts = { load, chart, disposeCharts, baseOption, categoryAxis, valueAxis, reducedMotion };
})();
