/* 单月配对分析。真实定向快照没有抽样设计，不能通过表单或链接启用推断。 */
(function(){
  "use strict";
  const PS=window.PS, {smallBase,scopeName}=PS.hypothesis;
  const bootstrap={method:"paired-percentile-v1",unit:"paper_id",population:"base_union",
    confidence:0.95,repetitions:4000,seed:20261230,rng:"xorshift32",quantile:"linear",
    min_cell:5,min_changed:10};
  const difference=(a,b)=>a.share===null||b.share===null?null:(b.share-a.share)*100;
  const counts=rules=>rules.map(r=>({both:r.both.length,base:r.base.length}));
  const sign=x=>x===null?null:Math.sign(x);

  // 每个行号对应一个已核验的唯一编号，两个规则共用同一行。
  // 0 未计入、1 仅分母、2 交集。并集外论文不影响任一比值。
  function pairedRows(rules){
    const rows=new Map();
    rules.forEach((r,k)=>{
      const hits=new Set(r.both);
      for(const i of r.base){
        if(!rows.has(i)) rows.set(i,[0,0]);
        rows.get(i)[k]=hits.has(i)?2:1;
      }
    });
    return rows;
  }

  // 仅移除发生变化的论文，每次重新计算两个比值，分母失效单列。
  function leaveOneOut(data,rows,delta){
    const [a,b]=counts(data.rules);
    const result={tested:data.ids.length,undefined_count:0,min_pp:null,max_pp:null,
      reversals:0,zero_count:0,counter:[]};
    for(const i of data.ids){
      const [x,y]=rows.get(i);
      const n=a.base-(x>0), m=b.base-(y>0);
      if(!n||!m){ result.undefined_count++; continue; }
      const d=((b.both-(y===2))/m-(a.both-(x===2))/n)*100;
      result.min_pp=Math.min(result.min_pp??d,d);
      result.max_pp=Math.max(result.max_pp??d,d);
      if(d===0) result.zero_count++;
      if(d*delta<0) result.reversals++;
      // 去掉它后，沿原方向的差距更大，说明该篇抵消了部分差值。
      if(sign(delta)*(d-delta)>1e-12) result.counter.push(i);
    }
    return result;
  }

  // 对分母并集中的整行有放回抽样。不可计算的重复不能静默丢弃。
  function pairedInterval(rows){
    const values=[...rows.values()], n=values.length, draws=[];
    let seed=bootstrap.seed;
    for(let k=0;k<bootstrap.repetitions;k++){
      let a=0,b=0,u=0,v=0;
      for(let j=0;j<n;j++){
        seed^=seed<<13; seed^=seed>>>17; seed^=seed<<5;
        const [x,y]=values[Math.floor((seed>>>0)/4294967296*n)];
        a+=x>0; b+=y>0; u+=x===2; v+=y===2;
      }
      if(!a||!b) return null;
      draws.push((v/b-u/a)*100);
    }
    draws.sort((x,y)=>x-y);
    const quantile=p=>{
      const t=p*(draws.length-1), i=Math.floor(t);
      return draws[i]+(t-i)*(draws[i+1]-draws[i]);
    };
    const tail=(1-bootstrap.confidence)/2;
    const low=quantile(tail),high=quantile(1-tail);
    return low<high?[low,high]:null;
  }

  function decide(doc,coverage,data,rows,p){
    const month=coverage?.months?.[doc.month], plan=doc.sampling;
    const complete=month?.partial===false && month.state==="complete";
    const iid=plan?.model==="iid_papers" && plan.sha256===doc.sha256 && plan.month===doc.month;
    const matched=iid && p.direction!=="explore" &&
      ["first","second","mode","scope","direction"].every(k=>plan.prespecified?.[k]===p[k]);
    const result={version:1,direction:p.direction,sampling:iid?"iid_papers":"no_sampling_model",
      prespecified_match:matched,complete,unit:"paper_id",contrast:"second_minus_first_pp",
      interval_pp:null,method:null,verdict:"descriptive"};
    const stop=(reason,verdict="descriptive")=>({...result,reason,verdict});
    if(coverage?.verified!==true||coverage.dataset_sha256!==doc.sha256||month?.count!==doc.rows.length)
      return stop("coverage","incomparable");
    if(data.rules.some(r=>!r.base.length)) return stop("zero","insufficient");
    if(!complete) return stop("partial");
    if(!iid) return stop("model");
    if(!matched) return stop("exploratory");
    result.method={...bootstrap,union_count:rows.size,order:"first_base_then_second_only"};
    if(data.ids.length<bootstrap.min_changed ||
      data.rules.some(r=>Math.min(r.both.length,r.base.length-r.both.length)<bootstrap.min_cell))
      return stop("sparse","insufficient");
    const interval=pairedInterval(rows);
    if(!interval) return stop("degenerate","insufficient");
    result.interval_pp=interval;
    const [low,high]=interval;
    if(low<=0&&high>=0) return stop("includes_zero","insufficient");
    return stop("excludes_zero",(low>0)===(p.direction==="higher")?"supports":"opposite");
  }

  // 每次只换一个条件，参照由当前条件唯一确定，重放无需上一页历史。
  function analyze({doc,coverage,data,params,calculate}){
    const p={...params,direction:params.direction||"explore"};
    const delta=difference(...data.rules), rows=pairedRows(data.rules);
    const alternatives=[];
    function compare(mode,scope){
      const {rules}=calculate([p.first,p.second],mode,scope);
      const d=difference(...rules);
      alternatives.push({mode,scope,counts:counts(rules),delta_pp:d,
        small:rules.some(r=>r.base.length<smallBase),
        changed_sign:delta===null||d===null?null:sign(delta)!==sign(d)});
    }
    if(calculate?.extra?.field) compare(p.mode==="token"?"field":"token",p.scope);
    if(calculate?.extra?.stratify){
      for(const scope of p.scope==="all"?calculate.extra.scopes.keys():["all"]) compare(p.mode,scope);
    }
    return {decision:decide(doc,coverage,data,rows,p),delta_pp:delta,
      omission:leaveOneOut(data,rows,delta),alternatives};
  }

  const directions={explore:["探索性选词","Exploratory"],higher:["预设第二组更高","Second higher"],
    lower:["预设第二组更低","Second lower"]};
  const verdicts={descriptive:["仅描述","Descriptive only"],insufficient:["证据不足","Insufficient evidence"],
    incomparable:["不可比","Incomparable"],supports:["支持预设方向","Supports the stated direction"],
    opposite:["支持相反方向","Supports the opposite direction"]};
  const reasons={
    coverage:["覆盖未核实，已停止比较。","Coverage is unverified. Comparison stopped."],
    zero:["分母为零，无法计算占比差。","A denominator is zero. The difference is undefined."],
    partial:["采集覆盖不完整，差值只适用于本月已收录的论文。","Incomplete coverage limits this difference to the papers collected this month."],
    model:["缺少随机抽样依据，无法估计抽样误差。","There is no random sampling model to estimate sampling error."],
    exploratory:["条件未匹配事先登记的假设。","The settings do not match a prespecified hypothesis."],
    sparse:["命中、未命中或变化篇数太少，暂停推断。","Too few hits, misses or changed papers for inference."],
    degenerate:["重抽样出现零分母或退化区间。","A zero denominator or a degenerate interval prevented inference."],
    includes_zero:["区间包含零，不能据此判定两组等价。","The interval includes zero. This does not establish equivalence."],
    excludes_zero:["区间不含零，方向由区间所在的一侧确定。","The interval lies entirely on one side of zero."],
  };
  function pp(x){
    if(x===null) return "—";
    if(x!==0&&Math.abs(x)<0.005) return (x>0?"+":"")+x.toPrecision(2);
    return (x>0?"+":"")+x.toFixed(2);
  }
  function describe(stats,en=false){
    const t=(zh,eng)=>en?eng:zh, text=pair=>pair[Number(en)];
    const {decision:d,delta_pp:delta,omission:o,alternatives}=stats;
    const dir=text(directions[d.direction]);
    const relation=d.direction==="explore"||delta===null?"":delta===0?t("样本占比相同","Equal observed shares"):
      (delta>0)===(d.direction==="higher")?t("样本方向一致","Observed direction matches"):t("样本方向相反","Observed direction is opposite");
    const title=[text(verdicts[d.verdict]),dir,relation].filter(Boolean).join(" · ");
    let reason=text(reasons[d.reason]);
    if(d.reason==="partial" && d.sampling==="no_sampling_model")
      reason+=t("定向采集无法估计抽样误差，不给出置信区间。"," Targeted collection provides no basis for a confidence interval.");
    if(d.interval_pp) reason+=t(" 配对 Bootstrap 近似 95% 置信区间 "," Approximate 95% paired bootstrap CI ")+
      d.interval_pp.map(pp).join(" ~ ")+t(" 个百分点。"," pp.");
    const method=d.interval_pp?t("假定论文独立同分布。按两组分母并集中的编号成对有放回重抽 4,000 次，取 2.5% 与 97.5% 分位数。",
      "Assume i.i.d. papers. Resample paired IDs from the denominator union 4,000 times with replacement and take the 2.5th and 97.5th percentiles."):"";
    let omission=o.min_pp===null?t("没有可计算的逐篇剔除结果。","No valid single-paper omissions."):
      t(`每次去掉一篇涉及变化的论文，差值为 ${pp(o.min_pp)} 至 ${pp(o.max_pp)} 个百分点。`,
        `Omitting one changed paper at a time gives ${pp(o.min_pp)} to ${pp(o.max_pp)} pp.`);
    if(o.undefined_count) omission+=t(`另有 ${o.undefined_count} 次分母为零。`,` ${o.undefined_count} omissions gave zero denominators.`);
    const checks=alternatives.map(a=>{
      const name=a.mode==="field"?t("字段","Fields"):t("分词","Tokenization");
      const scope=en&&a.scope==="all"?"All":scopeName(a.scope);
      const status=a.changed_sign===null?t("无法比较","Undefined"):a.delta_pp===0?t("差值为零","Zero gap"):
        delta===0?t("出现差值","New gap"):a.changed_sign?t("方向相反","Reversed"):t("方向一致","Same direction");
      return {name:name+" · "+scope,counts:a.counts.map(r=>r.both+"/"+r.base).join(" → "),
        difference:pp(a.delta_pp),status:status+(a.small&&a.delta_pp!==null?t(" · 小样本"," · Small sample"):"")};
    });
    const valid=alternatives.filter(a=>a.changed_sign!==null);
    const zero=valid.filter(a=>a.delta_pp===0).length, reverse=valid.filter(a=>a.delta_pp*delta<0).length;
    const sensitivity=!valid.length?t("暂无可比较的其他条件。","No comparable alternatives."):
      delta===0?t(`另有 ${valid.length} 项可比对照，其中 ${valid.length-zero} 项出现差值。`,
        `A nonzero gap appears in ${valid.length-zero} of ${valid.length} comparable checks.`):
      t(`改变字段或分类后，${valid.length} 项可比对照中有 ${zero} 项差值归零，${reverse} 项方向相反。`,
        `Of ${valid.length} comparable field or category checks, ${zero} gave a zero gap and ${reverse} reversed direction.`);
    return {title,reason,method,omission,checks,sensitivity};
  }
  PS.labStats={analyze,describe,directions,pp};
})();
