// Render-only module; requests and navigation remain in app.js.
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const options=(items,value)=>items.map(o=>`<option value="${esc(o.id)}" ${o.id===value?'selected':''}>${esc(o.label)}</option>`).join('');
function gallery(images,active){
  const groups=new Map();
  for(const img of images){const key=img.checkpoint?img.jobId||img.id:img.id;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(img);}
  return [...groups.values()].map((group,index)=>{
    group.sort((a,b)=>(a.variantIndex??0)-(b.variantIndex??0));
    const first=group[0],paired=!!first.checkpoint;
    return `<section class="art-pair ${paired?'':'art-single'}" aria-label="${esc(first.title)}"><div class="art-pair-heading"><h3>${esc(first.title)}</h3><span class="small-text muted">${paired?'1200 → 1600 · ':''}Seed ${first.parameters.seed}</span></div>${group.map(img=>`<figure class="art-card"><a href="/assets/${img.filename}" target="_blank" rel="noopener"><img src="/assets/${img.filename}" alt="${esc(img.title)}${img.checkpoint?' · '+esc(img.checkpoint.label):''}" loading="${index===0?'eager':'lazy'}"></a><figcaption><div class="row space-between"><span class="tag">${esc(img.checkpoint?.label||'历史画作 · LoRA')}</span><span class="small-text muted">${(img.elapsedMs/1000).toFixed(1)} 秒</span></div><p class="small-text muted">${img.size.join(' × ')} · ${img.parameters.steps} 步 · CFG ${img.parameters.cfg}</p><div class="row art-image-actions"><button class="small" data-action="art-reuse" data-id="${img.id}">复用参数</button><button class="small subtle" data-action="art-detail" data-id="${img.id}">查看参数</button><a class="text-link" href="/assets/${img.filename}" download="${esc(img.title)}${img.checkpoint?'_'+img.checkpoint.id:''}.png">下载原图 ↓</a></div></figcaption></figure>`).join('')}${paired&&group.length===1?`<div class="art-pending"><strong>丫丫 ${first.checkpoint.id==='1200'?'1600':'1200'}</strong><span>${active?.id===first.jobId?'等待本组另一张画作':'本组另一张尚未完成'}</span></div>`:''}</section>`;
  }).join('');
}
export function localArtPage(catalog,draft,state){
  if(!catalog)return '<div class="page"><p>正在加载本地画室…</p></div>';
  const d={...catalog.defaults,...draft},images=catalog.images||[],jobs=state.jobs.filter(j=>j.type==='localImage'),active=jobs.find(j=>['running','queued','cancelling'].includes(j.status)),failed=jobs[0]&&['failed','interrupted','cancelled'].includes(jobs[0].status)?jobs[0]:null;
  const t=d.translation,translating=t?.status==='pending',translationJob=state.jobs.find(j=>j.id===t?.jobId);
  return `<div class="page art-page"><div class="page-head"><div><div class="eyebrow">YOUR LOCAL ATELIER</div><h1>本地画室</h1><p>给丫丫一个场景，一次留下两个版本。</p></div><span class="tag">丫丫 1200 / 1600</span></div>
  ${!catalog.ready?'<div class="warning">需要 1200、1600 两个合并模型及完整运行环境，当前尚未就绪。</div>':''}
  <div class="art-layout"><section class="panel art-controls"><div class="panel-heading"><h3>这一次，画什么？</h3><span class="small-text muted">手动生成 · 每次 2 张</span></div>
  <form id="local-image-form">
    ${d.chapterId?`<div class="art-attachment"><span>附到 ${esc(d.chapterLabel||'所选章节')}</span><button type="button" class="subtle small" data-action="art-detach">仅存画室</button></div>`:''}
    <div class="art-sequence"><strong>1200 → 1600</strong><span>固定依次各画一张 · 同提示词、同种子</span></div>
    <div class="field"><label for="art-prompt">画面提示词</label><textarea id="art-prompt" name="prompt" rows="4" required maxlength="2000" placeholder="丫丫穿着衬衫，坐在窗边…">${esc(d.prompt)}</textarea><div class="art-translate-actions"><button type="button" class="small" data-action="art-translate" ${translating||!state.connections?.ds?'disabled':''}>${translating?translationJob?.status==='queued'?'翻译排队中…':'正在翻译…':'翻译成英文短语'}</button><span class="hint">DeepSeek · 点击时调用并计费</span></div>
    ${translating?`<div class="art-translation-note" role="status"><span data-progress="${esc(t.jobId)}">${esc(translationJob?.progress||'等待 DeepSeek 翻译')}</span><button type="button" class="small subtle" data-action="cancel-job" data-id="${esc(t.jobId)}">停止翻译</button></div>`:''}
    ${t?.status==='applied'?'<div class="art-translation-note"><span>英文短语已填入，可继续修改。</span><button type="button" class="small subtle" data-action="art-translation-undo">恢复原文</button></div>':''}
    ${t?.status==='ready'?`<div class="art-translation-note art-translation-ready"><span>你在翻译期间修改了输入，已保留当前文字。</span><p>${esc(t.result)}</p><button type="button" class="small" data-action="art-translation-apply">填入翻译结果</button></div>`:''}
    ${t?.status==='failed'?`<p class="hint art-translation-error">${esc(t.error)}。原文未替换。</p>`:''}
    <span class="hint">可先输入中文，再翻译成短语。角色触发词单独保留，长提示词会提示缩短。</span></div>
    <div class="art-fields">
    <div class="field"><label for="art-size">画幅与尺寸</label><select id="art-size" name="size">${options(catalog.resolutions.map(([w,h])=>({id:w+'x'+h,label:`${w} × ${h}`})),d.width+'x'+d.height)}</select></div>
    <div class="field"><label for="art-steps">采样步数</label><input id="art-steps" name="steps" type="number" min="5" max="60" step="1" value="${d.steps}" required></div>
    <div class="field"><label for="art-cfg">提示词引导 · CFG</label><input id="art-cfg" name="cfg" type="number" min="1" max="12" step="0.1" value="${d.cfg}" required></div></div>
    <div class="field"><label for="art-seed">种子 · Seed</label><input id="art-seed" name="seed" type="number" min="0" max="4294967295" step="1" value="${esc(d.seed)}" placeholder="留空，每组随机"><span class="hint">每组两张共用一个种子；留空只随机一次，实际值随图片保存。</span></div>
    <details class="art-advanced" ${d.advanced?'open':''}><summary>更多参数 <span>负面提示词 / 采样器 / 显存</span></summary><div class="field"><label for="art-negative">负面提示词</label><textarea id="art-negative" name="negative" rows="3" maxlength="2000">${esc(d.negative)}</textarea></div>
    <div class="art-fields"><div class="field"><label for="art-trigger">角色触发词</label><select id="art-trigger" name="trigger">${options(catalog.triggers.map(t=>({id:t,label:t||'不添加姓名'})),d.trigger)}</select></div><div class="field"><label for="art-sampler">采样器</label><select id="art-sampler" name="sampler">${options(catalog.samplers,d.sampler)}</select></div></div>
    <p class="hint art-quality">固定质量前缀 · 自动添加<br>score_9, score_8_up, score_7_up</p>
    <div class="field"><label for="art-offload">显存模式</label><select id="art-offload" name="offload">${options(catalog.offloads,d.offload)}</select><span class="hint">适配本机 8GB 显卡。完成或停止任务后释放模型。</span></div>
    <div class="field"><label for="art-title">画面名称（可选）</label><input id="art-title" name="title" maxlength="100" value="${esc(d.title||'')}" placeholder="例如：雨后的咖啡馆"></div></details>
    <div class="art-submit"><button type="submit" class="primary wide" ${!catalog.ready||active||translating?'disabled':''}>${active?'本地生图处理中…':translating?'等待翻译完成':'依次生成两张 →'}</button><button type="button" class="subtle small" data-action="art-defaults">恢复默认参数</button></div>
    <p class="foot-note">翻译不会自动出图。检查提示词后再生成，两张图均在电脑本地绘制。GPT 章节自动配图仍使用订阅链路。</p>
  </form></section>
  <section class="art-results" aria-label="本地画作">
    ${active?`<div class="job-banner"><span class="spinner"></span><span data-progress="${active.id}">${esc(active.progress)}</span><button class="small subtle" data-action="cancel-job" data-id="${active.id}" ${active.status==='cancelling'?'disabled':''}>停止</button></div>`:''}
    ${failed?`<div class="warning art-error">上次本地生图${failed.status==='cancelled'?'已停止':'未完成'}：${esc(failed.error||'可调整参数后重试。')}<button class="small subtle" data-action="job" data-id="${failed.id}">查看任务</button></div>`:''}
    <div class="section-line"><h3>画作与参数</h3><span class="small-text muted">最近 ${images.length} 张 · 保存在电脑</span></div>
    ${images.length?`<div class="art-gallery">${gallery(images,active)}</div>`:
    `<div class="art-empty"><div class="art-paper" aria-hidden="true"><span>丫丫</span><i>YAYA · LOCAL STUDY</i></div><h2>一个场景，两个版本</h2><p>1200 先画，1600 随后。<br>保留同一组提示词与种子，放在一起慢慢挑。</p><div class="art-default-note">默认参数<br><strong>1024² · 25 steps · CFG 5</strong></div></div>`}
  </section></div></div>`;
}
export function localArtDetail(img,catalog){
  const p=img.parameters,model=img.checkpoint?`${img.checkpoint.label} · 合并模型（固定强度 ${img.checkpoint.bakedLoraStrength}）`:`历史 LoRA · ${p.lora} · 强度 ${p.weight}`;
  return `<a href="/assets/${img.filename}" target="_blank" rel="noopener"><img class="art-detail-image" src="/assets/${img.filename}" alt="${esc(img.title)}"></a><p class="small-text muted">${esc(model)} · ${esc(catalog.samplers.find(s=>s.id===p.sampler)?.label||p.sampler)}<br>${img.size.join(' × ')} · ${p.steps} 步 · CFG ${p.cfg} · Seed ${p.seed}<br>${esc(img.stats?.gpu)} · 峰值显存 ${Number(img.stats?.peakAllocatedGiB||0).toFixed(2)} GiB · ${(img.elapsedMs/1000).toFixed(1)} 秒</p><hr class="divider"><h3>实际提示词</h3><pre>${esc(img.prompt)}</pre><h3>负面提示词</h3><pre>${esc(img.negative)}</pre><details><summary>完整参数与模型记录</summary><pre>${esc(JSON.stringify({parameters:p,checkpoint:img.checkpoint,extraLoraLoaded:img.extraLoraLoaded,loraSha256:img.loraSha256},null,2))}</pre>${img.checkpoint?.manifestSha256?'<p class="hint">manifestSha256 来自模型合并时的校验记录。</p>':''}</details><div class="row"><button data-action="art-reuse" data-id="${img.id}">复用提示词与参数，再生成两张</button>${img.bookId?`<button data-book="${img.bookId}">打开所属小说</button>`:''}</div>`;
}
