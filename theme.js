/* 在样式表加载前解析外观偏好。只保存明确选择的配色，与文献库开关、账号和路由独立。 */
(function () {
  "use strict";
  const key = "paperscope.theme";
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const normalize = value => value === "light" || value === "dark" ? value : "system";
  let choice = "system";
  let select;

  function apply() {
    const theme = choice === "system" ? (media?.matches ? "dark" : "light") : choice;
    if (select) select.value = choice;
    if (root.dataset.theme === theme) return;
    root.dataset.theme = theme;
    window.dispatchEvent(new Event("paperscope:theme"));
  }

  try { choice = normalize(localStorage.getItem(key)); } catch { /* 浏览器禁用本机存储 */ }
  apply();
  if (media?.addEventListener) media.addEventListener("change", apply);
  else media?.addListener(apply);
  window.addEventListener("storage", event => {
    if (event.key !== key && event.key !== null) return;
    if (event.storageArea !== localStorage) return;
    choice = normalize(event.newValue);
    apply();
  });
  document.addEventListener("DOMContentLoaded", () => {
    select = document.getElementById("theme-select");
    apply();
    select.addEventListener("change", () => {
      choice = normalize(select.value);
      apply();
      try {
        if (choice === "system") localStorage.removeItem(key);
        else localStorage.setItem(key, choice);
      } catch {
        window.PS?.toast?.("浏览器无法保存主题，本次选择仅在当前页面有效。");
      }
    });
  });
})();
