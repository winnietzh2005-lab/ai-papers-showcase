/* PaperScope · 取数层（动态 REST 与静态只读数据适配）。
 *
 * 动态版：fetch /api/*；演示身份通过请求头 X-Role / X-User 传递（未建立登录会话）。
 * 静态版：只读 data/bundle.json、papers.json、abstracts/NNN.json；
 *         不请求用户态或管理接口，写入一律返回只读错误；无 meta 的 v1 静态包
 *         按保守能力降级（无写入、无用户态、检索不含摘要）。
 */
(function () {
  "use strict";
  const PS = window.PS;
  const STATIC_MODE = window.AI_PAPERS_STATIC === true;
  PS.STATIC = STATIC_MODE;
  PS.identity = { role: "readonly", user: "demo", epoch: 0 };
  PS.meta = null;
  PS.state = {
    userState: { subscriptions: [], read: [], favorites: [] },
    browse: { q: "", category: "", date_from: "", date_to: "", genai_keywords: false, sort: "published_desc", page: 1, page_size: 20 },
    keywords: { scope: "title_plus_abstract", top_k: 20 },
    trend: { granularity: "monthly", include_all: false },
    // 研究总览的返回上下文（主题 / 指标模式 / 所选月份 / 滚动位置），用于从论文探索「返回分析」恢复原图
    overview: { topic: null, metric: "count", month: null, scrollY: null },
    // 主题交叉分析的返回上下文（主题 / 比较范围 / 矩阵指标 / 选中单元格 / 滚动位置）
    analytics: { topic: null, range: null, matrix: "count", cell: null, scrollY: null },
    // 来源证据缓存（仅联动链接按需读取；普通探索不触发）
    evidence: {},
  };

  function staticError(status, detail) {
    const err = new Error(detail);
    err.status = status;
    return err;
  }

  async function api(path, options = {}) {
    if (STATIC_MODE) return staticApi(path, options);
    const headers = new Headers(options.headers || {});
    headers.set("X-Role", PS.identity.role);
    headers.set("X-User", PS.identity.user);
    const resp = await fetch(path, { ...options, headers });
    if (!resp.ok) {
      let detail = "";
      try { const body = await resp.json(); detail = body.detail || ""; } catch (_) { /* 非 JSON 错误体 */ }
      const err = new Error(detail || `请求失败（HTTP ${resp.status}）`);
      err.status = resp.status;
      throw err;
    }
    const ct = resp.headers.get("content-type") || "";
    return ct.includes("application/json") ? resp.json() : resp.text();
  }

  /* ---------- 静态只读数据（由 scripts/build_static.py 生成 data/*.json） ----------
   * Phase 2B-2.1 跨文件一致性校验：bundle.data_manifest 记录每个按需加载数据文件的
   * 相对路径、字节数与 SHA-256，并绑定完整数据集摘要 / E6 运行与规则 / 分词版本 /
   * 字段与记录数。按需取文件后先对原始字节核验（大小 + SHA-256），再解析和缓存；
   * 失败不缓存、允许重试。关键词相关文件（keyword_change.json / keyword_index.json）
   * 必须通过核验才可使用：摘要不符（跨版本混配/截断/被替换）、旧包缺清单、浏览器缺
   * crypto.subtle 时都明确拒绝并说明原因，不渲染错位结果、不把缺失字节当作零命中。
   * 普通论文浏览在无清单旧包或缺少 crypto.subtle 时保持原有降级行为（只校验字节数），
   * 但此时关键词精确入口仍被拒绝（索引按论文顺序寻址，列表与索引必须同时可信）。
   */
  const STATIC_DATA = {
    bundle: null, papers: null, paperPos: null, chunkSize: 500, abstracts: new Map(),
    keywordChange: null, keywordIndex: null,
    papersVerified: false,
    inflight: Object.create(null),
  };
  const STATIC_SUMMARY_FIELDS = [
    "paper_id", "title", "authors", "categories", "arxiv_primary_category",
    "published_at", "updated_at", "version", "source",
  ];

  function staticIntegrityError(message, code) {
    const err = new Error(message);
    err.code = code || "static_integrity";
    return err;
  }
  function hasSubtleCrypto() {
    return typeof crypto !== "undefined" && !!crypto && !!crypto.subtle
      && typeof crypto.subtle.digest === "function";
  }
  // 学院版离线打包 js-sha256。无任何校验器时维持原拒绝策略。
  function canHash() {
    return hasSubtleCrypto() || typeof window.sha256 === "function";
  }
  async function sha256Hex(buffer) {
    if (!hasSubtleCrypto()) return window.sha256(new Uint8Array(buffer));
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  function decodeUtf8(buffer) {
    if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(buffer);
    return Buffer.from(buffer).toString("utf8");
  }
  function parseJsonBuffer(buffer, label) {
    let text = "";
    try { text = decodeUtf8(buffer); } catch (_) { text = ""; }
    try { return JSON.parse(text); }
    catch (_) {
      throw staticIntegrityError(`${label} 不是有效的 JSON（文件损坏或响应被截断）：已拒绝使用。`, "invalid_json");
    }
  }
  /** 读取 bundle.data_manifest 中某相对路径的条目；旧包（无清单）返回 manifest=null。 */
  function manifestEntry(bundle, relPath) {
    const manifest = bundle && bundle.data_manifest;
    if (!manifest) return { manifest: null, entry: null };
    if (manifest.version !== 1 || manifest.algorithm !== "sha256" || !Array.isArray(manifest.files)) {
      return { manifest: { invalid: true }, entry: null };
    }
    return { manifest, entry: manifest.files.find((f) => f && f.path === relPath) || null };
  }
  /** 清单自身声明与 bundle 内容（数据集摘要 / 记录数 / E6 运行 / 分词版本）互相印证。 */
  function assertManifestBinding(bundle) {
    const m = bundle && bundle.data_manifest;
    if (!m || !m.binding) return;
    const b = m.binding;
    const meta = bundle.meta || {};
    const kwPtr = bundle.keyword_change || {};
    const kwSnap = kwPtr.snapshot || {};
    const bad = (why) => staticIntegrityError(
      `静态构建清单与 bundle 绑定信息不一致（${why}）：构建包可能被修改或混配，已拒绝使用该数据文件。`, "manifest_binding");
    const metaSha = (meta.dataset && meta.dataset.sha256) || null;
    const srcSha = (bundle.source && bundle.source.clean_file_sha256) || null;
    if (b.dataset_sha256 && metaSha && b.dataset_sha256 !== metaSha) throw bad("数据集摘要");
    if (b.dataset_sha256 && srcSha && b.dataset_sha256 !== srcSha) throw bad("数据集摘要");
    if (b.record_count != null) {
      if (bundle.source && bundle.source.record_count != null && b.record_count !== bundle.source.record_count) throw bad("记录数");
      if (bundle.papers && bundle.papers.count != null && b.record_count !== bundle.papers.count) throw bad("记录数");
    }
    if (b.e6_run_dir !== undefined && kwSnap.e6_run_dir !== undefined && (b.e6_run_dir || null) !== (kwSnap.e6_run_dir || null)) {
      throw bad("E6 运行");
    }
    if (b.tokenizer_version && kwPtr.tokenizer_version && b.tokenizer_version !== kwPtr.tokenizer_version) throw bad("分词规则版本");
    if (b.tokenizer_version && PS.keywordChange && b.tokenizer_version !== PS.keywordChange.TOKENIZER_VERSION) {
      throw bad("分词规则版本（与当前前端规则不一致）");
    }
  }
  async function fetchRawBuffer(url) {
    let resp;
    try { resp = await fetch(url); }
    catch (_) { throw new Error(`静态数据加载失败：${url}（网络错误）`); }
    if (!resp.ok) throw new Error(`静态数据加载失败：${url}（HTTP ${resp.status}）`);
    return resp.arrayBuffer();
  }
  /**
   * 按需取文件并核验原始字节，再解析。
   * - requireIntegrity=true：缺清单/条目、条目格式非法、大小或 SHA-256 不符、无 crypto.subtle 都抛错；
   * - allowNoSubtle=true（仅 papers / 摘要分块）：浏览器缺 crypto.subtle 时仍校验字节数后降级解析，
   *   返回 verified=false（关键词入口会据此拒绝）；
   * - 无 data_manifest 的旧包：非必需时按旧行为解析（legacy=true，verified=false）。
   */
  async function fetchVerifiedJson(url, relPath, options = {}) {
    const { requireIntegrity = false, allowNoSubtle = false, label = relPath } = options;
    const bundle = await loadStaticBundle();
    const { manifest, entry } = manifestEntry(bundle, relPath);
    if (manifest && manifest.invalid) {
      throw staticIntegrityError("静态构建清单 data_manifest 格式无效（version/algorithm/files）：已拒绝使用按需数据文件。", "manifest_invalid");
    }
    if (manifest) assertManifestBinding(bundle);
    if (!entry) {
      if (manifest) {
        throw staticIntegrityError(`静态构建清单缺少 ${label} 的校验条目（data_manifest.files），无法核验其完整性与版本：已拒绝使用，请重新构建静态站。`, "manifest_entry_missing");
      }
      if (requireIntegrity) {
        throw staticIntegrityError(`该静态构建包缺少数据文件校验清单（bundle.data_manifest，旧版构建包），无法核验 ${label} 与论文列表的完整性和版本一致性：已拒绝使用，请重新构建静态站或在完整版使用。`, "manifest_missing");
      }
      const legacyBuffer = await fetchRawBuffer(url);
      return { data: parseJsonBuffer(legacyBuffer, label), verified: false, legacy: true };
    }
    const shaOk = typeof entry.sha256 === "string" && /^[0-9a-f]{64}$/i.test(entry.sha256);
    if (!shaOk || !Number.isInteger(entry.bytes) || entry.bytes < 0) {
      throw staticIntegrityError(`静态构建清单中 ${label} 的条目格式无效（缺少 bytes 或合法 sha256）：已拒绝使用。`, "manifest_entry_invalid");
    }
    const buffer = await fetchRawBuffer(url);
    if (buffer.byteLength !== entry.bytes) {
      throw staticIntegrityError(`${label} 的文件大小与构建清单不一致（期望 ${entry.bytes} 字节，实际 ${buffer.byteLength} 字节）：文件被截断、损坏或来自另一构建版本，已拒绝使用（不渲染错位结果）。`, "size_mismatch");
    }
    if (!canHash()) {
      if (requireIntegrity || !allowNoSubtle) {
        throw staticIntegrityError(`当前浏览器环境无法计算 SHA-256（crypto.subtle 不可用，需 HTTPS 或 localhost/127.0.0.1 安全上下文），无法核验 ${label} 的完整性，已拒绝使用该文件。普通论文浏览仍可使用。`, "verify_unavailable");
      }
      return { data: parseJsonBuffer(buffer, label), verified: false, legacy: false, unverifiedReason: "no_subtle_crypto" };
    }
    let hex;
    try { hex = await sha256Hex(buffer); }
    catch (_) {
      throw staticIntegrityError(`计算 ${label} 的 SHA-256 失败，无法核验文件完整性，已拒绝使用该文件。`, "verify_unavailable");
    }
    if (hex !== String(entry.sha256).toLowerCase()) {
      throw staticIntegrityError(`${label} 的内容摘要与构建清单不一致（期望 ${String(entry.sha256).slice(0, 12)}…，实际 ${hex.slice(0, 12)}…）：检测到跨版本混配、截断或被替换的文件，已拒绝使用（不渲染错位结果）。`, "digest_mismatch");
    }
    return { data: parseJsonBuffer(buffer, label), verified: true, legacy: false };
  }
  /** 同一文件的并发请求共用一次加载；成功才写入缓存，失败清除在途记录以便重试。 */
  function onceStatic(key, loader) {
    if (STATIC_DATA[key]) return Promise.resolve(STATIC_DATA[key]);
    if (STATIC_DATA.inflight[key]) return STATIC_DATA.inflight[key];
    const task = Promise.resolve().then(loader).then((value) => {
      STATIC_DATA[key] = value;
      delete STATIC_DATA.inflight[key];
      return value;
    }, (err) => {
      delete STATIC_DATA.inflight[key];
      throw err;
    });
    STATIC_DATA.inflight[key] = task;
    return task;
  }

  async function staticFetchJson(url) {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`静态数据加载失败：${url}（HTTP ${resp.status}）`);
    return resp.json();
  }

  async function loadStaticBundle() {
    if (!STATIC_DATA.bundle) STATIC_DATA.bundle = await staticFetchJson("data/bundle.json");
    return STATIC_DATA.bundle;
  }

  async function loadStaticPapers() {
    if (STATIC_DATA.papers) return STATIC_DATA.papers;
    return onceStatic("papers", async () => {
      const bundle = await loadStaticBundle();
      const result = await fetchVerifiedJson("data/papers.json", "data/papers.json", {
        requireIntegrity: false, allowNoSubtle: true, label: "论文列表 data/papers.json",
      });
      const papers = result.data;
      if (!Array.isArray(papers)) {
        throw staticIntegrityError("论文列表 data/papers.json 格式无效（应为数组）：已拒绝使用。", "invalid_papers");
      }
      if (bundle.papers && bundle.papers.count != null && papers.length !== bundle.papers.count) {
        throw staticIntegrityError(`论文列表 data/papers.json 条数（${papers.length}）与 bundle 声明（${bundle.papers.count}）不一致：文件与构建包不匹配，已拒绝使用。`, "papers_count_mismatch");
      }
      STATIC_DATA.papersVerified = result.verified === true;
      STATIC_DATA.chunkSize = (bundle.papers && bundle.papers.chunk_size) || 500;
      const pos = new Map();
      papers.forEach((paper, index) => pos.set(paper.paper_id, index));
      STATIC_DATA.paperPos = pos;
      return papers;
    });
  }

  async function loadStaticAbstract(index) {
    const chunkSize = STATIC_DATA.chunkSize || 500;
    const chunk = Math.floor(index / chunkSize);
    if (!STATIC_DATA.abstracts.has(chunk)) {
      const name = String(chunk).padStart(3, "0");
      const rel = `data/abstracts/${name}.json`;
      const result = await fetchVerifiedJson(rel, rel, {
        requireIntegrity: false, allowNoSubtle: true, label: `摘要分块 ${rel}`,
      });
      if (!Array.isArray(result.data)) {
        throw staticIntegrityError(`${rel} 格式无效（应为数组）：已拒绝显示该摘要。`, "invalid_abstract_chunk");
      }
      STATIC_DATA.abstracts.set(chunk, result.data);
    }
    return STATIC_DATA.abstracts.get(chunk)[index % chunkSize] || "";
  }

  // 仅在明确选择摘要检索后扫描。四路限并发，分块校验失败时拒绝整次查询。
  async function scanAbstracts(papers, options, visit) {
    if (!STATIC_DATA.papersVerified || !canHash()) throw new Error("摘要检索需要通过 SHA-256 核验的论文列表。");
    const size=STATIC_DATA.chunkSize, total=Math.ceil(papers.length/size);
    let next=0, done=0, failed=false;
    const worker=async()=>{
      while (!failed && next<total) {
        options.signal?.throwIfAborted();
        const start=next++*size;
        try {
          await loadStaticAbstract(start);
          const rows=STATIC_DATA.abstracts.get(start/size);
          const count=Math.min(size,papers.length-start);
          if (rows.length!==count || rows.some(x=>typeof x!=="string")) {
            STATIC_DATA.abstracts.delete(start/size);
            throw new Error("摘要分块内容不完整，请刷新后重试。");
          }
          rows.forEach((text,i)=>visit(text,start+i));
          options.onProgress?.(++done,total);
        } catch (err) { failed=true; throw err; }
      }
    };
    await Promise.all(Array.from({length:Math.min(4,total)},worker));
  }

  async function abstractHits(papers,query,options) {
    const hits=new Set();
    await scanAbstracts(papers,options,(text,i)=>{
      if (query===null ? !text.trim() : text.toLowerCase().includes(query)) hits.add(i);
    });
    return hits;
  }

  // 订阅按连续子串匹配，不能直接套用精确分词索引。未索引的规则共用一次全量扫描。
  async function subscriptionHits(papers,rules,onProgress) {
    if (!STATIC_DATA.papersVerified) throw new Error("论文列表未通过核验，无法匹配订阅。");
    const bundle=await loadStaticBundle();
    const bytes=Math.ceil(papers.length/8);
    const lookup=await onceStatic("subscriptions",async()=>{
      if (!bundle.subscriptions) return {fold:{},masks:{}};
      const path="data/subscriptions.json";
      const {data}=await fetchVerifiedJson(path,path,{requireIntegrity:true});
      if (bundle.subscriptions!==path || data.version!==1 || !data.masks || !data.fold ||
          data.sha256!==bundle.meta.dataset.sha256 || data.count!==papers.length)
        throw new Error("订阅索引与当前快照不符，请刷新重试。");
      return data;
    });
    const fold=s=>s.trim().replace(/\s+/gu," ").replace(/[A-Z\u0080-\u{10ffff}]/gu,c=>lookup.fold[c]??c.toLowerCase());
    const unresolved=new Map(), masks=new Map();
    const cache=STATIC_DATA.watchCache ||= new Map();
    const active=new Set(rules.map(r=>fold(r.value)));
    for(const key of cache.keys()) if(!active.has(key)) cache.delete(key);
    for(const r of rules) {
      const term=r.term=fold(r.value);
      if(cache.has(term)){ masks.set(r.id,cache.get(term)); continue; }
      const encoded=Object.hasOwn(lookup.masks,term)?lookup.masks[term]:null;
      if(encoded==null) {
        if(!unresolved.has(term)) unresolved.set(term,new Uint8Array(bytes));
        masks.set(r.id,unresolved.get(term));
      } else {
        const bits=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
        if(bits.length!==bytes || (papers.length%8 && (bits[bytes-1] >> (papers.length%8))))
          throw new Error("订阅位图与论文数量不符。");
        masks.set(r.id,bits);
      }
    }
    if(unresolved.size) await scanAbstracts(papers,{onProgress},(text,i)=>{
      const abstract=fold(text);
      for(const [term,bits] of unresolved) if(abstract.includes(term)) bits[i>>3]|=1<<(i&7);
    });
    for(const r of rules) cache.set(r.term,masks.get(r.id));
    return {fold,matches:(id,i)=>!!(masks.get(id)[i>>3] & (1<<(i&7)))};
  }

  /** 关键词聚合文件的内容级绑定（快照 / 规则 / 分词版本 / 字段与记录数 / 候选词数）。 */
  function assertKeywordChangeBinding(doc, bundle) {
    const KW = PS.keywordChange;
    const invalid = (why) => staticIntegrityError(`关键词聚合数据 data/keyword_change.json 缺少必要字段或格式无效（${why}）：已拒绝使用。`, "keyword_change_invalid");
    const bad = (why) => staticIntegrityError(`关键词聚合数据 data/keyword_change.json 与当前构建包版本不一致（${why}）：已拒绝使用该异版榜单，请重新构建静态站或在完整版使用；独立可核验的论文列表不受影响。`, "keyword_change_mismatch");
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw invalid("非对象");
    if (!doc.snapshot || typeof doc.snapshot !== "object") throw invalid("缺 snapshot");
    if (!doc.periods || !Array.isArray(doc.periods.months)) throw invalid("缺 periods");
    if (!doc.dataset || typeof doc.dataset !== "object") throw invalid("缺 dataset");
    if (!doc.lookup || typeof doc.lookup !== "object" || Array.isArray(doc.lookup)) throw invalid("缺 lookup");
    if (!doc.lookup_meta || typeof doc.lookup_meta !== "object") throw invalid("缺 lookup_meta");
    if (!Array.isArray(doc.fields) || !Array.isArray(doc.scopes) || !Array.isArray(doc.phrase_df)) throw invalid("缺 fields/scopes/phrase_df");
    const ptr = (bundle && bundle.keyword_change) || {};
    const ptrSnap = ptr.snapshot || {};
    const snap = doc.snapshot;
    for (const key of ["dataset_sha256", "e6_run_dir", "tokenizer_version", "generated_at", "rule_source", "rule_run_dir"]) {
      if (ptrSnap[key] != null && snap[key] !== ptrSnap[key]) throw bad(`快照字段 ${key} 不一致`);
    }
    if (snap.tokenizer_version !== KW.TOKENIZER_VERSION) throw bad(`分词规则版本 ${snap.tokenizer_version} 与当前前端规则 ${KW.TOKENIZER_VERSION} 不一致`);
    const metaSha = bundle && bundle.meta && bundle.meta.dataset && bundle.meta.dataset.sha256;
    if (metaSha && snap.dataset_sha256 !== metaSha) throw bad("数据集摘要不一致");
    const recordCount = bundle && bundle.source ? bundle.source.record_count : null;
    if (recordCount != null && doc.dataset.record_count != null && doc.dataset.record_count !== recordCount) throw bad("记录数不一致");
    const fields = doc.fields.map((f) => (f && f.key) || "");
    if (fields.length !== 2 || fields[0] !== "title" || fields[1] !== "title_plus_abstract") throw bad("字段表不一致");
    const lookupCount = Object.keys(doc.lookup).length;
    if (typeof doc.lookup_meta.terms === "number" && lookupCount !== doc.lookup_meta.terms) throw bad("候选词表数量与 lookup_meta 不一致");
    if (ptr.candidate_terms != null && lookupCount !== ptr.candidate_terms) throw bad("候选词表数量与 bundle 指针不一致");
    const rule = (bundle && bundle.topic_cross && bundle.topic_cross.rule) || null;
    if (rule && doc.rule) {
      if (doc.rule.source !== rule.source || (doc.rule.run_dir || null) !== (rule.run_dir || null)) throw bad("主题规则运行不一致");
      if (JSON.stringify(doc.rule.categories || []) !== JSON.stringify(rule.categories || [])) throw bad("主题分类规则不一致");
      if (JSON.stringify(doc.rule.keyword_phrases || []) !== JSON.stringify(rule.keyword_phrases || [])) throw bad("关键词短语规则不一致");
    }
    const expectedScopes = ["all", ...((rule && rule.categories) || []), "genai_keywords"];
    if (rule && JSON.stringify(doc.scopes.map((s) => s && s.key)) !== JSON.stringify(expectedScopes)) throw bad("范围表不一致");
  }

  /** 关键词命中索引的结构与快照绑定（n / 分词版本 / 候选词数 / 短语键必须与 bundle、papers 一致）。 */
  function assertKeywordIndexBinding(kwIndex, papers, bundle) {
    const KW = PS.keywordChange;
    const invalid = (why) => staticIntegrityError(`关键词命中索引 data/keyword_index.json 损坏或与当前构建包不一致（${why}）：已拒绝精确筛选，不会把缺失字节解释为零命中，也不会退回普通关键词子串检索。`, "keyword_index_mismatch");
    if (!kwIndex || typeof kwIndex !== "object" || Array.isArray(kwIndex)) throw invalid("格式无效");
    if (kwIndex.version !== 1) throw invalid("格式版本不受支持");
    if (!kwIndex.terms || typeof kwIndex.terms !== "object" || Array.isArray(kwIndex.terms)) throw invalid("缺 terms");
    if (!kwIndex.phrases || typeof kwIndex.phrases !== "object" || Array.isArray(kwIndex.phrases)) throw invalid("缺 phrases");
    if (!kwIndex.snapshot || typeof kwIndex.snapshot !== "object") throw invalid("缺 snapshot");
    if (!Number.isInteger(kwIndex.n) || kwIndex.n !== papers.length) throw invalid(`n=${kwIndex.n} 与论文列表 ${papers.length} 条不一致`);
    if (kwIndex.snapshot.tokenizer_version !== KW.TOKENIZER_VERSION) throw invalid(`分词规则版本 ${kwIndex.snapshot.tokenizer_version} 与当前前端规则 ${KW.TOKENIZER_VERSION} 不一致`);
    if (kwIndex.field !== "title_plus_abstract") throw invalid("字段范围不受支持");
    const ptr = (bundle && bundle.keyword_change) || {};
    const ptrSnap = ptr.snapshot || {};
    for (const key of ["dataset_sha256", "e6_run_dir", "tokenizer_version", "generated_at", "rule_source", "rule_run_dir"]) {
      if (ptrSnap[key] != null && kwIndex.snapshot[key] !== ptrSnap[key]) throw invalid(`快照字段 ${key} 不一致`);
    }
    if (bundle && bundle.source && bundle.source.record_count != null && kwIndex.n !== bundle.source.record_count) throw invalid("记录数与 bundle 不一致");
    const termsCount = Object.keys(kwIndex.terms).length;
    if (kwIndex.meta && typeof kwIndex.meta.terms === "number" && termsCount !== kwIndex.meta.terms) throw invalid("词元数与 meta 不一致");
    if (ptr.candidate_terms != null && termsCount !== ptr.candidate_terms) throw invalid("候选词数与 bundle 指针不一致");
    const phraseKeys = Object.keys(kwIndex.phrases).sort();
    if (kwIndex.meta && Array.isArray(kwIndex.meta.phrases)) {
      const listed = kwIndex.meta.phrases.map((p) => String(p)).sort();
      if (JSON.stringify(phraseKeys) !== JSON.stringify(listed)) throw invalid("短语键与 meta 不一致");
    }
  }

  /** Phase 2B-2：按需加载关键词聚合（必须通过文件清单核验与内容绑定）。 */
  async function loadStaticKeywordChange() {
    return onceStatic("keywordChange", async () => {
      const bundle = await loadStaticBundle();
      const result = await fetchVerifiedJson("data/keyword_change.json", "data/keyword_change.json", {
        requireIntegrity: true, allowNoSubtle: false, label: "关键词聚合数据 data/keyword_change.json",
      });
      assertKeywordChangeBinding(result.data, bundle);
      return result.data;
    });
  }
  /** Phase 2B-2.1：关键词命中索引按论文顺序寻址——先确认 papers.json 已通过核验，再核验索引并绑定快照。 */
  async function loadStaticKeywordIndex() {
    return onceStatic("keywordIndex", async () => {
      const bundle = await loadStaticBundle();
      if (!canHash()) {
        throw staticIntegrityError("当前浏览器环境无法计算 SHA-256（crypto.subtle 不可用，需 HTTPS 或 localhost/127.0.0.1 安全上下文），无法核验关键词命中索引与论文列表的完整性：已拒绝精确筛选与关键词分析；普通论文浏览仍可使用。", "verify_unavailable");
      }
      const papers = await loadStaticPapers();
      if (STATIC_DATA.papersVerified !== true) {
        throw staticIntegrityError("无法核验论文列表 data/papers.json 的完整性（静态构建包缺少数据文件校验清单 data_manifest，为旧版/被篡改，或浏览器无法计算 SHA-256）：关键词命中索引按论文顺序寻址，已拒绝精确筛选；不会把缺失当作零命中，也不会退回普通关键词子串检索。", "papers_unverified");
      }
      const result = await fetchVerifiedJson("data/keyword_index.json", "data/keyword_index.json", {
        requireIntegrity: true, allowNoSubtle: false, label: "关键词命中索引 data/keyword_index.json",
      });
      assertKeywordIndexBinding(result.data, papers, bundle);
      return result.data;
    });
  }

  function bibtexEscapeStatic(value) {
    let text = String(value ?? "").replace(/[{}]/g, "");
    const map = { "\\": "\\textbackslash{}", "&": "\\&", "%": "\\%", "$": "\\$", "#": "\\#", "_": "\\_" };
    return text.replace(/[\\&%$#_]/g, (ch) => map[ch]);
  }

  function staticBibtex(record) {
    const id = record.paper_id;
    const title = bibtexEscapeStatic(record.title || "").replace(/[A-Za-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*/g,"{$&}");
    const authors = (record.authors || []).map(bibtexEscapeStatic).join(" and ");
    const year = String(record.published_at || "").slice(0, 4) || "n.d.";
    const primary = bibtexEscapeStatic(record.arxiv_primary_category || "");
    return `@misc{${id},\n` +
      `  title = {${title}},\n` +
      `  author = {${authors}},\n` +
      `  year = {${year}},\n` +
      `  eprint = {${id}},\n` +
      `  archivePrefix = {arXiv},\n` +
      `  primaryClass = {${primary}},\n` +
      `  url = {https://arxiv.org/abs/${id}}\n}`;
  }

  // 简报按周取数。静态站只读取通过清单核验的论文列表，课程版一次取一周的并集。
  PS.briefingCitations = async function (period, groups, snap, signal) {
    const {week, matched_ids: ids} = period;
    let items;
    if (STATIC_MODE) {
      const papers = await loadStaticPapers();
      if (!STATIC_DATA.papersVerified || STATIC_DATA.bundle.data_manifest?.binding?.dataset_sha256 !== snap ||
          STATIC_DATA.paperPos.size !== papers.length) throw staticIntegrityError("论文快照无法核验。");
      items = ids.map(id => papers[STATIC_DATA.paperPos.get(id)]);
    } else {
      const query = new URLSearchParams({week, groups, snap});
      const result = await PS.api("/api/analysis/briefings/citations?" + query, {signal});
      if (result?.sha256 !== snap || result.week !== week) throw staticError(409, "论文快照不一致。");
      items = result.items;
    }
    signal.throwIfAborted();
    if (!Array.isArray(items) || items.length !== ids.length) throw Error("论文条数不符。");
    const present = value => typeof value === "string" && value.trim();
    return items.map((record, i) => {
      if (record?.paper_id !== ids[i] || !present(record.title) || !Array.isArray(record.authors) ||
          !record.authors.length || !record.authors.every(present) ||
          !/^\d{4}-/.test(record.published_at) || !present(record.arxiv_primary_category))
        throw Error("论文编号或引用字段不完整。");
      return staticBibtex(record);
    });
  };

  /** 静态组合筛选用：按 E6 规则分类表 + papers.json 的 genai_keywords 派生标记得到五组命中。 */
  const DEFAULT_TOPIC_CATEGORIES = ["cs.LG", "cs.CL", "cs.AI", "cs.CV"];
  // 固定 LG、CL、AI、CV 位序，与动态查询 river_mask 一致。关键词不改变分组。
  PS.riverMask = paper => DEFAULT_TOPIC_CATEGORIES.reduce((mask, key, i) =>
    (paper.categories || []).includes(key) ? mask | (1 << i) : mask, 0);
  function staticTopicHits(paper, categories) {
    const cats = paper.categories || [];
    const hits = [];
    for (const cat of categories) if (cats.includes(cat)) hits.push(cat);
    if (paper.genai_keywords === true) hits.push("genai_keywords");
    return hits;
  }
  /** 解析并校验 groups / group_mode（与动态版 /api/papers 同一约定）；非法时抛错。 */
  function parseTopicGroups(params, categories) {
    const raw = (params.get("groups") || "").trim();
    const modeRaw = (params.get("group_mode") || "").trim();
    const mode = modeRaw || "all";
    if (!raw && !modeRaw) return { groups: [], mode: "all" };
    if (!raw && mode !== "all") throw new Error("group_mode 需要配合 groups 使用。");
    if (!["all", "only", "multi"].includes(mode)) throw new Error("group_mode 仅支持 all / only / multi。");
    const allowed = [...categories, "genai_keywords"];
    const requested = raw.split(",").map((s) => s.trim()).filter(Boolean);
    const unknown = requested.filter((g) => !allowed.includes(g));
    if (!requested.length || unknown.length) {
      throw new Error(`groups 含未知主题键：${unknown.join(", ") || "（空）"}；允许值：${allowed.join(", ")}。`);
    }
    const wanted = new Set(requested);
    const groups = allowed.filter((g) => wanted.has(g));
    if ((mode === "only" || mode === "multi") && groups.length !== 1) {
      throw new Error(`group_mode=${mode} 需要且只需要一个主题键。`);
    }
    return { groups, mode };
  }
  function staticSearchPapers(papers, params, options = {}) {
    const river = params.get("river_mask");
    if (river !== null && !/^(?:[0-9]|1[0-5])$/.test(river)) throw new Error("无效的四分类组合");
    const positions = river === null ? null : options.positions || new Map(papers.map((p, i) => [p.paper_id, i]));
    const query = (params.get("q") || "").trim().toLowerCase();
    const titleQuery = (params.get("title") || "").trim().toLowerCase();
    const author = (params.get("author") || "").trim().toLowerCase();
    const exact = (params.get("paper_id") || "").trim();
    const related = params.get("related_to")?.trim();
    const seed = related == null ? null : papers.find(p => p.paper_id === related);
    if (related != null && !seed) throw new Error("未找到相关论文的起始编号");
    const seedTerms = seed && new Set(PS.keywordChange.tokenizeText(seed.title));
    const reasons = new Map();
    const category = (params.get("category") || "").trim();
    const dateFrom = (params.get("date_from") || "").slice(0, 10);
    const dateTo = (params.get("date_to") || "").slice(0, 10);
    const genai = (params.get("genai_keywords") || "") === "1";
    const sort = params.get("sort") || "";
    const page = Math.max(1, Number(params.get("page") || 1) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(params.get("page_size") || 20) || 20));
    const ruleCategories = Array.isArray(options.categories) && options.categories.length
      ? options.categories : DEFAULT_TOPIC_CATEGORIES;
    const { groups, mode: groupMode } = parseTopicGroups(params, ruleCategories);

    // Phase 2B-2：精确词元 / 短语筛选（与动态版 /api/papers?term&kw_field&phrase 同口径；
    // 静态版只收录候选词与 E6 预设短语的命中索引，未收录明确报错，绝不退回普通 q 子串检索）。
    const KW = PS.keywordChange;
    const termRaw = (params.get("term") || "").trim();
    const phraseRaw = (params.get("phrase") || "").trim();
    const kwFieldRaw = (params.get("kw_field") || "").trim();
    let term = null;
    let phrase = null;
    let kwField = "";
    if (termRaw) {
      term = KW.normalizeTerm(termRaw);
      if (!term) throw new Error("term 必须是分词规则下的单个完整词元（小写字母开头，可含数字与连字符，非停用词，长度 2–80 字符）；短语请使用 phrase 参数。");
    }
    if (phraseRaw) {
      phrase = KW.normalizePhrase(phraseRaw);
      if (!phrase) throw new Error("phrase 需为 1–80 个字符且包含字母或数字的短语。");
    }
    if (term && phrase) throw new Error("term 与 phrase 只能使用一种精确筛选。");
    if (kwFieldRaw) {
      if (kwFieldRaw !== "title" && kwFieldRaw !== "title_plus_abstract") {
        throw new Error("kw_field 仅支持 title / title_plus_abstract。");
      }
      if (!term) throw new Error("kw_field 需要配合 term 使用。");
    }
    if (term) kwField = kwFieldRaw || "title_plus_abstract";
    let termHit = null;
    let phraseHit = null;
    if (term || phrase) {
      const kwIndex = options.keywordIndex;
      if (!kwIndex || !kwIndex.terms) {
        throw new Error(term
          ? "当前静态构建包不含关键词命中索引（缺 keyword_index.json），无法执行精确词元筛选；不会退回为普通关键词子串检索。"
          : "当前静态构建包不含关键词命中索引（缺 keyword_index.json），无法执行精确短语筛选；不会退回为普通关键词子串检索。");
      }
      // Phase 2B-2.1：索引必须与论文列表、bundle 快照/分词版本/候选词数一致（按位置寻址不能跨版本套用）
      assertKeywordIndexBinding(kwIndex, papers, options.bundle || null);
    }
    if (term) {
      const kwIndex = options.keywordIndex;
      const enc = Object.prototype.hasOwnProperty.call(kwIndex.terms, term) ? kwIndex.terms[term] : null;
      if (!enc) {
        throw new Error(`该静态构建包未收录词元「${term}」的命中索引（仅收录榜单展示候选词与预设短语），无法精确查询；不会退回为普通关键词子串检索。`);
      }
      termHit = KW.hitTester(enc, kwIndex.n); // 损坏/截断/歧义编码直接抛错，不解释为零命中
    }
    if (phrase) {
      const kwIndex = options.keywordIndex;
      const enc = Object.prototype.hasOwnProperty.call(kwIndex.phrases, phrase) ? kwIndex.phrases[phrase] : null;
      if (!enc) {
        throw new Error(`该静态构建包未收录短语「${phrase}」的命中索引（仅收录 E6 预设短语），无法精确查询；不会退回为普通关键词子串检索。`);
      }
      phraseHit = KW.hitTester(enc, kwIndex.n);
    }

    const missing=params.get("missing_field");
    if (missing!==null && ![...STATIC_SUMMARY_FIELDS,"abstract","collected_at","validation_status"].includes(missing))
      throw new Error("未知治理字段");
    let items = papers.filter((paper, paperIndex) => {
      if (missing==="abstract") {
        if (!options.blankAbstracts?.has(paperIndex)) return false;
      } else if (missing) {
        const value=paper[missing];
        if (value!=null && (Array.isArray(value) ? value.length : String(value).trim())) return false;
      }
      if (exact && paper.paper_id !== exact) return false;
      if (author && !(paper.authors || []).some(name => name.toLowerCase().includes(author))) return false;
      if (titleQuery && !(paper.title || "").toLowerCase().includes(titleQuery)) return false;
      if (termHit) {
        if (!termHit(paperIndex)) return false;
        if (kwField === "title") {
          const titleTokens = new Set(KW.tokenizeText(paper.title));
          if (!titleTokens.has(term)) return false;
        }
      }
      if (phraseHit && !phraseHit(paperIndex)) return false;
      if (query) {
        const fields=[paper.title,paper.paper_id,...(paper.categories||[]),...(paper.authors||[])];
        if (!fields.some(v=>String(v||"").toLowerCase().includes(query)) && !options.abstractHits?.has(paperIndex)) return false;
      }
      // 分类过滤：categories 内任一分类命中（多标签，不只看主分类）
      if (category && !(paper.categories || []).includes(category)) return false;
      // genai_keywords：构建时按 E6 同一短语口径计算的派生标记（不加载摘要）
      if (genai && paper.genai_keywords !== true) return false;
      // Phase 2B-1 组合筛选：与动态版 assign_topics 同口径（分类任一命中 + genai 派生标记）
      if (groups.length) {
        const hits = staticTopicHits(paper, ruleCategories);
        if (groupMode === "only") {
          if (!(hits.length === 1 && hits[0] === groups[0])) return false;
        } else if (groupMode === "multi") {
          if (!(hits.includes(groups[0]) && hits.length >= 2)) return false;
        } else if (!groups.every((g) => hits.includes(g))) {
          return false;
        }
      }
      const day = String(paper.published_at || "").slice(0, 10);
      if (dateFrom && day < dateFrom) return false;
      if (dateTo && day > dateTo) return false;
      if (positions && (!paper.paper_id || positions.get(paper.paper_id) !== paperIndex ||
          PS.riverMask(paper) !== Number(river))) return false;
      if (seed) {
        if (paper.paper_id === seed.paper_id) return false;
        const terms = [...new Set(PS.keywordChange.tokenizeText(paper.title))].filter(t => seedTerms.has(t)).sort();
        const categories = [...new Set(paper.categories || [])].filter(c => (seed.categories || []).includes(c)).sort();
        if (!terms.length || (terms.length < 2 && !categories.length)) return false;
        reasons.set(paper, {terms, categories});
      }
      return true;
    });
    if (seed || sort === "relevance") {
      const needle = titleQuery || query || term || phrase;
      const rank = p => {
        if (!needle) return 0;
        const title = (p.title || "").toLowerCase();
        return title === needle ? 3 : title.startsWith(needle) ? 2 : title.includes(needle) ? 1 : 0;
      };
      items.sort((a, b) => {
        const diff = seed ? reasons.get(b).terms.length - reasons.get(a).terms.length ||
          reasons.get(b).categories.length - reasons.get(a).categories.length : rank(b) - rank(a);
        return diff || String(b.published_at || "").localeCompare(String(a.published_at || ""));
      });
    } else if (sort === "published_desc") {
      items = [...items].sort((a, b) => String(b.published_at || "").localeCompare(String(a.published_at || "")));
    } else if (sort === "published_asc") {
      items = [...items].sort((a, b) => String(a.published_at || "").localeCompare(String(b.published_at || "")));
    }
    if (params.get("export")==="bibtex") return items.map(staticBibtex).join("\n\n")+"\n";
    const total = items.length;
    const start = (page - 1) * pageSize;
    const pageItems = items.slice(start, start + pageSize).map((paper) => {
      const summary = {};
      for (const key of STATIC_SUMMARY_FIELDS) summary[key] = paper[key];
      if (seed) summary.shared = reasons.get(paper);
      return summary;
    });
    return { total, page, page_size: pageSize, items: pageItems };
  }

  /** 兼容没有 meta 的 v1 静态包：能力一律按保守值处理（不假设可写入或可检索摘要）。 */
  function staticFallbackMeta(bundle) {
    const health = (bundle && bundle.health) || {};
    const source = (bundle && bundle.source) || {};
    return {
      product: "PaperScope",
      version: "1.x-legacy",
      mode: "static_readonly",
      mode_label: "静态只读",
      legacy_bundle: true,
      capabilities: {
        writes: false,
        writes_reason: "static_readonly",
        user_state: false,
        user_state_configured: false,
        admin: false,
        role: null,
        auth: "none-static-readonly",
        login_session: false,
        identity: {
          transport: "none",
          note: "旧版静态只读快照（bundle 未含 meta）：能力按保守处理，不提供写入、用户态或管理接口。",
        },
        search_fields: ["title", "authors", "categories", "paper_id"],
        abstract_search: false,
        genai_keywords_filter: false,
        topic_cross: false,
        keyword_change: false,
      },
      dataset: {
        record_count: health.record_count ?? null,
        clean_file: null,
        sha256: source.clean_file_sha256 ?? null,
        min_published_at: null,
        max_published_at: null,
        latest_collected_at: null,
      },
      provenance: { e6: null },
    };
  }

  async function staticApi(path, options = {}) {
    const method = String(options.method || "GET").toUpperCase();
    if (method !== "GET") {
      throw staticError(403, "静态只读展示版不支持写入操作（订阅/已读/收藏/删除）；完整交互请在项目本机运行完整版。");
    }
    const url = new URL(path, location.href);
    const route = url.pathname;
    const params = url.searchParams;
    const bundle = await loadStaticBundle();

    if (route === "/api/meta") return bundle.meta || staticFallbackMeta(bundle);
    if (route === "/api/analysis/hypothesis") {
      const rel = "data/hypothesis.json";
      if (bundle.hypothesis !== rel) throw staticError(404, "当前快照未收录经核实的实验样本。");
      return onceStatic("hypothesis", async () => {
        const {data} = await fetchVerifiedJson(rel, rel, {
          requireIntegrity:true, allowNoSubtle:false, label:"实验室标题样本",
        });
        PS.hypothesis.validate(data, bundle.meta);
        return data;
      });
    }
    if (route === "/api/analysis/briefings") {
      const key = params.get("index")==="1" ? "briefing_index" : "briefings";
      const rel = "data/"+key+".json";
      if (bundle[key] !== rel) throw staticError(404, key==="briefings" ? "此静态包未收录科研周报，请重新构建。" : "旧快照缺少定制简报索引，请查看原周报或重新构建。");
      return onceStatic(key, async () => {
        const doc = (await fetchVerifiedJson(rel, rel, {requireIntegrity:true, label:"科研周报"})).data;
        const binding = bundle.data_manifest.binding;
        if (!binding || doc.sha256 !== binding.dataset_sha256 || doc.record_count !== binding.record_count ||
            doc.tokenizer !== binding.tokenizer_version || doc.rule?.run_dir !== binding.rule_run_dir ||
            doc.rule?.source !== binding.rule_source) throw staticIntegrityError("周报与当前数据或主题规则不一致。");
        return doc;
      });
    }
    const shard = route.match(/^\/api\/analysis\/neighbors\/(catalog|(?:near|titles)-\d+)\.json$/);
    if (shard) {
      if (bundle.neighbors !== "data/neighbors/catalog.json")
        throw staticError(404, "此快照未收录近邻目录。");
      const rel = "data/neighbors/" + shard[1] + ".json";
      const {data} = await fetchVerifiedJson(rel, rel, {requireIntegrity:true, label:"簇目录或近邻分片"});
      if (shard[1] === "catalog") {
        const b = data.binding, m = bundle.data_manifest.binding;
        if (!b || !m || b.dataset !== m.dataset_sha256 || b.order !== m.paper_order ||
            b.semantic !== manifestEntry(bundle,"data/semantic.json").entry?.sha256 ||
            b.order !== await sha256Hex(new TextEncoder().encode(JSON.stringify(data.ids))) ||
            Object.entries(data.files).some(([name,sha]) =>
              manifestEntry(bundle,"data/neighbors/"+name).entry?.sha256 !== sha))
          throw staticIntegrityError("近邻目录与当前快照、论文顺序或语义索引不一致。");
      }
      return data;
    }
    if (route === "/api/analysis/semantic") {
      const rel = "data/semantic.json";
      if (bundle.semantic !== rel) throw staticError(404, "此静态包未收录语义索引，请在构建索引后重新生成静态站。");
      return (await fetchVerifiedJson(rel, rel, {requireIntegrity:true, label:"语义索引"})).data;
    }
    if (route.startsWith("/api/pipeline/")) {
      if (!bundle.pipeline) throw staticError(404, "旧版构建包仅含历史摘要。");
      if (route === "/api/pipeline/status") return bundle.pipeline;
      const stage = params.get("stage");
      if (stage !== null && !["collect","clean","batch","incremental","experiment","unknown"].includes(stage))
        throw staticError(400, "未知运行阶段。");
      const archive = await onceStatic("pipelineRuns", async () => {
        const rel = "data/pipeline_runs.json";
        return (await fetchVerifiedJson(rel, rel, {requireIntegrity:true, label:"运行台账"})).data;
      });
      if (route === "/api/pipeline/runs") return {
        as_of: bundle.pipeline.as_of, runs: archive.runs.filter(row=>stage === null || row.stage === stage),
      };
      const id = route.match(/^\/api\/pipeline\/runs\/([A-Za-z0-9][A-Za-z0-9_-]{0,95})$/)?.[1];
      if (!id) throw staticError(400, "运行编号格式无效。");
      if (!Object.hasOwn(archive.details,id)) throw staticError(404, "未找到该次运行。");
      return archive.details[id];
    }
    if (route === "/api/governance") {
      if (!bundle.governance) throw staticError(404, "旧版构建包仅含治理摘要。");
      return bundle.governance;
    }
    if (route === "/api/overview/summary") {
      if (!bundle.overview_summary) {
        throw staticError(404, "该静态快照为旧版构建包，不含数据处理链路摘要（需重新构建静态站）。");
      }
      return bundle.overview_summary;
    }
    if (route === "/api/health") return bundle.health;
    if (route === "/api/stats/overview") return bundle.overview;
    if (route === "/api/experiments" && params.get("history") === "1") {
      const rel = "data/experiment_history.json";
      if (!bundle.experiment_history) return bundle.experiments;
      return (await fetchVerifiedJson(rel, rel, {
        requireIntegrity: true, allowNoSubtle: false, label: "实验档案",
      })).data;
    }
    if (route === "/api/experiments") return bundle.experiments;
    if (route === "/api/timeline") return { items: bundle.timeline || [] };
    if (route === "/api/categories") {
      const limit = Math.max(1, Number(params.get("limit") || 50) || 50);
      return { items: (bundle.categories || []).slice(0, limit) };
    }
    if (route === "/api/keywords") {
      const topK = Math.max(1, Number(params.get("top_k") || 20) || 20);
      return {
        title: (bundle.keywords.title || []).slice(0, topK),
        title_plus_abstract: (bundle.keywords.title_plus_abstract || []).slice(0, topK),
      };
    }
    if (route === "/api/analysis/e6") {
      if (!bundle.e6) throw staticError(404, "E6 实验结果不存在。");
      return bundle.e6;
    }
    if (route === "/api/analysis/topic-cross") {
      if (!bundle.topic_cross) {
        throw staticError(404, "该静态快照为旧版构建包，不含主题构成与交叉分析数据（需重新构建静态站）。");
      }
      return bundle.topic_cross;
    }
    if (route === "/api/analysis/keyword-change") {
      const meta = bundle.meta || staticFallbackMeta(bundle);
      if (!(meta && meta.capabilities && meta.capabilities.keyword_change === true) || !bundle.keyword_change) {
        throw staticError(404, "该静态快照为旧版构建包，不含关键词升降分析数据（缺 keyword_change 能力；需重新构建静态站）。");
      }
      let doc;
      try {
        doc = await loadStaticKeywordChange(); // 核验原始字节 + 内容绑定；异版/截断/旧包/缺校验能力均明确拒绝
      } catch (err) {
        throw staticError(400, (err && err.message) || "关键词聚合数据加载失败。");
      }
      try {
        const response = PS.keywordChange.buildStaticResponse(doc, Object.fromEntries(params.entries()));
        if (params.get("cooccurrence") === "true") {
          const index = await loadStaticKeywordIndex();
          response.cooccurrence = PS.keywordChange.staticPairHits(response, await loadStaticPapers(), index);
        }
        return response;
      } catch (err) {
        if (err?.code === "keyword_index_corrupt") STATIC_DATA.keywordIndex = null;
        throw staticError(400, (err && err.message) || "关键词分析参数无效。");
      }
    }
    if (route === "/api/papers") {
      let papers;
      try {
        papers = await loadStaticPapers(); // 有清单时核验原始字节；摘要/列表被替换或截断时拒绝
      } catch (err) {
        throw staticError(400, (err && err.message) || "论文列表加载失败。");
      }
      const meta = bundle.meta || staticFallbackMeta(bundle);
      if (params.get("genai_keywords") === "1") {
        // 旧静态包（无 capabilities / 无派生标记）没有等价筛选能力：明确报错，不拿普通关键词框替代。
        const supported = !!(meta && meta.capabilities && meta.capabilities.genai_keywords_filter === true)
          && papers.length > 0 && Object.prototype.hasOwnProperty.call(papers[0], "genai_keywords");
        if (!supported) {
          throw staticError(400, "该静态构建包不含 genai_keywords 派生标记，无法按 E6 短语等价筛选；请重新构建静态站或在完整版使用。");
        }
      }
      const wantsGroupFilter = !!(params.get("groups") || "").trim() || params.get("group_mode") != null;
      const rule = bundle.topic_cross && bundle.topic_cross.rule;
      if (wantsGroupFilter) {
        // 旧静态包（含 Phase 1.1 有 meta 但无 topic_cross 能力键）缺少组合筛选派生能力：
        // 明确报错、绝不悄悄放宽为更大的未筛选集合。
        const supported = !!(meta && meta.capabilities && meta.capabilities.topic_cross === true)
          && !!rule && Array.isArray(rule.categories)
          && papers.length > 0 && Object.prototype.hasOwnProperty.call(papers[0], "genai_keywords");
        if (!supported) {
          throw staticError(400, "该静态构建包不支持主题交叉组合筛选（缺少 topic_cross 能力或派生标记）；请重新构建静态站或在完整版使用。");
        }
      }
      const wantsExact = !!(params.get("term") || "").trim() || !!(params.get("phrase") || "").trim()
        || !!(params.get("kw_field") || "").trim();
      let keywordIndex = null;
      if (wantsExact) {
        // Phase 2B-2：旧静态包或缺命中索引时禁用精确入口并给出原因，不静默退回宽泛 q 检索。
        const supported = !!(meta && meta.capabilities && meta.capabilities.keyword_change === true)
          && !!bundle.keyword_change;
        if (!supported) {
          throw staticError(400, "该静态构建包不含关键词命中索引（缺 keyword_change 能力），无法执行精确词元/短语筛选；不会退回为普通关键词子串检索。请重新构建静态站或在完整版使用。");
        }
        try {
          keywordIndex = await loadStaticKeywordIndex();
        } catch (err) {
          // 保留具体的核验失败原因（异版/截断/旧包缺清单/缺校验能力），不笼统改写成「缺少文件」
          throw staticError(400, (err && err.message) || "该静态构建包缺少关键词命中索引文件（data/keyword_index.json），无法执行精确词元/短语筛选；不会退回为普通关键词子串检索。请重新构建静态站或在完整版使用。");
        }
      }
      try {
        const query=(params.get("q")||"").trim().toLowerCase();
        const hits = query && params.get("include_abstract")==="1" ? await abstractHits(papers,query,options) : null;
        const blankAbstracts=params.get("missing_field")==="abstract" ? await abstractHits(papers,null,options) : null;
        const result = staticSearchPapers(papers, params, { categories: rule && rule.categories, keywordIndex, bundle,
          positions: STATIC_DATA.paperPos, abstractHits:hits, blankAbstracts });
        if ((params.has("river_mask") || (params.has("groups") && STATIC_DATA.papersVerified)) && typeof result !== "string") {
          if (!STATIC_DATA.papersVerified) throw new Error("论文列表未通过完整性核验，无法核对分类。");
          result.dataset_sha256 = meta.dataset?.sha256;
        }
        return result;
      } catch (err) {
        if (keywordIndex && err && (err.code === "keyword_index_corrupt" || err.code === "keyword_index_mismatch")) {
          STATIC_DATA.keywordIndex = null; // 损坏/不匹配的索引不保留缓存，允许重试重新核验
        }
        throw staticError(400, (err && err.message) || "筛选参数无效。");
      }
    }
    if (route.startsWith("/api/papers/")) {
      const rest = route.slice("/api/papers/".length);
      if (rest.endsWith("/bibtex")) {
        const paperId = decodeURIComponent(rest.slice(0, -"/bibtex".length));
        const papers = await loadStaticPapers();
        const index = STATIC_DATA.paperPos.get(paperId);
        if (index === undefined) throw staticError(404, `未找到论文：${paperId}`);
        return staticBibtex(papers[index]);
      }
      const paperId = decodeURIComponent(rest);
      const papers = await loadStaticPapers();
      const index = STATIC_DATA.paperPos.get(paperId);
      if (index === undefined) throw staticError(404, `未找到论文：${paperId}`);
      const abstract = await loadStaticAbstract(index);
      return { ...papers[index], abstract };
    }
    // 静态只读快照不请求、也不模拟用户态或管理接口（能力声明中 user_state/admin 恒为 false）。
    if (route.startsWith("/api/user/") || route.startsWith("/api/admin/")) {
      throw staticError(403, "静态只读展示版不提供用户态或管理接口。");
    }
    throw staticError(403, "静态只读展示版不提供该接口。");
  }

  /* ---------- 元信息与能力 ---------- */
  async function loadMeta(force = false) {
    if (!force && PS.meta) return PS.meta;
    const epoch = PS.identity.epoch;
    let meta;
    if (STATIC_MODE) {
      const bundle = await loadStaticBundle();
      meta = bundle.meta || staticFallbackMeta(bundle);
    } else {
      meta = await api("/api/meta");
    }
    if (epoch !== PS.identity.epoch) return PS.meta;
    PS.meta = meta;
    return meta;
  }

  /** 身份切换后刷新 meta（动态）；角色被拒（403）时保留旧 meta 但能力按当前角色降级。 */
  async function refreshMeta() {
    const epoch = PS.identity.epoch;
    try {
      return await loadMeta(true);
    } catch (err) {
      if (epoch !== PS.identity.epoch) return PS.meta;
      if (!STATIC_MODE && PS.meta) {
        const caps = Object.assign({}, PS.meta.capabilities, {
          writes: false, writes_reason: "role_denied", user_state: false, admin: false,
          role: PS.identity.role,
        });
        PS.meta = Object.assign({}, PS.meta, { capabilities: caps });
        return PS.meta;
      }
      throw err;
    }
  }

  /* ---------- 用户态（动态版；静态版与无权限角色不发起请求） ---------- */
  function canWrite() {
    return !STATIC_MODE && !!(PS.meta && PS.meta.capabilities && PS.meta.capabilities.writes);
  }

  let stateRequest = 0;
  async function refreshUserState() {
    const epoch = PS.identity.epoch, seq = ++stateRequest;
    const caps = (PS.meta && PS.meta.capabilities) || {};
    if (STATIC_MODE && PS.localLibrary?.supported()) {
      await PS.localLibrary.refresh();
      return PS.state.userState;
    }
    if (STATIC_MODE || !caps.user_state) {
      PS.state.userState = { subscriptions: [], read: [], favorites: [] };
      return PS.state.userState;
    }
    try {
      const result = await api("/api/user/state");
      if (epoch === PS.identity.epoch && seq === stateRequest) PS.state.userState = result;
    } catch (err) {
      if (epoch !== PS.identity.epoch || seq !== stateRequest) return PS.state.userState;
      PS.state.userState = { subscriptions: [], read: [], favorites: [], error:true };
      if (err.status !== 503 && err.status !== 403) PS.toast(`用户态读取失败：${err.message}`, "err");
    }
    return PS.state.userState;
  }

  function hasUserKind(kind, paperId) {
    return (PS.state.userState[kind] || []).some((item) => item.paper_id === paperId);
  }

  function kindLabel(kind) {
    return { subscriptions: "订阅", read: "标记已读", favorites: "收藏" }[kind] || kind;
  }

  async function toggleUserKind(kind, paperId) {
    if (PS.localLibrary?.active()) return PS.localLibrary.toggle(kind,paperId);
    const epoch = PS.identity.epoch;
    if (!canWrite()) {
      PS.toast(
        STATIC_MODE
          ? "静态只读展示版不支持订阅/已读/收藏写入；请在项目本机运行完整版。"
          : "当前角色或配置不允许写入（演示 RBAC 或用户态存储未配置）。",
        "err",
      );
      return;
    }
    if (hasUserKind(kind, paperId)) {
      await api(`/api/user/${kind}/${encodeURIComponent(paperId)}`, { method: "DELETE" });
      if (epoch !== PS.identity.epoch) return;
      PS.toast(`已取消${kindLabel(kind)}：${paperId}`);
    } else {
      await api(`/api/user/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paper_id: paperId }),
      });
      if (epoch !== PS.identity.epoch) return;
      PS.toast(`已${kindLabel(kind)}：${paperId}（加密写入 SQLite）`, "ok");
    }
    await refreshUserState();
  }

  PS.api = api;
  PS.addWatch = (field, value) => PS.localLibrary?.active() ? PS.localLibrary.add(field,value) : api("/api/user/watchlist", {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({field,value}),
  });
  PS.loadStaticBundle = loadStaticBundle;
  PS.loadMeta = loadMeta;
  PS.refreshMeta = refreshMeta;
  PS.canWrite = canWrite;
  PS.refreshUserState = refreshUserState;
  PS.hasUserKind = hasUserKind;
  PS.kindLabel = kindLabel;
  PS.toggleUserKind = toggleUserKind;
  PS.staticFallbackMeta = staticFallbackMeta;
  PS.staticSearchPapers = staticSearchPapers; // 供 Node 行为回归验证静态筛选口径
  PS.loadStaticPapers = loadStaticPapers;
  PS.subscriptionHits = subscriptionHits;
  PS.clearWatchCache = () => STATIC_DATA.watchCache?.clear();
  PS.loadStaticKeywordChange = loadStaticKeywordChange;
  PS.loadStaticKeywordIndex = loadStaticKeywordIndex;
})();
