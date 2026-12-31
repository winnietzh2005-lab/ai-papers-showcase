/* 假设实验室 · 仅使用已应用的条件和当前快照，不读取身份、笔记或浏览器存储。 */
(function(){
  "use strict";
  const PS=window.PS, {esc,fmtNum:num}=PS;
  const {checkAbstract,marked,labels,scopeName,pct,guidance,smallBase}=PS.hypothesis;

  function checkLink(p,doc,extra){
    if(!p.v) return "";
    if(p.v!=="1") return "实验链接不完整、含未知条件或版本不支持，未复算。请重新复制条件链接。";
    if(p.snap!==doc.sha256 || p.month!==doc.month)
      return `快照或月份不同，未复算。链接为 ${p.month} · ${p.snap}，本站为 ${doc.month} · ${doc.sha256}。请在原快照打开。`;
    if(![p.first,p.second].every(t=>doc.terms.includes(t)) ||
       (p.mode==="field"&&!extra?.field) || (p.scope!=="all"&&!extra?.stratify))
      return "当前样本不支持链接指定的词对、分类或字段，未复算。请核对实验索引版本。";
    return "";
  }

  // 站点根目录及项目 Pages 子目录。其他部署只提供可移植的片段，避免带出路径、查询串和凭据。
  function publicLink(hash,loc){
    if(!["http:","https:"].includes(loc.protocol)) return hash;
    const path=loc.pathname.replace(/index\.html$/,"");
    return ["/","/ai-papers-showcase/"].includes(path)?loc.origin+path+hash:hash;
  }
  async function copy(state,feedback){
    const link=publicLink(state.hash,location);
    const hint=link.startsWith("#")?"请替换同版站点地址中 # 起的部分。":
      ["localhost","127.0.0.1","[::1]"].includes(location.hostname)?"本机链接仅在当前服务可用时有效。":"需要同版快照。";
    const notice=document.createElement("p");
    feedback.replaceChildren(notice);
    try{
      await navigator.clipboard.writeText(link);
      notice.textContent="已复制当前结果的条件链接。"+hint;
    }catch{
      if(!notice.isConnected) return;
      notice.textContent="剪贴板不可用，请手动复制。"+hint;
      const input=document.createElement("input");
      input.readOnly=true;
      input.value=link;
      input.setAttribute("aria-label","实验条件链接");
      feedback.append(input);
      input.select();
    }
  }

  // 从命中行号导出公开编号，时间和空间均与导出的编号总数成正比。
  function experiment({doc,coverage,params:p,hash,total,data,size,visible,stats}){
    const ids=indices=>indices.map(i=>doc.rows[i][0]);
    const month=coverage.months[doc.month];
    const sets=key=>({
      added:ids(data.changes[key].added),removed:ids(data.changes[key].removed),
      common:ids(data.overlap[key]),
    });
    const {decision,omission,alternatives,delta_pp}=stats;
    const {counter,...range}=omission;
    const summary=en=>{
      const {title,reason,method,omission,sensitivity}=PS.labStats.describe(stats,en);
      return {title,reason,method,omission,sensitivity};
    };
    return {
      schema:"paperscope-hypothesis-v1",algorithm:"single-month-pair-v1",replay:hash,
      dataset:{sha256:doc.sha256,month:doc.month,date_field:"published_at",timezone:"UTC",
        unit:"paper_id",month_count:doc.rows.length,scope:p.scope,sample_count:total},
      coverage:{source:coverage.source==="coverage_audit"?"coverage_audit":null,
        schema_version:Number.isInteger(coverage.schema_version)?coverage.schema_version:null,
        audit_time_utc:Number.isFinite(Date.parse(coverage.generated_at))?new Date(coverage.generated_at).toISOString():null,
        verified:coverage.verified===true,full_month_partial:month.partial,full_month_count:month.count,
        eligible_month_pairs:Array.isArray(coverage.eligible_pairs)?coverage.eligible_pairs.length:null,
        comparison:"within_month_only"},
      method:{mode:p.mode,denominator:p.first,second:p.second,category_match:"any",
        tokenizer:doc.tokenizer,index_version:doc.index?.version??null,
        case_sensitive:false,small_base_threshold:smallBase,page_size:size},
      rules:data.rules.map((r,k)=>({
        label:labels(p.mode)[k],fields:k&&p.mode==="field"?["title","abstract"]:["title"],
        matching:k&&p.mode==="token"?"js-word-boundary-i":doc.tokenizer,
        field_combination:"union_per_term",base:r.base.length,both:r.both.length,share:r.share,
        base_ids:ids(r.base),both_ids:ids(r.both),
      })),
      delta_percentage_points:delta_pp,decision,conclusion:{zh:summary(false),en:summary(true)},
      sensitivity:{method:"omit_one_affected_id",...range,counter_ids:ids(counter),alternatives},
      differences:{base:sets("base"),both:sets("both"),affected:ids(data.ids)},
      visible_ids:ids(visible),
    };
  }
  function save(state,feedback){
    const record=experiment(state), p=state.params;
    const blob=new Blob([JSON.stringify(record,null,2)+"\n"],{type:"application/json"});
    const link=document.createElement("a");
    link.href=URL.createObjectURL(blob);
    link.download=`PaperScope-${p.month}-${p.mode}-${p.scope}-${p.first}-${p.second}-${p.snap.slice(0,10)}.json`;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    feedback.textContent="已生成当前结果的实验记录，含两组完整编号。用 replay 字段在同版站点复算。";
  }

  // 原句只按需读取。离开该步时旧节点被移除，迟到的响应不能改写下一篇。
  async function quote(box,state,i){
    const {doc,pair,extra,params:p}=state, row=doc.rows[i];
    box.textContent="正在核对摘要…";
    try{
      const paper=await PS.api("/api/papers/"+encodeURIComponent(row[0]));
      if(!box.isConnected) return;
      checkAbstract(paper,row,pair,extra,i);
      const sentences=PS.semantic.splitAbstract(paper.abstract);
      const k=p.mode==="token"?Number(p.rule):0;
      const hits=sentences.filter(s=>marked(s.text,pair,k).includes("<mark>"));
      // 字段对照优先展示补齐标题缺词的句子，不把仅重复标题的词当作新增依据。
      const titleWords=new Set(PS.keywordChange.tokenizeText(row[1]));
      const missing=pair.filter(t=>!titleWords.has(t));
      const added=p.mode==="field" && hits.find(s=>PS.keywordChange.tokenizeText(s.text).some(t=>missing.includes(t)));
      const s=added||hits[0]||sentences[0];
      const reason=added?"命中标题中缺少的词":hits.length?"首个命中句":"首句，未匹配所选词";
      box.innerHTML=`<span>摘要第 ${s.n} 句 · ${reason}${p.mode==="token"?" · 仅供阅读，计数只用标题":""}</span>
        <blockquote>${marked(s.text,pair,k)}</blockquote>`;
    }catch{
      if(!box.isConnected) return;
      box.textContent="摘要暂不可用。请检查本机服务和快照，仍可用标题与编号讲解。";
      const retry=document.createElement("button");
      retry.className="btn";
      retry.textContent="重试摘要";
      retry.onclick=()=>quote(box,state,i);
      box.append(retry);
    }
  }

  function present(state,trigger){
    const {doc,data,pair,params:p,total,visible,status,sources,coverage,stats,english}=state;
    const summary=PS.labStats.describe(stats,english);
    const rules=labels(p.mode), field=p.mode==="field";
    const examples=visible.slice(0,3);
    const last=examples.length+1, y=window.scrollY;
    let step=0;
    const dialog=document.createElement("dialog");
    dialog.className="hl-stage";
    dialog.setAttribute("aria-label","假设实验室课堂演示");
    dialog.innerHTML=`<header><strong>PaperScope · 假设实验室</strong>
      <button class="btn" data-exit>返回实验 <span>Esc</span></button></header>
      <div class="hl-slide" aria-live="polite" tabindex="0"></div>
      <footer><button class="btn" data-back>← 上一步</button>
        <span role="status"></span><button class="btn primary" data-next>下一步 →</button></footer>`;
    document.body.append(dialog);
    const slide=dialog.querySelector(".hl-slide"), back=dialog.querySelector("[data-back]"),
      next=dialog.querySelector("[data-next]");
    const [a,b]=pair.map(esc);
    const context=`${doc.month} UTC · ${scopeName(p.scope)} · ${num(total)} 篇 · 按 paper_id 去重`;
    const limit=`${coverage.months[doc.month].partial?"全月采集覆盖不完整。":""}只描述本月样本，不推断领域趋势或因果。`;
    const counts=data.rules.map((r,k)=>`<div><strong>${rules[k]}</strong>
      <div><b>${num(r.both.length)}</b> / ${num(r.base.length)} <em>${pct(r.share)}</em></div>
      <small>交集 / 分母 · 条件占比</small></div>`).join("");
    const warning=guidance(data.rules);
    function draw(){
      back.disabled=step===0;
      next.textContent=step===last?"返回实验":"下一步 →";
      dialog.querySelector("footer span").textContent=`${step+1} / ${last+1}`;
      let html;
      if(step===0){
        html=`<h2>含 <b>${a}</b> 的论文中，<br>有多少也含 <b>${b}</b>？</h2>
          <p>${field?"固定保留连字符的规则，只改变检索字段。":"只查标题，保持样本不变，比较两种分词规则。"}</p>
          <div class="hl-figures">${counts}</div>
          ${warning?`<p class="hl-warning">${warning}</p>`:""}
          <p>${limit}</p><p class="hl-stage-result" lang="${english?"en":"zh-CN"}">${esc(summary.title)}</p>`;
      }else if(step===last){
        const {both,base}=data.changes;
        const diff=stats.delta_pp===null?"占比差无法计算":`占比差 ${PS.labStats.pp(stats.delta_pp)} 个百分点`;
        html=`<h2>${diff}</h2><p>${rules[1]} 相对 ${rules[0]}，共涉及 <b>${num(data.ids.length)}</b> 篇不同论文。</p>
          <div class="hl-figures">${[both,base].map((c,k)=>`<div><strong>${k?"分母":"交集"}</strong>
          <p>新增 <b>${num(c.added.length)}</b> 篇　移除 <b>${num(c.removed.length)}</b> 篇</p></div>`).join("")}</div>
          <div class="hl-stage-result" lang="${english?"en":"zh-CN"}">
            <strong>${esc(summary.title)}</strong>
            <p>${esc(summary.reason)} ${esc(summary.method)}</p>
            <p>${esc(summary.omission)} ${esc(summary.sensitivity)}</p>
            <p>${english?"Counterexamples":"抵消差值的反例"} · ${stats.omission.counter.length}</p>
          </div>`;
      }else{
        const i=examples[step-1], [id,title]=doc.rows[i];
        html=`<p><b>${esc(id)}</b>　${status(i)} · 当前页示例 ${step}/${examples.length}</p>
          <h2 class="hl-paper">${marked(title,pair,field?0:Number(p.rule))}</h2>
          <p>${data.rules.map((r,k)=>rules[k]+" · "+(r.both.includes(i)?"计入交集":r.base.includes(i)?"仅计入分母":"未计入分母")).join("　/　")}</p>
          ${field?sources(i):`<p>标题按「${rules[Number(p.rule)]}」标记命中词。</p>`}
          <div class="hl-quote" role="status"></div>`;
      }
      slide.innerHTML=`<section><div class="hl-context">${context}</div>${html}</section>`;
      slide.scrollTop=0;
      const box=slide.querySelector(".hl-quote");
      if(box) quote(box,state,examples[step-1]);
    }
    function close(restore){
      if(!dialog.isConnected) return;
      dialog.close();
      dialog.remove();
      if(restore && trigger.isConnected){
        trigger.focus({preventScroll:true});
        window.scrollTo(0,y);
      }
    }
    dialog.querySelector("[data-exit]").onclick=()=>close(true);
    dialog.oncancel=e=>{e.preventDefault();close(true);};
    back.onclick=()=>{if(step>0){step--;draw();}};
    next.onclick=()=>{if(step===last) close(true);else{step++;draw();}};
    dialog.onkeydown=e=>{
      if(e.defaultPrevented||e.isComposing||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||
         e.target.isContentEditable||e.target.closest("input,select,textarea,[role=dialog],dialog")!==dialog) return;
      if(e.key==="ArrowRight"||e.key==="ArrowLeft"){
        e.preventDefault();
        if(e.repeat) return;
        if(e.key==="ArrowLeft"&&step>0) step--;
        else if(e.key==="ArrowRight"&&step<last) step++;
        else return;
        draw();
      }
    };
    draw();
    dialog.showModal();
    slide.focus();
    return ()=>close(false);
  }
  PS.labDemo={checkLink,publicLink,experiment,copy,save,present};
})();
