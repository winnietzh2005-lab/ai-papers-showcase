/* P15 · 只处理本页生成的合成样例。密钥与字节保留在挂载实例内，不接入报告模型。 */
(function () {
  "use strict";
  const PS = window.PS;
  const tagBytes = 16;
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  const sample = "模拟论文 A17 · 已完成去重";

  // 按 logging_setup.RedactionFilter 的 5 条规则同序脱敏；只处理本页固定样例，不接收任意日志输入。
  function mask(line) {
    return line
      .replace(/\b(api[_-]?key|secret|password|passwd|token)\b\s*[=:]\s*\S+/gi, "$1=***")
      .replace(/[\p{L}\p{N}_.+-]+@[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+/gu, "[email_redacted]")
      .replace(/\bbearer\s+\S+/gi, "Bearer ***")
      .replace(/(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/g, "[hex64_redacted]")
      .replace(/("(?:api[_-]?key|secret|password|passwd|token)"\s*:\s*)"[^"]*"/g, '$1"***"');
  }
  PS.securityMask = mask;

  function unavailable(api) {
    if (window.isSecureContext === false) return "当前页面不是安全上下文，请使用 HTTPS 或本机回环地址。";
    if (typeof api?.getRandomValues !== "function" ||
        ["generateKey", "encrypt", "decrypt"].some(k => typeof api?.subtle?.[k] !== "function") ||
        typeof TextEncoder !== "function" || typeof TextDecoder !== "function")
      return "当前浏览器缺少 Web Crypto 或文本编解码能力。";
    return "";
  }

  PS.mountSecurityLab = function (host) {
    const api = window.crypto;
    const reason = unavailable(api);
    host.innerHTML = `
      <div class="card-title-row"><h2>安全实验室 · 浏览器实时演示</h2>
        <span class="badge blue">合成测试数据</span></div>
      <div class="bench-actions">
        <button type="button" class="btn primary" id="sl-encrypt">加密样例</button>
        <button type="button" class="btn" id="sl-clear">清除演示</button>
        <span class="sl-caption">AES-256-GCM · 每次加密生成新密钥和随机 nonce</span>
      </div>
      <div id="sl-packet" hidden>
        <div class="sl-grid">
          <div>原始明文<code id="sl-source"></code></div>
          <div>随机 nonce · 12 字节<code id="sl-iv"></code></div>
          <div>密文正文 · 十六进制<code id="sl-body"></code></div>
          <div>认证标签 · 16 字节<code id="sl-tag"></code></div>
        </div>
        <div class="bench-actions" role="group" aria-label="选择条件并执行认证解密">
          <button type="button" class="btn small primary" data-verify="normal">正常解密</button>
          <button type="button" class="btn small" data-verify="wrong_key">换一把密钥</button>
          <button type="button" class="btn small" data-verify="ciphertext">改动密文 1 位</button>
          <button type="button" class="btn small" data-verify="tag">改动标签 1 位</button>
        </div>
      </div>
      <div id="sl-result" role="status" aria-atomic="true">
        <span id="sl-message"></span><strong id="sl-plain"></strong>
      </div>
      <details id="sl-logs">
        <summary>日志脱敏对照 · 邮箱、令牌与 Bearer 凭据</summary>
        <div class="sl-grid">
          <div>脱敏前<code id="sl-before"></code></div>
          <div>脱敏后<code id="sl-after"></code></div>
        </div>
        <p>保留事件和状态，替换敏感字段。这里只处理固定样例，不读取或写入实际日志。</p>
      </details>
      <p class="card-foot">临时密钥不可导出。演示只在本页运行，清除或离开页面时释放引用。每次验证使用副本，单凭认证失败无法区分密钥错误和数据改动。</p>`;
    const el = id => host.querySelector("#sl-" + id);
    const encrypt = el("encrypt"), logs = el("logs"), result = el("result");
    const checks = host.querySelectorAll("[data-verify]");
    const fallback = reason && reason + " 仍可查看日志对照和下方 E5 历史记录。";
    const newKey = () => api.subtle.generateKey({name:"AES-GCM", length:256}, false, ["encrypt","decrypt"]);
    let packet = null, version = 0, disposed = false;

    function status(message, tone = "", plain = "") {
      el("plain").textContent = plain;
      el("message").textContent = message;
      result.dataset.tone = tone;
    }
    function controls(busy) {
      encrypt.disabled = busy || !!reason;
      encrypt.textContent = packet ? "重新加密" : "加密样例";
      checks.forEach(btn => { btn.disabled = busy || !packet; });
    }
    function discard() {
      // 清除或离页也使未结束的 Web Crypto 调用失效，迟到的结果不能写回。
      version++;
      packet = null;
      el("packet").hidden = true;
      for (const id of ["source", "iv", "body", "tag", "plain"]) el(id).textContent = "";
      controls(false);
    }
    function clear() {
      discard();
      logs.open = false;
      el("before").textContent = el("after").textContent = "";
      status(fallback || "演示已清除。可重新加密样例。");
    }
    logs.ontoggle = () => {
      const line = logs.open && !disposed
        ? "event=dedup status=ok\nemail=reader@example.invalid\ntoken=sample-A17\nAuthorization: Bearer sample-B17" : "";
      el("before").textContent = line;
      el("after").textContent = mask(line);
    };
    encrypt.onclick = async () => {
      if (disposed || encrypt.disabled) return;
      discard();
      const current = version;
      controls(true);
      status("正在生成临时密钥并加密…");
      try {
        const key = await newKey();
        if (current !== version) return;
        const params = {name:"AES-GCM", iv:api.getRandomValues(new Uint8Array(12)), tagLength:tagBytes * 8};
        const bytes = new Uint8Array(await api.subtle.encrypt(params, key, new TextEncoder().encode(sample)));
        if (current !== version) return;
        packet = {key, params, bytes};
        el("source").textContent = sample;
        el("iv").textContent = hex(params.iv);
        el("body").textContent = hex(bytes.subarray(0, -tagBytes));
        el("tag").textContent = hex(bytes.subarray(-tagBytes));
        el("packet").hidden = false;
        status("加密完成。先正常解密，再改变一个条件，观察能否还原。");
      } catch {
        if (current === version) status("浏览器未能完成 AES-GCM 加密。可重试或查看下方 E5 记录。", "error");
      } finally {
        if (current === version) controls(false);
      }
    };

    checks.forEach(btn => {
      btn.onclick = async () => {
        if (disposed || btn.disabled || !packet) return;
        const current = version, mode = btn.dataset.verify;
        const {key, params, bytes} = packet;
        controls(true);
        el("source").textContent = "";
        status("正在验证…");
        let decrypting = false;
        try {
          const trialKey = mode === "wrong_key" ? await newKey() : key;
          if (current !== version) return;
          // Web Crypto 以「密文正文 || 标签」返回。只改动副本，保证各次对照独立。
          const trial = bytes.slice();
          if (mode === "ciphertext") trial[0] ^= 1;
          if (mode === "tag") trial[trial.length - 1] ^= 1;
          decrypting = true;
          const decoded = await api.subtle.decrypt(params, trialKey, trial);
          decrypting = false;
          if (current !== version) return;
          const plain = new TextDecoder("utf-8", {fatal:true}).decode(decoded);
          if (mode === "normal" && plain === sample) {
            el("source").textContent = sample;
            status("认证通过 · 还原明文与原文一致", "ok", plain);
          }
          else status("结果与预设条件不符，未显示明文。", "error");
        } catch (err) {
          if (current !== version) return;
          if (decrypting && err?.name === "OperationError")
            status(btn.textContent + " · 认证失败，未返回明文。", "error");
          else status("浏览器未能完成验证，未显示明文。请重试。", "error");
        } finally {
          if (current === version) controls(false);
        }
      };
    });
    el("clear").onclick = clear;
    window.addEventListener("pagehide", clear);
    PS.router.onCleanup(() => {
      disposed = true;
      window.removeEventListener("pagehide", clear);
      clear();
    });
    controls(false);
    status(fallback || "点击「加密样例」，查看明文、密文和认证标签。");
  };
})();
