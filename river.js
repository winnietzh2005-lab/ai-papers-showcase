/* PaperScope · 知识河流。曲线只做空间布局，计量截面固定在右侧。
 * 使用相同坐标绘制光丝、逐篇粒子和拾取区域。复杂度 O(N + F × S)，
 * N 为当月篇数、F 为光丝数量、S 为每条光丝的采样点数。无后台动画。
 */
(function () {
  "use strict";
  const PS = window.PS;
  const { esc, fmtNum } = PS;
  const CODES = PS.topicCross.DEFAULT_GROUPS.slice(0, 4).map(PS.topicCross.abbrOf);
  const PAGE_SIZE = 5;
  const MAX_PIXELS = 4000000;
  const MAX_POINTS = 200000;
  const pct = (n, total) => (100 * n / total).toFixed(2) + "%";
  const codeLabel = mask => CODES.filter((_, i) => mask & (1 << i)).join(" + ");
  const smooth = value => {
    const t = Math.max(0, Math.min(1, value));
    return t * t * (3 - 2 * t);
  };

  // 全站只保留一个可复用的 WebGL 上下文。GPU 负责点精灵、柔光与一次性聚焦波。
  // 每个顶点对应一篇，半径、错落和景深只为区分重叠点，无额外统计含义。
  let gpu;
  function particleLayer() {
    if (gpu !== undefined) return gpu;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    const gl = canvas.getContext("webgl2", { antialias:false, depth:false, powerPreference:"low-power" });
    if (!gl) return gpu = null;
    const program = gl.createProgram();
    function compile(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    compile(gl.VERTEX_SHADER, `#version 300 es
      layout(location=0) in vec4 point;
      layout(location=1) in vec4 tint;
      uniform float front;
      uniform float scale;
      out vec4 color;
      out float spark;
      void main() {
        float flash = exp(-pow(abs(point.x-front)*10., 2.));
        gl_Position = vec4(point.x*2.-1.,1.-point.y*2.,0.,1.);
        spark = point.w + flash * .45;
        gl_PointSize = scale * (point.z + flash * 1.4);
        color = vec4(tint.rgb, tint.a*(1.+flash*.75));
      }`);
    compile(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float;
      in vec4 color;
      in float spark;
      uniform float night;
      out vec4 pixel;
      void main() {
        float r = length(gl_PointCoord*2.-1.);
        float core = 1.-smoothstep(.09,.44,r);
        float glow = max(0.,1.-r);
        float alpha = min(1., color.a*(core+glow*glow*.45));
        vec3 light = mix(color.rgb,vec3(1.),min(.98,night*core*spark));
        pixel = vec4(light*alpha,alpha);
      }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return gpu = null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    for (let i=0; i<2; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, 16*i);
    }
    const loc = name => gl.getUniformLocation(program, name);
    const front = loc("front"), night = loc("night"), scale = loc("scale");
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    return gpu = {
      canvas,
      draw(points, width, height, dpr, dark, animate) {
        if (gl.isContextLost()) return false;
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        gl.viewport(0,0,width,height);
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.DYNAMIC_DRAW);
        gl.uniform1f(night, +dark);
        gl.uniform1f(scale, dpr);
        const frame = x => {
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.uniform1f(front, x);
          gl.drawArrays(gl.POINTS, 0, points.length/8);
        };
        frame(-1);
        if (animate) animate(frame);
        return true;
      },
    };
  }

  function geometry(w,h,mobile,bands,total,split) {
    const x = w - (mobile ? (split ? 103 : 64) : Math.max(52, w*.1));
    const top = h*.085, span = h-2*top;
    let n = 0;
    bands.forEach((b,i) => {
      b.a = n/total;
      n += b.n;
      b.b = n/total;
      b.mid = top+(b.a+b.b)*span/2;
      b.y = (i+.5)*h/bands.length;
    });
    // 外部曲线采用多个频率的平滑偏移。靠近截面时所有偏移收敛至零。
    function path(t,q,z,band) {
      const lock = smooth((t-.63)/.37), u = q-.5, theta = Math.PI*2*t;
      if (split) {
        const open = smooth((t+.09)/.94);
        const wave = Math.sin(theta+.6+u)*(.13-.07*t);
        const stem = .52+wave+u*.11+.038*z*Math.cos(theta+q*4);
        // 展开处按图例顺序留出间距；两端回到同一个总量和真实占比截面。
        const fan = smooth((t-.12)/.48)*(1-smooth((t-.68)/.32));
        const spread = band.y + (q-(band.a+band.b)/2)*h*.16;
        return (1-open)*h*stem+open*((1-.63*fan)*(top+q*span)+.63*fan*spread);
      }
      const bend = .507+.177*Math.sin(theta-.22+u*1.72)+.031*Math.sin(2*theta+1.8+u*4);
      const width = .423+.207*Math.cos(theta+1.12);
      const silk = z*(.035+.034*Math.cos(7*t+q*5))+.021*Math.sin(12*t+q*13+z*2);
      return (1-lock)*h*(bend+u*width+silk)+lock*(top+q*span);
    }
    function hit(px,py) {
      if (px>=x+9) return Math.floor(py/h*bands.length);
      if (px>=x-5) return bands.findIndex(b => py>=top+b.a*span && py<top+b.b*span);
      let best = -1, delta = 14;
      bands.forEach((b,i) => {
        if (!b.n) return;
        for (let k=0; k<24; k++) {
          const distance = Math.abs(py-path(px/x,b.a+(b.b-b.a)*(k+.5)/24,0,b));
          if (distance<delta) { best=i; delta=distance; }
        }
      });
      return best;
    }
    return {x,top,span,path,hit};
  }

  function drawField(ctx, bands, total, selected, options) {
    const {w,h,mobile,dark,split,dpr} = options;
    const {x,top,span,path,hit} = geometry(w,h,mobile,bands,total,split);
    const points = new Float32Array(8*total);
    let p=0;
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,w,h);
    const steps = Math.max(120, Math.ceil(x/3));
    function drawBand(b,i) {
      const {a,mid,y,color,n} = b;
      const weight = n/total;
      const fade = selected<0 || i===selected ? 1 : .13;
      let seed = 8321 + i*192;
      const rand = () => ((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle = color;
      ctx.globalCompositeOperation = dark ? "screen" : "multiply";
      function trace(q,z,lo,hi,count) {
        ctx.beginPath();
        for (let j=0; j<=count; j++) {
          const t = lo+(hi-lo)*j/count;
          ctx.lineTo(t*(x-3),path(t,q,z,b));
        }
        ctx.stroke();
      }
      // 光丝是方向纹理，真正的点数只由下面的 n 决定。
      for (let j=0; j<18; j++) {
        ctx.globalAlpha = fade*(dark ? .013 : .009);
        ctx.lineWidth = h*weight*.32;
        trace(a+weight*rand(),rand()-.5,0,.988,steps);
      }
      const strands = Math.ceil((mobile ? 430 : 690)*weight);
      for (let j=0; j<strands; j++) {
        const q = a+rand()*weight, z = (rand()-.5)*1.9;
        ctx.lineWidth = .24+rand()**3*.72;
        ctx.globalAlpha = fade*(.064+rand()**3*.46)*(dark ? 1 : .89);
        trace(q,z,0,1,steps);
        const t = rand()*.95;
        ctx.lineWidth = .42+rand()*.54;
        ctx.globalAlpha = fade*(.26+rand()*.5);
        trace(q,z,t,Math.min(1,t+.018+rand()*.17),40);
      }
      const rgb = [1,3,5].map(k=>parseInt(color.slice(k,k+2),16)/255);
      for (let j=0; j<n; j++) {
        const t=rand(), q=a+rand()*weight, z=(rand()-.5)*2;
        const px=1+t*(x-6);
        const py=path(t,q,z,b)+(rand()-.5)*h*.39*(1-t)*rand()**2;
        const spark = rand()**6;
        points[p++] = px/w;
        points[p++] = (py<0 ? -py : py>h ? 2*h-py : py)/h;
        points[p++] = (2.25+spark*5.8)*(mobile ? .72 : 1);
        points[p++] = spark;
        for (const v of rgb) points[p++] = v;
        points[p++] = fade*(.38+rand()*.6);
      }
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = selected<0 || selected===i ? 1 : .33;
      ctx.fillRect(x,top+a*span,7,weight*span);
      ctx.beginPath();
      const end = mobile ? w-(split ? 80 : 36) : w-3;
      ctx.moveTo(x+10,mid);
      ctx.bezierCurveTo(x+20,mid,end-12,y,end,y);
      ctx.lineWidth = selected===i ? 2 : 1;
      ctx.stroke();
      if (mobile) {
        ctx.globalAlpha=1;
        ctx.fillStyle=options.text;
        ctx.textAlign="right";
        ctx.textBaseline="middle";
        ctx.font='12px "Segoe UI","Microsoft YaHei",sans-serif';
        ctx.fillText(b.short,w-3,y);
      }
      ctx.restore();
    }
    bands.forEach((b,i) => { if (b.n && i!==selected) drawBand(b,i); });
    if (bands[selected]?.n) drawBand(bands[selected],selected);
    return {points,hit};
  }

  // 无 WebGL2 时沿用相同点位，不用降低计数或重采样。
  function drawDots(ctx,points,w,h,dark) {
    ctx.save();
    for (let j=0; j<points.length; j+=8) {
      ctx.fillStyle = dark && points[j+3]>.65 ? "#edf3fd" :
        "rgb("+[4,5,6].map(k=>Math.round(points[j+k]*255)).join(",")+")";
      ctx.globalAlpha=points[j+7];
      ctx.beginPath();
      ctx.arc(points[j]*w,points[j+1]*h,points[j+2]*.17,0,2*Math.PI);
      ctx.fill();
    }
    ctx.restore();
  }

  PS.mountRiver = function (host, row, labels, sha, art) {
    const find = s => host.querySelector(s);
    const field = find(".river-field"), stage = find(".river-canvas"), canvas = find("canvas");
    const keys = find(".river-key"), actions = find(".river-actions"), list = find(".river-results");
    const bar = find(".river-bar");
    const context = document.createElement("div");
    context.className="river-context";
    context.setAttribute("aria-live","polite");
    field.before(context);
    const groups = row.counts.map((n,i) => ({
      n, label:labels[i], short:[...CODES,"多类","其他"][i], mask:[1,2,4,8,null,0][i],
    }));
    const branches = (row.exact || []).map((n,mask) => ({
      n, mask, short:codeLabel(mask).replaceAll(" ",""), label:codeLabel(mask),
    })).filter(b => b.mask & (b.mask-1)).sort((a,b)=>b.n-a.n || a.mask-b.mask);
    const valid = branches.length===11 && branches.reduce((s,b)=>s+b.n,0)===row.counts[4];
    let split=false, selected=-1, bands=groups, total=row.all;
    let raf, hit, request, observer, stopped=false, layer, ctx;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const cleanup = new AbortController();
    const signal = cleanup.signal;

    function refreshColors() {
      const style = getComputedStyle(host);
      const colors = groups.map((_,i)=>style.getPropertyValue("--river-"+(i+1)).trim());
      groups.forEach((b,i)=>b.color=colors[i]);
      // 多分类使用玫红至紫色的同系色阶；组内顺序按篇数降序，平局按位序。
      branches.forEach((b,i)=>{
        const end = colors[2], start = colors[4];
        b.color = "#"+[1,3,5].map(k=>{
          const a=parseInt(start.slice(k,k+2),16), z=parseInt(end.slice(k,k+2),16);
          return Math.round(a+(z-a)*i/10).toString(16).padStart(2,"0");
        }).join("");
      });
      [...keys.children].forEach((li,i)=>li.style.setProperty("--stream",bands[i].color));
    }

    function paint(pulse=false) {
      cancelAnimationFrame(raf);
      if (stopped || !ctx || !stage.isConnected) return;
      const w=stage.clientWidth, h=stage.clientHeight;
      if (!w || !h) return;
      const dpr = Math.min(3, Math.max(2, window.devicePixelRatio || 1), Math.sqrt(MAX_PIXELS/(w*h)));
      const width=Math.round(w*dpr), height=Math.round(h*dpr);
      if (canvas.width!==width || canvas.height!==height) {
        canvas.width=width;
        canvas.height=height;
      }
      const dark = document.documentElement.dataset.theme==="dark";
      const data=drawField(ctx,bands,total,selected,{
        w,h,dpr,dark,split,mobile:field.clientWidth<=620,text:getComputedStyle(host).color,
      });
      hit=data.hit;
      stage.dataset.points=String(data.points.length/8);
      const animate = pulse && !reduced.matches ? frame => {
        const start=performance.now();
        function advance(now) {
          const step=Math.min(1,(now-start)/780);
          frame(step*1.4-.2);
          if (step<1) raf=requestAnimationFrame(advance);
        }
        raf=requestAnimationFrame(advance);
      } : null;
      if (layer?.draw(data.points,width,height,dpr,dark,animate)) {
        stage.dataset.renderer="webgl2";
      } else {
        stage.dataset.renderer="canvas2d";
        layer?.canvas.remove();
        drawDots(ctx,data.points,w,h,dark);
      }
    }

    async function showPapers(page) {
      request?.abort();
      const current = request = new AbortController();
      const b=bands[selected], {from,to}=PS.linkage.monthBounds(row.month);
      const params = new URLSearchParams({river_mask:b.mask, date_from:from, date_to:to,
        sort:"published_desc", page, page_size:PAGE_SIZE});
      list.innerHTML='<p class="card-sub">正在核对论文与分类…</p>';
      try {
        const result=await PS.api("/api/papers?"+params, {signal:current.signal});
        if (current.signal.aborted) return;
        const {items}=result;
        if (!sha || result.dataset_sha256!==sha || result.total!==b.n || result.page!==page ||
            !Array.isArray(items) || items.length!==Math.min(PAGE_SIZE,b.n-(page-1)*PAGE_SIZE) ||
            new Set(items.map(p=>p.paper_id)).size!==items.length ||
            items.some(p=>!p.paper_id || p.published_at?.slice(0,7)!==row.month || PS.riverMask(p)!==b.mask)) {
          throw new Error("快照、篇数或分类不一致，请刷新后再核对。");
        }
        const last=Math.ceil(b.n/PAGE_SIZE);
        list.innerHTML=`<div class="river-pages"><strong>${esc(b.label)} · ${fmtNum(b.n)} 篇</strong>
          <div><button type="button" class="btn small" data-page="${page-1}" ${page===1?"disabled":""}>上一页</button>
          <span>${page} / ${last}</span><button type="button" class="btn small" data-page="${page+1}" ${page===last?"disabled":""}>下一页</button></div></div>
          ${items.map(p=>`<button type="button" class="river-paper" data-river-id="${esc(p.paper_id)}">
            <span>${esc(p.title || p.paper_id)}</span><small>${esc(p.paper_id)} · ${esc(p.published_at.slice(0,10))}</small></button>`).join("")}`;
        if (page>1) list.querySelector(".river-paper")?.focus({preventScroll:true});
      } catch (err) {
        if (current.signal.aborted) return;
        list.innerHTML=`<p class="note warn">未能核对论文。 ${esc(err.message)}
          <button type="button" class="btn small" data-page="${page}">重试</button></p>`;
      }
    }

    function updateKeys() {
      keys.innerHTML=bands.map((b,i)=>`<li><button type="button" data-stream="${i}" aria-pressed="false"
        ${!b.n || !valid ? "disabled":""} title="${b.mask===null?"展开多分类的精确组合":"查看该组论文"}">
        <i></i><span class="river-label">${esc(b.label)}</span><strong>${pct(b.n,total)}</strong>
        <b>${fmtNum(b.n)} 篇</b></button></li>`).join("");
      refreshColors();
      const count=bands.filter(b=>b.n>0).length;
      canvas.setAttribute("aria-label",row.month+" · "+(split?"多分类组内":"月度")+"构成，"+count+" 股。可通过图例选择分类。");
    }

    function updateActions() {
      const read = ctx ? '<span class="river-scale">每点 1 篇 · 右侧截面表示'+(split?"组内":"当月")+'占比 · 点选分类查论文</span>' :
        split ? '<span class="river-scale">组内占比 · 点选组合查论文</span>' : "";
      const back = '<button type="button" data-back class="btn small">返回全部分类</button>';
      context.innerHTML = split ? `<strong>多分类 · ${fmtNum(total)} 篇</strong>${back}` : "";
      const drill = valid && row.counts[4] ? `<button class="river-open" type="button" data-branch>
        <span>展开多分类</span><small>最多为 ${esc(branches[0].label)} · ${fmtNum(branches[0].n)} 篇</small></button>` : "";
      actions.innerHTML = read+(split ? "" : selected>=0 ? back : drill);
    }

    function choose(i, keyboard=false) {
      if (!valid || (i>=0 && !bands[i]?.n)) return;
      request?.abort();
      list.replaceChildren();
      const change = i<0 && split || i>=0 && !split && bands[i].mask===null;
      if (change) {
        split=!split;
        field.classList.toggle("river-split",split);
        bands=split ? branches : groups;
        total=split ? row.counts[4] : row.all;
        selected=-1;
        updateKeys();
      } else selected=i===selected ? -1 : i;
      [...keys.querySelectorAll("button")].forEach((b,j)=>b.setAttribute("aria-pressed",String(j===selected)));
      updateActions();
      paint(true);
      if (change && !reduced.matches) {
        keys.animate?.([{opacity:.3,transform:"translateX(-8px)"},{opacity:1,transform:"translateX(0)"}],
          {duration:340,easing:"ease-out"});
      }
      if (keyboard && (change || i<0)) keys.querySelector(change && !split ? "[data-stream='4']" : "button:not(:disabled)")?.focus();
      if (selected>=0) {
        showPapers(1);
        if (keyboard) (split ? context : actions).querySelector("[data-back]")?.focus();
      }
    }

    keys.onclick=e=>{
      const button=e.target.closest("button");
      if (button) choose(Number(button.dataset.stream),!e.detail);
    };
    actions.onclick=e=>{
      if (e.target.closest("[data-back]")) choose(-1,!e.detail);
      if (e.target.closest("[data-branch]")) choose(4,!e.detail);
    };
    context.onclick=e=>{ if (e.target.closest("[data-back]")) choose(-1,!e.detail); };
    list.onclick=e=>{
      const btn=e.target.closest("button");
      if (btn?.dataset.page) showPapers(Number(btn.dataset.page));
      if (btn?.dataset.riverId) PS.ui.openDetail(btn.dataset.riverId,btn);
    };
    host.addEventListener("keydown",e=>{
      if (e.key==="Escape" && (split || selected>=0)) choose(selected>=0 ? selected : -1,true);
    },{signal});
    stage.onclick=e=>{
      const i=hit?.(e.offsetX,e.offsetY);
      if (i>=0) choose(i);
    };
    stage.onpointermove=e=>{
      const b=bands[hit?.(e.offsetX,e.offsetY)];
      stage.style.cursor=b?.n ? "pointer" : "default";
      stage.title=b?.n ? b.label+" · "+fmtNum(b.n)+" 篇 · "+pct(b.n,total) : "";
    };

    async function fallback() {
      // 默认色条始终可见，绑定核对通过后才加载静帧，断图由外层捕获。
      try {
        const figure=await art(row);
        if (!figure || stopped || !bar.isConnected) return;
        bar.classList.add("river-bar-fallback");
        bar.hidden=true;
        bar.insertAdjacentHTML("beforebegin",figure);
      } catch { bar.hidden=false; }
    }

    updateKeys();
    if (valid && total<=MAX_POINTS && window.ResizeObserver) ctx=canvas.getContext("2d");
    if (ctx) {
      stage.hidden=false;
      bar.hidden=true;
      try { layer=particleLayer(); } catch { layer=null; }
      if (layer) {
        stage.append(layer.canvas);
        layer.canvas.addEventListener("webglcontextlost",()=>paint(),{signal});
      }
      let size="";
      observer=new ResizeObserver(()=>{
        const next=stage.clientWidth+"x"+stage.clientHeight;
        if (size!==next) paint(!size);
        size=next;
      });
      observer.observe(stage);
    } else {
      field.classList.add("river-static");
      fallback();
    }
    updateActions();
    window.addEventListener("paperscope:theme",()=>{ refreshColors(); paint(); },{signal});
    return ()=>{
      stopped=true;
      cleanup.abort();
      request?.abort();
      observer?.disconnect();
      cancelAnimationFrame(raf);
      layer?.canvas.remove();
    };
  };
})();
