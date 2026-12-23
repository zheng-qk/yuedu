import {localArtPage,localArtDetail} from './local-art.js';
import {receiveTranslation,applyTranslation,undoTranslation} from './art-translation.js';
import {quotaPanel,quotaSummary} from './cpa-quota.js';
import {createApi,clearAcceptedWritingDraft} from './api-client.js';
import {jobMessage,retryButton,imageFailures,writerFailures,hasWritingDraft,draftButton,createImageNoticeDismissals} from './job-feedback.js';
import {AudioNarrator,audioPlayer,audioTime} from './audio-narrator.js';
import {readerChapters,readerPosition,chapterBody,appendStreamText,captureReadingPosition,restoreReadingPosition} from './chapter-reader.js';
import {visibleChapterText,nextOptions,nextOptionsPanel,optionText} from './chapter-options.js';
import {planningMarkdown,updatePlanningMarkdown} from './planning-markdown.js';
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const imageNotices=createImageNoticeDismissals(localStorage);
const liveDrafts=new Map();
function liveText(job,placeholder,className=''){
  const text=liveDrafts.get(job.id)||job.preview||placeholder;
  const planning=job.type==='plan';
  const content=planning?planningMarkdown(text):esc(job.type==='write'?visibleChapterText(text):text);
  return `<div id="live-text" data-live-job="${esc(job.id)}" class="${className}${planning?' planning-markdown':''}">${content}</div>`;
}
function rememberLiveText(id,text){
  liveDrafts.delete(id);liveDrafts.set(id,text);
  if(liveDrafts.size>4)liveDrafts.delete(liveDrafts.keys().next().value);
}
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number(n||0).toLocaleString('en-US');
const date=t=>t?new Date(t).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
function duration(from,to){const seconds=Math.max(0,(new Date(to).getTime()-new Date(from).getTime())/1000);return Number.isFinite(seconds)?seconds<60?seconds.toFixed(1)+' 秒':Math.floor(seconds/60)+' 分 '+Math.floor(seconds%60)+' 秒':'—';}
function jobTiming(j){return j.started?`排队 ${duration(j.queuedAt||j.created,j.started)} · ${j.ended?'执行':'已执行'} ${duration(j.started,j.ended||Date.now())}`:`${j.ended?'排队':'已等待'} ${duration(j.queuedAt||j.created,j.ended||Date.now())}`;}
const usd=v=>v==null?'待确认':`$${Number(v).toFixed(5)}`;
const googleNames={gemini:'Gemini 4 Argon','gemini-helium':'Gemini Helium','gemini-hydrogen':'Gemini 4 Hydrogen','gemini-neon':'Gemini 4 Neon'};
const googleModels=Object.keys(googleNames);
const googleWriter=model=>Object.hasOwn(googleNames,model);
const names={...googleNames,'gemini-carbon':'Gemini 4 Carbon',ds:'DeepSeek V4.1 Flash',claude:'Opus 5.5 · OpenRouter（已停用）',cpa:'Opus 4.6 · 本机 CPA',codex:'GPT · 订阅',subscription:'订阅生图',local:'本地生图',import:'用户导入'};
const types={plan:'故事构思',write:'章节写作',rewrite:'章节重写',images:'章节配图',localImage:'本地生图',translatePrompt:'提示词翻译',memory:'角色卡与摘要',chat:'个性化对话'};
const statuses={queued:'等待中',running:'进行中',cancelling:'停止中',cancelled:'已取消',done:'已完成',failed:'失败',interrupted:'已中断',unknown:'用量待确认'};
let state,bookData=null,page=localStorage.getItem('page')||'library',selectedBook=localStorage.getItem('book')||null,selectedChapter=null,showArchived=false,online=true,signature='',polling=false,pendingRender=false;
const requestId=()=>crypto.randomUUID?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('');
const drafts=JSON.parse(localStorage.getItem('drafts')||'{}');let writerModel='ds';
let renderedMemory=null,memoryDirty=false,artData=null;
let quotaRequest=null,quotaNextRead=0,quotaMarkup='';
function quotaSlot(){return `<div data-cpa-quota-panel>${quotaPanel(state.cpaQuota,!!quotaRequest)}</div>`;}
function quotaAmount(){return state.mobile?'<span>电脑共享额度</span>':`<span data-cpa-quota-summary>${esc(quotaSummary(state.cpaQuota))}</span>`;}
function paintQuota(){
  const markup=quotaPanel(state.cpaQuota,!!quotaRequest);
  if(markup!==quotaMarkup){quotaMarkup=markup;$$('[data-cpa-quota-panel]').forEach(el=>el.innerHTML=markup);}
  $$('[data-cpa-quota-summary]').forEach(el=>el.textContent=quotaSummary(state.cpaQuota));
}
async function loadCpaQuota(force=false){
  if(quotaRequest)return quotaRequest;
  if(!state.cpaQuota?.configured||(!force&&(!document.querySelector('[data-cpa-quota-panel],[data-cpa-quota-summary]')||Date.now()<quotaNextRead)))return;
  quotaNextRead=Date.now()+60000;
  quotaRequest=(async()=>{
    try{state.cpaQuota=await api('/api/cpa/quota',force?{}:undefined);}
    catch{state.cpaQuota={...state.cpaQuota,error:'额度读取失败，请稍后刷新',accounts:(state.cpaQuota.accounts||[]).map(a=>({...a,stale:true}))};}
    finally{quotaRequest=null;paintQuota();}
  })();
  paintQuota();return quotaRequest;
}
let artDraft=JSON.parse(localStorage.getItem('art-draft')||'{}');
function saveArtDraft(){for(const key of ['lora','weight','checkpoint','checkpoints'])delete artDraft[key];artDraft.qualityTags=true;localStorage.setItem('art-draft',JSON.stringify(artDraft));}
saveArtDraft();
function captureArtDraft(){const form=$('#local-image-form');if(!form)return;const p=Object.fromEntries(new FormData(form));const [width,height]=p.size.split('x').map(Number);artDraft={...artDraft,...p,width,height,qualityTags:true,advanced:!!form.querySelector('.art-advanced')?.open};delete artDraft.size;saveArtDraft();}
async function settleArtTranslation(){
  const t=artDraft.translation;if(t?.status!=='pending')return false;
  const summary=state.jobs.find(j=>j.id===t.jobId);if(summary&&['queued','running','cancelling'].includes(summary.status))return false;
  const job=await api('/api/jobs/'+t.jobId),next=receiveTranslation(artDraft,job);if(next===artDraft)return false;
  artDraft=next;saveArtDraft();
  const field=$('#art-prompt');if(field&&next.translation.status==='applied'&&field.value===t.source)field.value=next.prompt;
  return true;
}
function clearAcceptedWrite(job,submitted={}){
  if(!clearAcceptedWritingDraft(drafts,job,submitted))return;
  const bookId=job?.bookId||submitted.bookId,instruction=job?.params?.instruction??submitted.instruction??job?.input,field=$('#instruction');
  if(selectedBook===bookId&&field?.value===instruction)field.value='';
  try{localStorage.setItem('drafts',JSON.stringify(drafts));}catch{}
}
function migrateSubmittedWritingDraft(){
  if(!bookData)return;const bookId=bookData.book.id,key='write-cleanup:'+bookId;if(drafts[key])return;
  const latest=bookData.writerJobs?.[0];if(latest&&!Object.hasOwn(latest,'input'))return;
  if(latest&&['done','queued','running'].includes(latest.status))clearAcceptedWrite(latest);
  drafts[key]=true;try{localStorage.setItem('drafts',JSON.stringify(drafts));}catch{}
}
const requestApi=createApi(localStorage,globalThis.fetch,{onAccepted:clearAcceptedWrite});
let networkMessage='';
function paintConnection(){const pending=requestApi.pending(),notice=$('#connection-notice');notice.hidden=online&&!pending.length;if(notice.hidden)return;notice.innerHTML=`<span>${esc(pending.length?'上次提交结果尚未确认，可重新连接或重试确认。':networkMessage||'连接中断，正在自动重连。')}</span><button class="small" data-action="reconnect">重新连接</button>${pending.length?'<button class="small primary" data-action="retry-submit">重试确认提交</button>':''}`;}
async function api(url,data){try{return await requestApi(url,data);}catch(error){if(error.code==='network'){online=false;networkMessage=error.message;paintConnection();}throw error;}}
function showActionError(error){toast(error.message);if($('#dialog').open){let box=$('#dialog-error');if(!box){box=document.createElement('div');box.id='dialog-error';box.className='warning';box.setAttribute('role','alert');$('#dialog .dialog-head').after(box);}box.textContent=error.message;}}
let toastTimer;function toast(text){$('#toast').textContent=text;$('#toast').classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').classList.remove('visible'),5000);}
const narrationMount=document.createElement('section');narrationMount.id='narration-player';narrationMount.className='narration-player';narrationMount.hidden=true;narrationMount.setAttribute('aria-label','正文朗读播放器');narrationMount.innerHTML=audioPlayer();document.body.append(narrationMount);
const narrationAudio=document.createElement('audio');narrationAudio.id='chapter-audio';narrationAudio.hidden=true;narrationMount.append(narrationAudio);
const narrator=new AudioNarrator({audio:narrationAudio,api,storage:localStorage,onChange:paintNarration});
function readableChapter(){
  if(page!=='book'||!bookData||bookData.book.stage==='planning'||(!selectedChapter&&activeJobs().some(j=>j.bookId===bookData.book.id&&j.type==='write')))return null;
  return bookData.chapters.find(c=>c.id===selectedChapter)||bookData.chapters.at(-1)||null;
}
function paintNarration(){
  const s=narrator.snapshot,busy=['starting','playing','buffering'].includes(s.status),preparing=s.status==='preparing',active=s.status!=='idle';
  narrationMount.hidden=!active;document.body.classList.toggle('has-narration',active);
  const toggle=narrationMount.querySelector('[data-action="narration-toggle"]');
  toggle.disabled=preparing;toggle.textContent=preparing?'准备音频…':busy?'Ⅱ 暂停':s.status==='done'?'↺ 再听一遍':s.status==='error'?'重试朗读':s.status==='ready'?'▶ 播放':'▶ 继续朗读';
  narrationMount.querySelector('[data-narration-title]').textContent=s.title;
  narrationMount.querySelector('[data-narration-status]').textContent={idle:'',preparing:'电脑正在合成整章，播放开始后即可锁屏。',ready:'音频已准备好',starting:'正在加载音频…',playing:'正在播放 · 可锁屏',buffering:'正在缓冲音频…',paused:'已暂停',done:'本章朗读完毕',error:'朗读暂时不可用'}[s.status];
  narrationMount.querySelector('[data-narration-progress]').textContent=audioTime(s.time)+' / '+audioTime(s.duration);
  const progress=$('#narration-seek');progress.disabled=!s.url;progress.max=s.duration||1;if(document.activeElement!==progress)progress.value=s.time;
  const download=narrationMount.querySelector('[data-narration-download]');download.hidden=!s.url;if(s.url)download.href=s.url+'?download';else download.removeAttribute('href');
  const error=narrationMount.querySelector('.narration-error');error.hidden=!s.error;error.textContent=s.error;
  const rate=$('#narration-rate');if(rate.value!==String(s.rate))rate.value=String(s.rate);
  const voice=$('#narration-voice'),options=s.voices.length?s.voices.map(v=>`<option value="${esc(v.id)}">${esc(v.name==='Microsoft Huihui Desktop'?'慧慧 · 本机中文':v.name)}</option>`).join(''):'<option value="">本机中文语音</option>';
  if(voice.dataset.options!==options){voice.innerHTML=options;voice.dataset.options=options;}
  voice.value=s.voices.some(v=>v.id===s.voiceId)?s.voiceId:'';voice.disabled=preparing;
  $$('[data-action="read-chapter"]').forEach(button=>{const same=button.dataset.chapter===s.chapterId;button.disabled=same&&preparing;button.textContent=same&&preparing?'准备音频…':same&&busy?'Ⅱ 暂停朗读':same&&['paused','ready'].includes(s.status)?'▶ 继续朗读':'▷ 朗读正文';});
}
// Backgrounding or locking the phone must not cancel the media element.
window.addEventListener('pagehide',()=>narrator.capture(true));
let quickWriter=null;
function restoreQuickWriter(){
  if(!quickWriter)return;
  const {bookId,scrollY}=quickWriter,form=$('#write-form');quickWriter=null;
  if(form){const data=new FormData(form);drafts[bookId]=String(data.get('instruction')||'');drafts['write-options:'+bookId]={illustrate:data.has('illustrate'),imageCount:Number(data.get('imageCount')),references:data.getAll('ref')};try{localStorage.setItem('drafts',JSON.stringify(drafts));}catch{}form.remove();}
  $('#dialog').classList.remove('quick-writer');document.body.classList.remove('quick-writer-open');
  window.scrollTo({top:scrollY,left:0,behavior:'instant'});
}
function dialog(title,body){restoreQuickWriter();$('#dialog').classList.remove('request-history-dialog','draft-dialog');$('#dialog').innerHTML=`<div class="dialog-head"><h2 id="dialog-title">${esc(title)}</h2><button class="subtle" data-action="close" aria-label="关闭弹窗">✕</button></div>${body}`;$('#dialog').setAttribute('aria-labelledby','dialog-title');if(!$('#dialog').open)$('#dialog').showModal();}
function closeDialog(){restoreQuickWriter();$('#dialog').close();}
$('#dialog').addEventListener('close',()=>{if(!$('#dialog').open)restoreQuickWriter();});
function openQuickWriter(){
  if(!bookData||quickWriter)return;
  if(activeJobs().some(j=>j.bookId===bookData.book.id&&j.type==='write'))return toast('这一章正在写作中');
  const scrollY=window.scrollY,bookId=bookData.book.id;
  dialog('写第 '+(bookData.chapters.length+1)+' 章',`<p class="quick-writer-context">${esc(bookData.book.title)}</p>${writerForm()}`);
  quickWriter={bookId,scrollY};$('#dialog').classList.add('quick-writer');document.body.classList.add('quick-writer-open');
  const form=$('#write-form'),saved=drafts['write-options:'+bookId];
  if(saved){form.elements.illustrate.checked=!!saved.illustrate;form.elements.imageCount.value=String(saved.imageCount===1?1:2);if(Array.isArray(saved.references))form.querySelectorAll('[name=ref]').forEach(input=>input.checked=saved.references.includes(input.value));}
  const field=form.querySelector('#instruction');field.focus({preventScroll:true});field.setSelectionRange(field.value.length,field.value.length);$('#dialog').scrollTop=0;void loadCpaQuota();
}
function activeJobs(){return state.jobs.filter(j=>['queued','running','cancelling'].includes(j.status));}
const legacyCast=['丫丫','邦邦','苏颖'];
const refUrl=ref=>ref.uploaded?'/assets/'+encodeURIComponent(ref.name):'/references/'+encodeURIComponent(ref.id);
function bookReferences(book){return state.references.filter(r=>(r.characters||[r.character]).some(name=>(book.cast||legacyCast).includes(name)));}
function referencePicker(book){
  const refs=bookReferences(book);
  if(!refs.length)return '';
  const options=refs.map(r=>`<label class="ref-thumb" title="${esc(r.character)}"><input type="checkbox" name="ref" value="${esc(r.id)}" aria-label="${esc(r.character)}参考图"><img src="${refUrl(r)}" alt="${esc(r.character)}"></label>`).join('');
  return `<details class="reference-options"><summary class="small-text muted">角色参考图 · 按场景自动匹配</summary><div class="ref-list">${options}</div><label class="check-line"><input type="checkbox" name="manualRefs">手动指定参考图（每张配图最多 5 张）</label></details>`;
}
function referenceParams(form){
  if(!form.has('manualRefs'))return {};
  const refs=form.getAll('ref');
  if(refs.length>5)throw Error('最多选择 5 张参考图');
  return {referenceIds:refs};
}
function castDialog(book){
  const selected=book?.cast??['丫丫','邦邦'];
  const choices=state.memory.cards.map(card=>`<label class="check-line"><input type="checkbox" name="cast" value="${esc(card.name)}" ${selected.includes(card.name)?'checked':''}>${esc(card.name)}</label>`).join('');
  dialog(book?'选择主要人物':'新建小说',`<form id="cast-form"><input type="hidden" name="bookId" value="${esc(book?.id||'')}"><div class="field"><strong>主要人物</strong><p class="small-text muted">构思、续写和配图会使用选中的角色卡。可以不选，直接在构思里设定新人物。</p></div>${choices}<button class="primary wide" type="submit">${book?'保存选角':'开始构思'}</button></form>`);
}
function jobBanner(bookId){const jobs=activeJobs().filter(j=>!bookId||j.bookId===bookId);if(!jobs.length)return '';return `<div class="job-banner"><span class="spinner"></span><span>${types[jobs[0].type]} · <span data-progress="${jobs[0].id}">${esc(jobs[0].progress)}</span></span><button class="small subtle" data-action="tasks">查看任务</button></div>`;}
function failureSlot(chapterId=''){const jobs=chapterId?bookData.imageJobs||state.jobs:state.jobs;return `<div data-image-failures="${esc(chapterId)}">${imageFailures(jobs,{chapterId,bookTitles:Object.fromEntries(state.books.map(b=>[b.id,b.title])),isDismissed:imageNotices.isDismissed})}</div>`;}
function writerFailureSlot(bookId=''){const jobs=bookId?bookData.writerJobs||state.jobs:state.jobs;return `<div data-writer-failures="${esc(bookId)}">${writerFailures(jobs,{bookId,bookTitles:Object.fromEntries(state.books.map(b=>[b.id,b.title]))})}</div>`;}
function mobileNetworkNotice(){
  const mobile=state.mobile;
  if(!mobile||mobile.sync.executor==='computer'||mobile.sync.checking)return '';
  const messages={offline:'手机当前没有可用网络。联网后可使用本机模型。',direct:'未检测到 VPN。若 Google 或 GPT 需要代理，请先打开。','split-vpn':'VPN 已连接，未检测到默认公网路由。若模型连不上，请检查分流设置。'};
  const message=messages[mobile.network];
  if(!message)return '';
  return `<div class="mobile-network-notice" role="status"><span>${message}</span>${mobile.network==='offline'?'':'<button class="small" data-mobile="vpn-settings">VPN 设置</button>'}</div>`;
}
function render({keepReading=false}={}){
  const position=keepReading?captureReadingPosition():null;
  migrateSubmittedWritingDraft();
  renderedMemory=structuredClone(state.memory);
  if(page==='book'&&!bookData)page='library';
  const title=page==='book'?bookData.book.title:{library:'我的书架',memory:'角色与记忆',agent:'个性化',art:'本地画室',settings:'用量与设置'}[page];
  const n=activeJobs().length;
  $('#app').innerHTML=`<div class="app-shell"><aside class="sidebar"><a class="brand" href="#" data-page="library"><img src="/icon.svg" alt="悦读"><div><strong>悦读</strong><div class="small-text muted">NOVEL STUDIO</div></div></a><nav class="nav" aria-label="主导航">${[['library','▤','我的书架'],['memory','♧','角色与记忆'],['agent','✧','个性化'],['art','◈','本地画室'],['settings','◴','用量与设置']].map(([k,icon,t])=>`<button data-page="${k}" class="${page===k||(page==='book'&&k==='library')?'active':''}"><span class="mark">${icon}</span>${t}</button>`).join('')}</nav><div class="sidebar-bottom"><div class="small-text"><span class="status-dot"></span><span id="connection-status">${online?'电脑服务在线':'正在重新连接'}</span></div><div class="sidebar-note">一章一章，把故事写下去。<br>正文与记忆，保存在你的电脑。</div></div></aside><main class="main"><header class="topbar"><div class="breadcrumb">私人工作室 <span class="muted"> / </span> ${esc(title)}</div><div class="top-actions">${themeButton()}<span class="tag">${state.connections.testMode?'DS 开发模式':'本地保存'}</span><button class="small subtle" data-action="tasks">${n?'◌ '+n+' 个任务':'任务记录'} ↗</button></div></header>${mobileNetworkNotice()}${({library:libraryPage,memory:memoryPage,agent:agentPage,settings:settingsPage,art:()=>localArtPage(artData,artDraft,state),book:bookPage}[page])()}</main></div>`;
  localStorage.setItem('page',page);if(selectedBook)localStorage.setItem('book',selectedBook);
  narrator.syncChapter(readableChapter()?.id);paintNarration();
  document.documentElement.classList.toggle('manual-reading',page==='book'||page==='agent');
  if(position)restoreReadingPosition(position);
  void loadCpaQuota();
}
function libraryPage(){const books=state.books.filter(b=>showArchived||!b.archived);return `<div class="page"><div class="page-head"><div><div class="eyebrow">YOUR STORIES</div><h1>我的书架</h1><p>那些熟悉的人物，还有正在发生的故事。</p></div><button class="primary" data-action="new-book">＋ 新建小说</button></div>${jobBanner()}${writerFailureSlot()}${failureSlot()}<section class="hero"><div><div class="eyebrow">A LITTLE SPACE FOR BIG STORIES</div><h2>好故事，从下一章开始。</h2><p>选择一本小说，接着上一次的灵感往下写。</p></div><div class="hero-art" aria-hidden="true"><span></span><span></span><span></span></div></section><div class="section-line"><div class="row"><h3>全部作品</h3><span class="tag">${books.length} 本</span></div><button class="subtle small" data-action="archived">${showArchived?'隐藏已归档':'显示已归档'}</button></div>${books.length?`<div class="book-grid">${books.map((b,i)=>`<button class="book-card" data-book="${b.id}"><div class="book-cover"><div class="cover-title">${esc(b.title)}</div><span class="cover-number">${String(i+1).padStart(2,'0')}</span></div><div class="book-meta"><h3>${esc(b.title)} ${b.archived?'· 已归档':''}</h3>${b.fork?`<div class="branch-badge">↳ 第 ${b.fork.chapterNumber} 章分支</div>`:''}<p>${esc(b.premise||(b.stage==='planning'?'正在和模型一起构思故事。':'故事即将展开。'))}</p><hr class="divider"><div class="row space-between small-text muted"><span>${b.stage==='planning'?'构思中 · '+b.planningCount+' 轮':b.chapterCount+' 章'}</span><span>${date(b.created)}</span></div></div></button>`).join('')}</div>`:`<div class="empty"><div class="empty-icon">▤</div><h2>留一页，给新的故事</h2><p>先和模型聊聊想法，再写丫丫和邦邦的第一章。<br>已有小说也可以按章节导入。</p><button data-action="new-book">创建第一本小说 ↗</button></div>`}</div>`;}
function branchInfo(b){
  const children=state.books.filter(x=>x.fork?.bookId===b.id&&!x.archived);
  const origin=b.fork?`<div class="branch-note"><div class="row space-between"><span>↳ 从《${esc(b.fork.title)}》第 ${b.fork.chapterNumber} 章分支 · 前 ${b.fork.chapterNumber} 章为共同前文</span><button class="small subtle" data-book="${b.fork.bookId}">打开原书 ↗</button></div>${b.fork.direction?`<p>分支方向：${esc(b.fork.direction)}</p>`:''}</div>`:'';
  return origin+(children.length?`<div class="branch-list"><span class="small-text muted">故事分支</span>${children.map(x=>`<button class="small" data-book="${x.id}">↳ ${esc(x.title)} · 第 ${x.fork.chapterNumber} 章</button>`).join('')}</div>`:'');
}
function forkDialog(chapterId){
  const b=bookData.book,chapters=bookData.chapters,c=chapters.find(x=>x.id===(chapterId||selectedChapter))||chapters.at(-1);
  if(!c)throw Error('先写完或导入一章，再创建分支');
  const title=`${b.title} · 分支`.slice(0,100);
  return dialog('从章节另开故事',`<form id="fork-form"><input type="hidden" name="bookId" value="${b.id}"><input type="hidden" name="requestId" value="${requestId()}"><div class="field"><label for="fork-chapter">继承到哪一章</label><select id="fork-chapter" name="chapterId">${chapters.map(x=>`<option value="${x.id}" ${x.id===c.id?'selected':''}>${x.number}. ${esc(x.title)}</option>`).join('')}</select><span class="hint" id="fork-preview">继承前 ${c.number} 章及配图，从第 ${c.number+1} 章另行续写。</span></div><div class="field"><label for="fork-title">新小说名称</label><input id="fork-title" name="title" value="${esc(title)}" maxlength="100" required></div><div class="field"><label for="fork-direction">分支方向（可选）</label><textarea id="fork-direction" name="direction" rows="3" maxlength="20000" placeholder="例如：从这里开始，两人决定留在这座城市…"></textarea></div><p class="small-text muted">原书继续保留。分支使用独立会话，缓存与用量重新累计；摘要单独维护。创建分支不调用模型。</p><hr class="divider"><button type="submit" class="primary wide">创建分支并打开 →</button></form>`);
}
function thinkingField(model,mode){
  const levels=state.connections.thinkingLevels?.[model]||[];
  const key='thinking:'+selectedBook+':'+mode+':'+model;
  const value=levels.includes(drafts[key])?drafts[key]:mode==='plan'?'HIGH':'MEDIUM';
  const labels={MINIMAL:'Minimal',LOW:'Low',MEDIUM:'Medium',HIGH:'High',XHIGH:'XHigh'};
  const choices=levels.map(level=>`<option value="${level}" ${level===value?'selected':''}>${labels[level]}</option>`).join('');
  return `<div data-thinking-mode="${mode}">${choices?`<div class="field"><label for="${mode}-thinking">推理强度</label><select id="${mode}-thinking" name="thinkingLevel" data-thinking-key="${esc(key)}">${choices}</select></div>`:''}</div>`;
}
function writerOptions(selected){
  const google=googleModels.map(model=>[model,googleNames[model]]);
  const opus=['cpa',`Opus 4.6 · ${state.mobile?'电脑':'本机'} CPA · Low`];
  const choices=state.mobile?[...google,...(state.connections.cpa?[opus]:[])]:[opus,['ds','DeepSeek V4.1 Flash · Max'],...google];
  return choices.map(([key,label])=>`<option value="${key}" ${selected===key?'selected':''} ${state.connections[key]?'':'disabled'}>${label}</option>`).join('');
}
function selectedAuthor(){
  const order=state.mobile?[...googleModels,'cpa']:['ds',...googleModels,'cpa'];
  return [writerModel,...order].find(model=>order.includes(model)&&state.connections[model])||order[0];
}
function authorSelect(label='创作模型',mode='plan'){
  const selected=selectedAuthor();
  return `<div class="field"><label for="writer-model">${label}</label><select id="writer-model" name="model" required>${writerOptions(selected)}</select><div id="writer-quota">${selected==='cpa'&&!state.mobile?quotaSlot():''}</div></div>${thinkingField(selected,mode)}`;
}
function canResearch(model){return googleWriter(model)&&state.connections[model]&&state.connections.planningWeb===true;}
function planningWebEnabled(model,bookId){return canResearch(model)&&drafts['plan-web:'+bookId]!==false;}
function planningHint(model,web){
  if(web)return '可搜索和读链接。想采用的设定，请写进下一条消息。';
  if(!googleWriter(model)&&state.connections.planningWeb)return '切换到 Gemini 可联网。';
  if(googleWriter(model)&&state.connections.planningWeb===false)return '当前连接暂不可联网构思。';
  return '普通构思会接入正文上下文。';
}
function paintPlanningWeb(model){
  const input=$('#planning-web');
  if(!input)return;
  input.disabled=!canResearch(model);
  input.checked=planningWebEnabled(model,selectedBook);
  $('#planning-hint').textContent=planningHint(model,input.checked);
}
function planningHistory(){
  return (bookData.planning||[]).map(p=>{
    const web=p.webResearch;
    const label=web?(web.searched||web.read?' · 已查资料':' · 未查到网页资料'):'';
    return `<div class="chat-bubble user"><div class="chat-label">你 · ${date(p.created)}</div><div class="planning-markdown">${planningMarkdown(p.user)}</div></div>
      <div class="chat-bubble"><div class="chat-label">${esc(names[p.model]||p.model)}${label}</div>
        <div class="planning-markdown">${planningMarkdown(p.assistant|| (web?'此轮只保留了你的提问。':''))}</div>
        <div class="planning-metrics">${p.inheritedFrom?'<span>继承的构思记录</span>':metrics(p.usage,p.elapsedMs,p.cost,p.model)}</div></div>`;
  }).join('');
}
function planningPage(){
  const b=bookData.book,rounds=bookData.planning||[],j=activeJobs().find(j=>j.bookId===b.id&&j.type==='plan');
  const last=state.jobs.find(j=>j.bookId===b.id&&j.type==='plan'),failed=last&&['failed','cancelled','interrupted'].includes(last.status)?last:null;
  const model=selectedAuthor(),available=canResearch(model),web=planningWebEnabled(model,b.id);
  return `<div class="page chat-page planning-page"><div class="page-head"><div><div class="eyebrow">LET’S FIND THE STORY</div><h1>${esc(b.title)}</h1><p>先聊一聊，把你想写的故事慢慢想清楚。</p></div><div class="row"><button class="small" data-action="rename-book">改书名</button><button class="small" data-action="book-menu">小说菜单 ···</button></div></div><div class="planning-stage"><div><span class="tag">构思中</span>${!rounds.length&&!j?`<button class="small" data-action="choose-cast">主要人物 · ${esc((b.cast??legacyCast).filter(name=>state.memory.cards.some(c=>c.name===name)).join("、")||"未选")}</button>`:""}<span class="small-text muted">${rounds.length?'已保存 '+rounds.length+' 轮对话':'从一个想法开始就好'}</span></div><button data-action="start-writing" ${j?'disabled':''}>构思好了，准备第一章 →</button></div>${jobBanner(b.id)}<div class="chat-list" id="planning-history">${rounds.length?planningHistory():!j?`<div class="planning-welcome"><div class="empty-icon">✧</div><h2>这个故事，你想从哪里开始？</h2><p>一个场景、一段关系，或者还没成形的念头，都可以。<br>和模型聊几轮，再决定第一章怎么写。</p><div class="planning-suggestion">“想写丫丫和邦邦先婚后爱的日常，<br>先一起想想他们为什么结婚。”</div><span class="small-text muted">会带上已保存的人物底色与写作偏好。</span></div>`:''}${j?`<div class="chat-bubble user"><div class="chat-label">你</div><div class="planning-markdown">${planningMarkdown(j.input)}</div></div><div class="chat-bubble"><div class="chat-label">${esc(names[j.model]||j.model)} · ${j.webResearch?'正在构思（可联网）':'正在构思'}</div>${liveText(j,'正在想你的故事…')}<button class="small subtle" data-action="cancel-job" data-id="${j.id}">停止回复</button></div>`:''}${failed?`<div class="warning">本轮${statuses[failed.status]}，没有加入已保存的构思。${esc(jobMessage(failed)||'可以编辑原消息后重试。')}<div class="row"><button class="small" data-action="retry-plan" data-id="${failed.id}">取回原消息</button><button class="small subtle" data-action="job" data-id="${failed.id}">查看草稿与用量</button></div></div>`:''}</div><form class="chat-compose planning-compose" id="planning-form">${authorSelect()}<textarea id="planning-message" name="planningMessage" placeholder="说说你的想法，或者接着聊…" aria-label="构思消息" required maxlength="20000" rows="3">${esc(drafts['plan:'+b.id]||'')}</textarea><div class="row space-between"><div>
      <label class="check-line planning-web"><input type="checkbox" id="planning-web" name="webResearch" aria-describedby="planning-hint" ${web?'checked':''} ${available?'':'disabled'}> 本轮联网</label>
      <span class="small-text muted" id="planning-hint">${planningHint(model,web)}</span></div><button class="primary" type="submit" ${j?'disabled':''}>${j?'正在构思…':'发送构思 ↑'}</button></div></form></div>`;
}
function writerForm(){const b=bookData.book,chapters=bookData.chapters,j=activeJobs().find(j=>j.bookId===b.id&&['write','rewrite'].includes(j.type));return `<form id="write-form">${nextOptionsPanel(displayChapter(chapters.at(-1)))}<div class="field"><label for="instruction">这一章的灵感</label><textarea id="instruction" name="instruction" rows="6" required maxlength="20000" placeholder="例如：雨停了，丫丫在球馆门口等邦邦。写一段轻松自然的互动，约 2500 字。">${esc(drafts[b.id]||'')}</textarea></div>${authorSelect('写作模型','write')}<label class="check-line"><input type="checkbox" name="illustrate" ${state.settings.autoIllustrate?'checked':''}> 写完后自动挑选画面并配图</label><div class="row"><span class="small-text muted">画面数量</span><select name="imageCount" aria-label="画面数量"><option value="1">1 张</option><option value="2" ${state.settings.imageCount!==1?'selected':''}>2 张</option></select></div>${referencePicker(b)}<hr class="divider"><button class="primary wide" type="submit" ${j?'disabled':''}>${j?(j.type==='rewrite'?'正在重写…':'正在写作…'):'开始写第 '+(chapters.length+1)+' 章 →'}</button></form>`;}
function bookPage(){
  if(bookData.book.stage==='planning')return planningPage();
  const b=bookData.book,chapters=bookData.chapters.map(displayChapter),active=activeJobs();
  const j=active.find(job=>job.bookId===b.id&&job.type==='write');
  const writerBusy=!!j||active.some(job=>job.bookId===b.id&&job.type==='rewrite');
  const entries=readerChapters(chapters,j),position=readerPosition(entries,selectedChapter);
  const showLive=!!position.current?.live,c=showLive?null:position.current;
  return `<div class="page reading-page"><div class="page-head"><div><div class="eyebrow">CHAPTER BY CHAPTER</div><h1>${esc(b.title)}</h1><p>${chapters.length} 章 · ${esc(b.premise.slice(0,90)||'继续你心中的故事')}</p></div><div class="row">${(bookData.writerJobs||[]).some(hasWritingDraft)?'<button class="small" data-action="book-drafts">中断稿</button>':''}${bookData.planning?.length?'<button class="small" data-action="planning-history">构思记录</button>':''}${!chapters.length?'<button class="small" data-action="back-planning">继续构思</button>':''}<button class="small" data-action="book-menu">小说菜单 ···</button></div></div>${jobBanner(b.id)}${writerFailureSlot(b.id)}${failureSlot(c?.id)}${branchInfo(b)}<div class="book-layout"><article class="reader"><div class="reader-toolbar"><div class="chapter-switch">${chapterButton(position.previous,-1,true)}<select id="chapter-select" aria-label="选择章节">${entries.length?entries.map(entry=>`<option value="${esc(entry.id)}" ${position.current===entry?'selected':''}>${entry.number}. ${esc(entry.title)}</option>`).join(''):'<option>尚无章节</option>'}</select>${chapterButton(position.next,1,true)}</div><div class="row">${c&&!showLive?`<button class="small" data-action="read-chapter" data-chapter="${c.id}">▷ 朗读正文</button>`:''}${c&&(state.connections.chapterRewrite||(bookData.chapterVersions||[]).some(v=>v.chapterId===c.id))?`<button class="small" data-action="rewrite-chapter" data-chapter="${esc(c.id)}">重写与版本</button>`:''}${c?`<button class="small" data-action="fork" data-chapter="${c.id}">↳ 从本章分支</button>`:''}<a class="small-text" href="/api/books/${b.id}/export" download>导出全文 ↗</a></div></div>${showLive?`<div class="chapter"><div class="chapter-kicker">DRAFT IN PROGRESS</div><h2>第 ${chapters.length+1} 章，正在发生</h2>${liveText(j,'正在思考，正文将在这里逐字出现……','prose live-draft')}</div>`:c?`<div class="chapter"><div class="chapter-kicker">CHAPTER ${String(c.number).padStart(2,'0')} · ${esc(names[c.model]||c.model)}${c.mainVersion?' · 主线':''}</div><h2>${esc(c.title)}</h2><div class="prose">${esc(chapterBody(c))}</div>${c.images.length?`<div class="chapter-images">${c.images.map(img=>`<figure><a href="/assets/${img.filename}" target="_blank" rel="noopener"><img loading="lazy" src="/assets/${img.filename}" alt="${esc(img.title)}"></a><figcaption>${esc(img.title)}${img.checkpoint?` · ${esc(img.checkpoint.label)}`:""}</figcaption></figure>`).join('')}</div>`:''}</div><div class="metrics">${c.inheritedFrom?'<span>继承章节 · 未新增模型调用</span>':metrics(c.usage,c.elapsedMs,c.cost||state.ledger.find(l=>l.jobId===(c.mainVersion?.id||c.jobId))?.cost,c.model)}<button class="small subtle" data-action="illustrate" data-chapter="${c.id}">✧ ${c.images.length?'再选画面配图':'为本章配图'}</button><button class="small subtle" data-action="art-chapter" data-chapter="${c.id}">◈ 手动本地生图</button></div>`:`<div class="empty reader-empty"><div class="empty-icon">✎</div><h2>第一章，写些什么？</h2><p>点右下角「续写」，写下这一章的灵感。<br>也可以从小说菜单导入已有章节。</p></div>`}</article></div><div class="reader-controls" role="group" aria-label="阅读操作">${entries.length?`<nav class="chapter-pagination" aria-label="章节翻页">${chapterButton(position.previous,-1,true)}<span>${showLive?'续写中':(position.index+1)+' / '+entries.length}</span>${chapterButton(position.next,1,true)}</nav>`:''}<button class="next-chapter-float" data-action="quick-write" aria-label="写下一章：第 ${chapters.length+1} 章" aria-haspopup="dialog" title="打开续写输入窗" ${writerBusy?'disabled':''}><span aria-hidden="true">↗</span><span>${writerBusy?(j?'写作中':'重写中'):'续写'}</span></button></div></div>`;
}
function chapterButton(chapter,direction,compact=false){return `<button class="small chapter-arrow" data-action="reader-chapter" data-chapter="${esc(chapter?.id||'')}" aria-label="${direction<0?'上一章':'下一章'}" title="${esc(chapter?chapter.number+'. '+chapter.title:direction<0?'已经是第一章':'已经是最后一章')}" ${chapter?'':'disabled'}>${compact?direction<0?'←':'→':direction<0?'← 上一章':'下一章 →'}</button>`;}
function mainlineButton(chapter,versionId=''){
  return (chapter.mainVersion?.id||'')===versionId?'<span class="tag">主线</span>':`<button class="small" data-action="chapter-mainline" data-chapter="${esc(chapter.id)}" data-version="${esc(versionId)}" ${activeJobs().some(j=>j.bookId===chapter.bookId&&['write','rewrite'].includes(j.type))?'disabled':''}>设为主线</button>`;
}
function rewriteDialog(chapterId){
  const chapter=bookData.chapters.find(c=>c.id===chapterId);
  if(!chapter)return;
  const versions=(bookData.chapterVersions||[]).filter(v=>v.chapterId===chapterId).sort((a,b)=>b.created.localeCompare(a.created));
  const requests=bookData.writeRequests||[],original=requests.find(r=>r.id===chapter.jobId);
  const available=[...googleModels,'cpa',...(state.mobile?[]:['ds'])].filter(model=>state.connections[model]);
  const selected=available.find(model=>model!==displayChapter(chapter).model)||available[0];
  const busy=activeJobs().some(j=>j.bookId===chapter.bookId&&['plan','write','rewrite'].includes(j.type));
  const list=`<div class="version row space-between"><span>原稿 · ${esc(names[chapter.model]||chapter.model)}</span><div class="row"><button class="small" data-action="read-original" data-chapter="${esc(chapter.id)}">阅读</button>${mainlineButton(chapter)}</div></div>`+
    versions.map(v=>`<div class="version row space-between"><span>${esc(v.title)}<br><small class="muted">${esc(names[v.model]||v.model)} · ${date(v.created)}</small></span><div class="row"><button class="small" data-action="read-rewrite" data-id="${esc(v.id)}">阅读</button>${mainlineButton(chapter,v.id)}</div></div>`).join('');
  const form=state.connections.chapterRewrite&&selected?`<form id="rewrite-form"><input type="hidden" name="chapterId" value="${esc(chapter.id)}"><input type="hidden" name="bookId" value="${esc(chapter.bookId)}"><div class="field"><label for="rewrite-model">重写模型</label><select id="rewrite-model" name="model" required>${writerOptions(selected)}</select></div>${thinkingField(selected,'rewrite')}<button class="primary wide" type="submit" ${busy?'disabled':''}>${busy?'等待本书任务完成':'生成重写版本'}</button></form>`:'';
  dialog('第 '+chapter.number+' 章 · 重写与版本','<p class="small-text muted">下次续写将沿用标为「主线」的版本。</p>'+list+(form?'<hr class="divider">'+form:'')+(original?`<p><button class="small subtle" data-action="writing-request" data-id="${esc(original.id)}">查看本章续写请求</button></p>`:''));
}
function writingRequestsDialog(){
  const rows=[...(bookData.writeRequests||[])].sort((a,b)=>b.created.localeCompare(a.created));
  dialog('续写请求',rows.map(r=>`<div class="version row space-between"><span>第 ${esc(r.number)} 章 · ${esc(names[r.model]||r.model)} · ${date(r.created)}</span><button class="small" data-action="writing-request" data-id="${esc(r.id)}">查看</button></div>`).join('')||'<p>还没有保存的续写请求。</p>');
}
function selectReaderChapter(id){if(id&&!bookData?.chapters.some(c=>c.id===id))return;selectedChapter=id||null;render();$('.reader')?.scrollIntoView({block:'start',behavior:'instant'});}
function metrics(u,ms,cost,model){if(!u)return '<span>用量待确认</span>'+(model==='cpa'?quotaAmount():'');const hit=u.prompt_cache_hit_tokens??u.cache_read_input_tokens??0,inp=u.prompt_tokens??((u.input_tokens||0)+(u.cache_read_input_tokens||0)+(u.cache_creation_input_tokens||0)),out=u.completion_tokens??u.output_tokens??0;return `<span>↑ ${fmt(inp)} 输入</span><span>${fmt(hit)} 缓存 · ${inp?Math.round(hit/inp*100):0}%</span><span>↓ ${fmt(out)} 输出（含思考）</span>${googleWriter(model)||model==='gemini-carbon'?`<span>正文 ${fmt(u.visible_output_tokens)} · 思考 ${fmt(u.reasoning_tokens)}</span>`:''}${model==='cpa'||cost?.basis==='cpa'?'<span>当前剩余：'+quotaAmount()+'</span>':cost?'<span>'+usd(cost.usd)+(cost.basis==='provider'?'':' · 估算')+'</span>':''}${ms?`<span>◷ ${(ms/1000).toFixed(1)} s</span><span>平均 ${(out/(ms/1000)).toFixed(1)} tok/s</span>`:''}`;}
function modelHint(model,session){if(googleWriter(model))return 'Google 官方。自动复用历史前缀，无法指定缓存 TTL；命中量以实际返回为准。'+(session?.lastRequestAt?'最近调用 '+date(session.lastRequestAt):'首次调用建立历史，后续切回时接续已有情节。');if(model==='cpa')return '本机 CPA · Antigravity · Low（1024 思考预算）。使用订阅额度，缓存以返回用量为准。'+(session?.lastRequestAt?'最近调用 '+date(session.lastRequestAt):'');return '官方直连 · 最高思考档 · 自动前缀缓存。'+(session?.lastRequestAt?'最近调用 '+date(session.lastRequestAt):'');}
const CANON_FIELDS=[['relationship','核心关系模式'],['worldlineRules','世界线变量与适用规则'],['writingPreferences','叙事风格与偏好'],['wealthAndSociety','家庭、财富与社会逻辑']];
function characterReferenceImages(name){
  return state.references.filter(r=>(r.characters||[r.character]).includes(name)).map(r=>`<a href="${refUrl(r)}" target="_blank" rel="noopener" class="ref-thumb" title="${esc(r.description)}"><img src="${refUrl(r)}" alt="${esc(r.description)}" class="reference-full"></a>`).join('')||'<span class="small-text muted">还没有参考图</span>';
}
function characterReferencePanel(name){
  const input=state.mobile?`<button type="button" class="small" data-action="upload-character-ref" data-character="${esc(name)}">上传参考图</button>`:`<label class="small-text">上传参考图<input type="file" data-ref-character="${esc(name)}" accept="image/jpeg,image/png,image/webp" aria-label="上传${esc(name)}的参考图"></label>`;
  return `<div class="character-reference-panel"><div class="row space-between"><strong>参考图</strong>${input}</div><div class="ref-list" data-ref-list="${esc(name)}">${characterReferenceImages(name)}</div></div>`;
}
async function refreshCharacterReferences(){
  const latest=await api('/api/state');state.references=latest.references;
  $$('[data-ref-list]').forEach(el=>el.innerHTML=characterReferenceImages(el.dataset.refList));
  toast('已添加角色参考图');
}
window.addEventListener('character-reference-uploaded',()=>refreshCharacterReferences().catch(showActionError));
function characterPortrait(c){
  const refs=state.references.filter(r=>(r.characters||[r.character]).includes(c.name));
  const ref=[...refs].reverse().find(r=>r.uploaded)||refs[0];
  return ref?'<img src="'+refUrl(ref)+'" alt="'+esc(c.name)+'角色参考">':'<div class="character-initial" role="img" aria-label="'+esc(c.name)+'，尚无参考图">'+esc(c.name.slice(0,1))+'</div>';
}
function memoryPage(){
  const m=state.memory;
  const cards=m.cards.map((c,i)=>'<section class="panel"><div class="character-head">'+characterPortrait(c)+'<div><h2>'+esc(c.fullName||c.name)+'</h2><small>'+esc(c.fullName&&c.fullName!==c.name?c.name+' · ':'')+'长期角色卡 / '+String(i+1).padStart(2,'0')+'</small></div></div><div class="field"><label for="traits-'+i+'">主要特质</label><textarea id="traits-'+i+'" name="traits-'+i+'" rows="5" placeholder="填写你已确定的人物底色。">'+esc(c.traits)+'</textarea></div><div class="field"><label for="notes-'+i+'">用户固定设定与补充</label><textarea id="notes-'+i+'" name="notes-'+i+'" rows="6" placeholder="用户指定的固定要求与补充。">'+esc(c.notes)+'</textarea></div>'+characterReferencePanel(c.name)+'</section>').join('');
  const canon=CANON_FIELDS.map(([key,label])=>'<div class="field"><label for="canon-'+key+'">'+label+'</label><textarea id="canon-'+key+'" name="canon-'+key+'" rows="7" maxlength="30000" placeholder="填写所有世界线通用的创作基线…">'+esc(m.canon?.[key]||'')+'</textarea></div>').join('');
  return '<div class="page"><div class="page-head"><div><div class="eyebrow">CHARACTERS & MEMORY</div><h1>让熟悉的人，始终是他们</h1><p>跨小说保留人物底色、关系模式与审美偏好，每本小说各自保存情节摘要。</p></div><button class="primary" data-action="update-memory" '+(activeJobs().some(j=>j.type==='memory')?'disabled':'')+'>↻ 更新角色卡与摘要</button></div>'+jobBanner()+'<div class="card-note">只在你点击上方按钮时，主 agent 才会阅读全部小说并更新记忆。用户固定设定和通用基线会保留。<br>当前版本 v'+m.version+' · '+(m.updated?date(m.updated)+' 更新':'尚未更新')+' <button class="small subtle" data-action="versions">版本历史 ↗</button></div><form id="memory-form"><div class="memory-grid">'+cards+'</div><section class="panel"><div class="panel-heading"><h3>跨世界线通用设定</h3></div><p class="small-text muted">后续续写默认采用这些设定；世界线特例以该书明确指定的要求为准。</p><hr class="divider"><div class="memory-grid">'+canon+'</div></section><section class="panel"><div class="panel-heading"><h3>各书摘要</h3><span class="tag">'+m.summaries.length+' 本</span></div>'+(m.summaries.length?m.summaries.map((item,i)=>'<div class="summary-card"><h3>'+esc(state.books.find(b=>b.id===item.bookId)?.title||item.bookId)+'</h3><div class="field"><textarea rows="6" name="summary-'+i+'" aria-label="小说摘要">'+esc(item.summary)+'</textarea></div></div>').join(''):'<p class="small-text muted">还没有摘要。完成写作后，点击“更新角色卡与摘要”。</p>')+(m.conflicts.length?'<div class="warning">待核实：'+m.conflicts.map(esc).join('；')+'</div>':'')+'<hr class="divider"><div class="row space-between"><span class="small-text muted">手动编辑保存为新版本，后续续写以补丁追加。</span><button type="submit" class="primary">保存我的修改</button></div></section></form></div>';
}
function chatPictures(message){
  if(!message.images?.length)return '';
  return `<div class="chapter-images">${message.images.map(image=>{
    const url='/assets/'+encodeURIComponent(image.filename);
    return `<figure><a href="${url}" target="_blank" rel="noopener"><img loading="lazy" src="${url}" alt="${esc(image.title||'生成的图片')}"></a></figure>`;
  }).join('')}</div>`;
}
function agentPage(){return `<div class="page chat-page"><div class="page-head"><div><div class="eyebrow">PERSONALIZATION</div><h1>个性化</h1><p>查阅小说、讨论情节、梳理人物。记忆更新仍由按钮触发。</p></div><span class="tag">Pi · ${names[state.settings.mainProvider]}</span></div>${jobBanner()}<div class="chat-list">${state.chat.length?state.chat.map(c=>`<div class="chat-bubble ${c.role}"><div class="chat-label">${c.role==='user'?'YOU':'创作助手'}</div>${esc(c.text)}${chatPictures(c)}</div>`).join(''):`<div class="empty"><div class="empty-icon">✧</div><h2>给你的故事，一个新的视角</h2><p>“看看我的小说，帮我想想下一章的转折。”<br>“丫丫在不同故事里的性格有什么共同点？”</p></div>`}${activeJobs().filter(j=>j.type==='chat').slice(0,1).map(j=>`<div class="chat-bubble"><div class="chat-label">正在思考</div>${liveText(j,'…')}</div>`).join('')}</div><form class="chat-compose" id="chat-form"><textarea name="message" placeholder="聊聊故事、人物和你的写作偏好…" aria-label="个性化对话消息" required>${esc(drafts.chat||'')}</textarea><div class="row space-between"><span class="small-text muted">可以读取书架与小说，不会自动修改角色卡。</span><button class="primary" ${activeJobs().some(j=>j.type==='chat')?'disabled':''}>发送 ↑</button></div></form></div>`;}
function themeButton(){const dark=window.StudioTheme?.current()==='dark';return `<button class="small subtle theme-toggle" data-action="theme" aria-label="${dark?'切换日间模式':'切换夜间模式'}"><span aria-hidden="true">${dark?'☀':'☾'}</span><span>${dark?'日间':'夜间'}</span></button>`;}
window.addEventListener('studio-theme',()=>$$('[data-action=theme]').forEach(button=>{button.outerHTML=themeButton();}));
function requestRows(items){return items.map(l=>{const u=l.usage||{},hit=u.prompt_cache_hit_tokens??u.cache_read_input_tokens??u.cacheRead??0,inp=u.prompt_tokens??((u.input_tokens||u.input||0)+hit+(u.cache_creation_input_tokens||0)),basis=l.cost?.basis;const cost=l.model==='cpa'?'共享额度':basis==='local'?'本机':basis==='subscription'?'订阅额度':(basis?.startsWith('estimate')?'约 ':'')+usd(l.cost?.usd);return `<tr><td>${date(l.created)}<br>${esc(({chapter:'正文',plan:'构思',planning:'构思',rewrite:'重写',images:'配图',image:'配图',chat:'对话',memory:'记忆',manager:'助手'})[l.kind]||l.kind)}</td><td>${esc(names[l.model]||l.model)}</td><td>${l.model==='local'?'—':l.usage?fmt(inp)+' / '+fmt(hit):'待确认'}</td><td>${l.model==='local'?'—':l.usage?fmt(u.completion_tokens??u.output_tokens??u.output):'待确认'}</td><td>${esc(cost)}</td><td>${esc(statuses[l.status]||l.status)}</td></tr>`;}).join('')||'<tr><td colspan="6">还没有模型请求</td></tr>';}
function requestTable(items){return '<div class="table-wrap"><table><thead><tr><th>时间 / 用途</th><th>模型</th><th>输入 / 缓存</th><th>输出</th><th>费用</th><th>状态</th></tr></thead><tbody>'+requestRows(items)+'</tbody></table></div>';}
function recentRequests(){return '<section class="panel recent-requests"><div class="row space-between"><h3>最近请求</h3><button class="small subtle" data-action="request-history">查看全部 ↗</button></div>'+requestTable(state.ledger.slice(0,5))+'</section>';}
let requestHistory={items:[],page:0,total:0},historyRead=0;
function paintRequestHistory(){const mount=$('#request-history');if(!mount||!$('#dialog').open)return;const pages=Math.max(1,Math.ceil(requestHistory.total/30)),n=requestHistory.page;mount.innerHTML=requestTable(requestHistory.items)+`<div class="history-pages"><button class="small" data-action="request-history-page" data-index="${n-1}" ${n===0?'disabled':''}>上一页</button><span>${n+1} / ${pages} 页 · 共 ${requestHistory.total} 条</span><button class="small" data-action="request-history-page" data-index="${n+1}" ${n===pages-1?'disabled':''}>下一页</button></div>`;}
async function loadRequestHistory(index=0){const mount=$('#request-history'),request=++historyRead;if(!mount)return;mount.querySelectorAll('button').forEach(b=>b.disabled=true);try{const result=await api('/api/ledger/'+index);if(request!==historyRead||$('#request-history')!==mount||!$('#dialog').open)return;requestHistory=result;paintRequestHistory();}catch(error){if(request===historyRead&&$('#request-history')===mount)mount.innerHTML=`<p role="alert">${esc(error.message)}</p><button class="small" data-action="request-history-page" data-index="${index}">重新读取</button>`;}}
async function openRequestHistory(){dialog('全部请求','<div id="request-history">正在读取…</div>');$('#dialog').classList.add('request-history-dialog');await loadRequestHistory();}
function latestSync(){const last=state.mobile?.sync?.lastSync||state.mobileSync?.lastSync;return '<p class="latest-sync">最新同步：'+(last?date(last):'尚未同步')+'</p>';}
function settingsPage(){return `<div class="page settings-page"><div class="page-head"><h1>用量与设置</h1><button data-action="backup">备份书架</button></div><div class="stat-cards"><div class="stat-card"><span>累计费用（含估算）</span><strong>${usd(state.totals.usd)}</strong></div><div class="stat-card"><span>订阅请求</span><strong>${fmt(state.totals.subscription)}</strong></div><div class="stat-card"><span>用量待确认</span><strong>${fmt(state.totals.unknown)}</strong></div></div>${quotaSlot()}<div class="settings-grid"><section class="panel"><h3>工作室偏好</h3><hr class="divider"><form id="settings-form"><div class="field"><label for="default-writer">新小说写作模型</label><select id="default-writer" name="defaultWriter">${writerOptions(state.settings.defaultWriter||state.connections.defaultWriter||'ds')}</select></div><div class="field"><label for="main-provider">助手模型</label><select id="main-provider" name="mainProvider"><option value="codex" ${state.settings.mainProvider==='codex'?'selected':''}>GPT</option><option value="ds" ${state.settings.mainProvider==='ds'?'selected':''}>DeepSeek</option></select></div><label class="check-line"><input type="checkbox" name="autoIllustrate" ${state.settings.autoIllustrate?'checked':''}>写完后自动配图</label><div class="field"><label>默认画面数</label><select name="imageCount"><option value="1" ${state.settings.imageCount===1?'selected':''}>1 张</option><option value="2" ${state.settings.imageCount===2?'selected':''}>2 张</option></select></div><button class="primary">保存偏好</button></form></section><section class="panel"><h3>连接</h3><hr class="divider"><div class="connection">${[['Google Gemini',state.connections.gemini],['DeepSeek',state.connections.ds],['CPA',state.connections.cpa],['GPT 订阅',state.connections.subscription]].map(([t,on])=>`<div class="row space-between"><span>${t}</span><span class="tag">${on?'已配置':'未配置'}</span></div>`).join('')}</div>${latestSync()}<a class="text-link" href="${esc(state.connections.phoneUrl)}" target="_blank">手机访问 ↗</a></section></div>${recentRequests()}</div>`;}
function restoreModel(){const key='model:'+selectedBook;writerModel=[drafts[key],bookData.book.writerModel,state.connections.defaultWriter,'ds'].map(model=>model==='gemini-carbon'?'gemini-neon':model).find(model=>['cpa','ds',...googleModels].includes(model));if(drafts[key]&&drafts[key]!==writerModel){drafts[key]=writerModel;try{localStorage.setItem('drafts',JSON.stringify(drafts));}catch{}}}
async function navigate(target){if(page==='art')captureArtDraft();if(target==='art'){artData=await api('/api/local-images');await settleArtTranslation();}page=target;if(target==='book'){bookData=await api(`/api/books/${selectedBook}`);restoreModel();}render();window.scrollTo(0,0);}
async function refresh(renderNow=true){state=await api('/api/state');if(page==='art'){artData=await api('/api/local-images');await settleArtTranslation();}if(selectedBook&&state.books.some(b=>b.id===selectedBook)){const changed=bookData?.book.id!==selectedBook;bookData=await api(`/api/books/${selectedBook}`);if(changed)restoreModel();}signature=stateSignature();if(renderNow)render();}
function stateSignature(){return JSON.stringify([state.books.map(b=>[b.id,b.title,b.stage,b.chapterCount,b.planningCount,b.writeRequestCount,b.chapterVersionCount,b.mainline,b.cast,b.archived,b.syncRevision]),state.jobs.map(j=>[j.id,j.status,j.imageCount,j.queue?.ahead,j.chapterTitle,j.attemptCount]),page==='agent'?state.chat.map(c=>c.id):null,state.memory.version,state.references.map(r=>r.id),state.settings.defaultWriter,state.settings.imageCount,state.settings.autoIllustrate,state.connections.planningWeb,state.connections.chapterRewrite,googleModels.map(model=>state.connections[model]),state.mobile?[state.mobile.sync.executor,state.mobile.sync.checking,state.mobile.network,state.connections.gemini,state.connections.cpa]:null,page==='settings'?[state.mobileSync?.lastSync,state.ledger.slice(0,5).map(l=>[l.id,l.status,l.cost?.usd,l.usage?.output_tokens,l.usage?.completion_tokens])]:null]);}
async function submitJob(data,{close=false}={}){const j=await api('/api/jobs',{...data,requestId:requestId()});if(data.type==='write'&&data.bookId===selectedBook)selectedChapter=null;if(close)closeDialog();toast('任务已提交，电脑会继续处理');await refresh();return j;}
document.addEventListener('click',async e=>{
  const el=e.target.closest('[data-page],[data-action],[data-book]');if(!el)return;
  e.preventDefault();
  try{
    if(el.dataset.page)return await navigate(el.dataset.page);
    if(el.dataset.book){selectedBook=el.dataset.book;selectedChapter=null;writerModel='ds';return await navigate('book');}
    const action=el.dataset.action;
    if(action==='copy-next-option'){const chapter=bookData?.chapters.find(c=>c.id===el.dataset.chapter),option=nextOptions(displayChapter(chapter)?.nextOptions)[Number(el.dataset.index)];if(option)await copy(optionText(option));return;}
    if(action==='theme'){window.StudioTheme.toggle();return;}
    if(action==='reader-chapter'){if(!el.disabled)selectReaderChapter(el.dataset.chapter);return;}
    if(action==='dismiss-image-notice'){const key=el.dataset.notice;imageNotices.dismiss(key);$$('[data-image-notice]').filter(notice=>notice.dataset.imageNotice===key).forEach(notice=>notice.remove());return;}
    if(action==='read-draft'){const j=await api('/api/jobs/'+el.dataset.id);if(!j.partial?.trim())return toast('这次请求还没有收到正文');dialog('中断稿',`<div class="row space-between"><span class="tag warn">未完成 · ${date(j.created)}</span><div class="row"><button class="small" data-action="copy-job" data-id="${esc(j.id)}">复制正文</button><a class="small" href="/api/jobs/${encodeURIComponent(j.id)}/export" download>导出文本 ↗</a></div></div><article class="draft-reader prose">${esc(j.partial)}</article>`);$('#dialog').classList.add('draft-dialog');return;}
    if(action==='book-drafts'){const jobs=(bookData.writerJobs||[]).filter(hasWritingDraft);return dialog('中断稿',jobs.map(j=>`<div class="task"><p>${date(j.created)} · ${esc(statuses[j.status])}</p><p>${esc(j.preview||'')}</p>${draftButton(j)}</div>`).join('')||'<p>还没有中断稿</p>');}
    if(action==='request-history')return openRequestHistory();
    if(action==='request-history-page')return loadRequestHistory(Number(el.dataset.index));
    if(action==='read-chapter'){
      const c=readableChapter();if(!c||c.id!==el.dataset.chapter)throw Error('请先选择一个已完成的章节');
      if(narrator.chapterId===c.id)await narrator.toggle();else await narrator.start({chapterId:c.id,title:bookData.book.title+' · 第 '+c.number+' 章'});
      return;
    }
    if(action==='narration-toggle'){await narrator.toggle();return;}
    if(action==='narration-stop'){narrator.stop();return;}
    if(action==='reconnect'){await refresh();online=true;networkMessage='';requestApi.reconcile(state);paintConnection();toast('已重新连接，任务状态已更新');return;}
    if(action==='retry-submit'){el.disabled=true;try{await requestApi.retryPending();online=true;networkMessage='';await refresh();paintConnection();toast('提交状态已确认');}finally{if(el.isConnected)el.disabled=false;}return;}
    if(action==='retry-images'){el.disabled=true;try{await api(`/api/jobs/${el.dataset.id}/retry`,{requestId:requestId()});closeDialog();await refresh();toast('已提交重新选景，成功图片会保留');}finally{if(el.isConnected)el.disabled=false;}return;}
    if(action==='quick-write')return openQuickWriter();
    if(action==='restore-writing'){
      const j=await api(`/api/jobs/${el.dataset.id}`);if(j.type!=='write')throw Error('请选择写作任务');
      closeDialog();selectedBook=j.bookId;selectedChapter=null;drafts[j.bookId]=j.params.instruction;drafts['model:'+j.bookId]=j.params.model;writerModel=j.params.model;localStorage.setItem('drafts',JSON.stringify(drafts));
      await navigate('book');openQuickWriter();const form=$('#write-form');form.elements.illustrate.checked=!!j.params.illustrate;form.elements.imageCount.value=String(j.params.imageCount===2?2:1);if(Array.isArray(j.params.referenceIds))form.querySelectorAll('input[name=ref]').forEach(input=>input.checked=j.params.referenceIds.includes(input.value));openQuickWriter();toast('已取回写作要求，尚未重新发送');return;
    }
    if(action==='refresh-cpa-quota'){await loadCpaQuota(true);return;}
    if(action==='close')return closeDialog();
    if(action==='art-translate'){
      captureArtDraft();if(artDraft.translation?.status==='pending')return;
      const source=artDraft.prompt,trigger=artDraft.trigger??'丫丫';if(!source?.trim())throw Error('请先填写画面提示词');
      el.disabled=true;
      try{const job=await api('/api/jobs',{type:'translatePrompt',prompt:source,trigger,requestId:requestId()});artDraft.translation={jobId:job.id,source,trigger,status:'pending'};saveArtDraft();await refresh();}
      finally{if(el.isConnected)el.disabled=false;}return;
    }
    if(action==='art-translation-apply'){captureArtDraft();artDraft=applyTranslation(artDraft);saveArtDraft();render();return;}
    if(action==='art-translation-undo'){captureArtDraft();artDraft=undoTranslation(artDraft);saveArtDraft();render();return;}
    if(action==='art-chapter'){const c=bookData.chapters.find(c=>c.id===el.dataset.chapter);artDraft={...artDraft,bookId:c.bookId,chapterId:c.id,chapterLabel:bookData.book.title+' · 第 '+c.number+' 章'};saveArtDraft();return await navigate('art');}
    if(action==='art-detach'){captureArtDraft();delete artDraft.bookId;delete artDraft.chapterId;delete artDraft.chapterLabel;saveArtDraft();render();return;}
    if(action==='art-defaults'){const {bookId,chapterId,chapterLabel}=artDraft;artDraft={bookId,chapterId,chapterLabel};saveArtDraft();render();return;}
    if(action==='art-reuse'){const img=artData.images.find(i=>i.id===el.dataset.id);artDraft={...img.parameters};saveArtDraft();closeDialog();render();window.scrollTo(0,0);toast('已填入提示词与参数，点击后依次生成 1200、1600 两张');return;}
    if(action==='art-detail'){const img=artData.images.find(i=>i.id===el.dataset.id);return dialog(img.title,localArtDetail(img,artData));}
    if(action==='rename-book')return dialog('给故事起个名字',`<form id="rename-form"><div class="field"><label for="rename-title">小说名称</label><input id="rename-title" name="title" value="${esc(bookData.book.title)}" maxlength="100" required></div><button class="primary wide" type="submit">保存书名</button></form>`);
    if(action==='planning-history')return dialog('开篇前的构思',`<p class="small-text muted">这段对话随小说保存，写作会带上其中已确认的设定。</p><hr class="divider"><div class="chat-list">${planningHistory()||'<p>还没有构思对话。</p>'}</div>`);
    if(action==='start-writing'){
      await api(`/api/books/${selectedBook}/stage`,{stage:'writing'});
      if(bookData.planning?.length&&!drafts[selectedBook]){drafts[selectedBook]='按照构思对话中已确认的设定写第一章。';localStorage.setItem('drafts',JSON.stringify(drafts));}
      await refresh();window.scrollTo(0,0);return;
    }
    if(action==='back-planning'){await api(`/api/books/${selectedBook}/stage`,{stage:'planning'});await refresh();return;}
    if(action==='retry-plan'){
      const j=await api(`/api/jobs/${el.dataset.id}`);
      if(j.bookId!==selectedBook)return;
      drafts['plan:'+selectedBook]=j.params.message;
      if(j.params.webResearch===true){
        writerModel=googleWriter(j.model||j.params.model)?j.model||j.params.model:'gemini';drafts['model:'+selectedBook]=writerModel;delete drafts['plan-web:'+selectedBook];
      }else drafts['plan-web:'+selectedBook]=false;
      localStorage.setItem('drafts',JSON.stringify(drafts));render();$('#planning-message').focus();return;
    }
    if(action==='new-book')return castDialog();
    if(action==='choose-cast')return castDialog(bookData.book);
    if(action==='upload-character-ref'){window.NativeStudio?.pickReference(el.dataset.character);return;}
    if(action==='fork')return forkDialog(el.dataset.chapter);
    if(action==='rewrite-chapter')return rewriteDialog(el.dataset.chapter);
    if(action==='chapter-mainline'){
      el.disabled=true;
      try{
        const chapterId=el.dataset.chapter;
        await api(`/api/books/${selectedBook}/mainline`,{chapterId,versionId:el.dataset.version});
        if(narrator.chapterId===chapterId)narrator.stop();
        await refresh();rewriteDialog(chapterId);toast('已更新主线');
      }finally{el.disabled=false;}
      return;
    }
    if(action==='read-rewrite'||action==='read-original'){
      const original=action==='read-original';
      const version=original?bookData.chapters.find(c=>c.id===el.dataset.chapter):await api('/api/chapter-versions/'+encodeURIComponent(el.dataset.id));
      if(!version)return;
      const chapter=original?version:bookData.chapters.find(c=>c.id===version.chapterId);
      if(!chapter)return;
      dialog('第 '+version.number+' 章 · '+version.title,`<div class="row space-between"><span class="small-text muted">${esc(names[version.model]||version.model)}</span><div class="row"><button class="small" data-action="rewrite-chapter" data-chapter="${esc(chapter.id)}">版本列表</button>${original?'':`<button class="small" data-action="copy-rewrite" data-id="${esc(version.id)}">复制正文</button>`}${mainlineButton(chapter,original?'':version.id)}</div></div><article class="draft-reader prose">${esc(chapterBody(version))}</article>`);
      $('#dialog').classList.add('draft-dialog');
      return;
    }
    if(action==='copy-rewrite'){const version=await api('/api/chapter-versions/'+encodeURIComponent(el.dataset.id));return copy(version.text);}
    if(action==='writing-requests')return writingRequestsDialog();
    if(action==='writing-request'||action==='copy-writing-request'){
      const request=(bookData.writeRequests||[]).find(r=>r.id===el.dataset.id);
      if(!request)return toast('续写请求暂不可用');
      if(action==='copy-writing-request')return copy(request.input);
      return dialog('第 '+request.number+' 章 · 续写请求',`<p class="small-text muted">${esc(names[request.model]||request.model)} · ${date(request.created)}</p><pre>${esc(request.input||'')}</pre><div class="row"><button class="small" data-action="copy-writing-request" data-id="${esc(request.id)}">复制指令</button>${request.sha256?`<a class="small" href="/api/writing-requests/${encodeURIComponent(request.id)}/export" download>导出完整请求</a>`:'<span class="small-text muted">此旧请求只保留了续写指令</span>'}</div>`);
    }
    if(action==='archived'){showArchived=!showArchived;render();return;}
    if(action==='tasks')return dialog('任务记录','<p class="small-text muted">翻译、写作、本地生图各自排队；主 agent 与 GPT 配图共用另一队列。各队列内依次执行。</p>'+(state.jobs.length?state.jobs.map(j=>`<div class="task"><div class="row space-between"><h3>${types[j.type]} · <span data-job-status="${j.id}">${statuses[j.status]}</span></h3><button class="small" data-action="job" data-id="${j.id}">详情</button></div><p>${esc(state.books.find(b=>b.id===j.bookId)?.title||'工作室')} · ${date(j.created)}</p><p data-progress="${j.id}">${esc(jobMessage(j))}</p>${j.type==='images'?`<p class="small-text muted" data-image-summary="${j.id}">已保留 ${j.imageCount||0}/${j.imageTotal||1} 张 · 第 ${j.attemptCount||1} 次尝试</p>`:''}<p class="small-text muted" data-job-timing="${j.id}">${jobTiming(j)}</p><div class="task-actions" data-job-retry="${j.id}">${retryButton(j)}</div></div>`).join(''):'<p class="muted">还没有任务。</p>'));
    if(action==='job'){const j=await api(`/api/jobs/${el.dataset.id}`);return dialog(types[j.type],`<p class="small-text muted"><span data-job-status="${j.id}">${statuses[j.status]}</span> · ${date(j.created)}</p><p data-progress="${j.id}">${esc(jobMessage(j))}</p>${j.type==='images'?`<p data-image-summary="${j.id}">已保留 ${j.imageCount||0}/${j.imageTotal||1} 张 · 第 ${j.attemptCount||1} 次尝试</p><div class="task-actions" data-job-retry="${j.id}">${retryButton(j)}</div>`:''}<p class="small-text muted" data-job-timing="${j.id}">${jobTiming(j)}</p>${j.error?`<details><summary>原始错误信息</summary><pre>${esc(j.error)}</pre></details>`:''}${draftButton(j)}<details><summary>已收到的输出</summary><pre>${esc(j.partial||'暂无输出')}</pre></details>${j.attempts?.length?`<details><summary>此前尝试记录</summary>${j.attempts.map(a=>`<p>${date(a.started)} · ${esc(statuses[a.status])} · 已保留 ${a.completed} 张<br>${esc(jobMessage({...a,type:j.type,model:j.model||j.params?.model}))}</p>`).join('')}</details>`:''}${['running','queued'].includes(j.status)?`<button class="danger" data-action="cancel-job" data-id="${j.id}">停止任务</button>`:''}<button data-action="copy-job" data-id="${j.id}">复制输出</button>`);}
    if(action==='cancel-job'){await api(`/api/jobs/${el.dataset.id}/cancel`,{});closeDialog();await refresh();return;}
    if(action==='copy-job'){const j=await api(`/api/jobs/${el.dataset.id}`);await copy(j.partial);return;}
    if(action==='update-memory'){await submitJob({type:'memory'});return;}
    if(action==='versions'){const versions=await api('/api/memory/versions');return dialog('记忆版本历史',versions.length?versions.map(v=>`<div class="version"><button class="small" data-action="restore" data-version="${v.version}">恢复为新版本</button><h3>v${v.version} · ${date(v.updated)}</h3><p class="small-text muted">${esc(v.reason||'初始版本')}</p><details><summary class="small-text">查看内容</summary><pre>${esc(JSON.stringify({cards:v.cards,canon:v.canon||{},summaries:v.summaries},null,2))}</pre></details></div>`).join(''):'<p>尚无历史版本。每次手动更新或保存后，会保留上一版。</p>');}
    if(action==='restore'){await api('/api/memory/restore',{version:Number(el.dataset.version)});closeDialog();toast('已恢复并保存为新版本');return await refresh();}
    if(action==='illustrate')return dialog('为本章配图',`<form id="image-form"><input type="hidden" name="chapterId" value="${el.dataset.chapter}"><div class="field"><label>画面数量</label><select name="count"><option value="1">1 张</option><option value="2" ${state.settings.imageCount!==1?'selected':''}>2 张</option></select></div>${referencePicker(bookData.book)}<hr class="divider"><button class="primary wide">开始配图</button></form>`);
    if(action==='book-menu')return dialog('小说菜单',`<div class="field"><button data-action="rename-book">修改书名</button>${bookData.planning?.length?'<button data-action="planning-history">查看构思记录</button>':''}<button data-action="fork" ${bookData.chapters.length?'':'disabled'}>↳ 从章节另开故事</button>${bookData.writeRequests?.length?'<button data-action="writing-requests">续写请求</button>':''}<button data-action="import">导入已有章节</button><button data-action="checkpoint">使用最新摘要新建上下文</button><button data-action="archive">${bookData.book.archived?'移回书架':'归档小说'}</button></div><p class="small-text muted">新建上下文会使用已手动更新的摘要替代旧正文，并开始新的模型缓存；原文与旧会话仍保留。</p>`);
    if(action==='import')return dialog('导入一个章节',`<form id="import-form"><div class="field"><label>章节标题</label><input name="title" required placeholder="例如：第一章 雨后"></div><div class="field"><label>正文</label><textarea name="text" rows="12" required placeholder="粘贴已有小说正文…"></textarea></div><button class="primary wide">保存到本书</button></form>`);
    if(action==='checkpoint'){await api(`/api/books/${selectedBook}/checkpoint`,{});closeDialog();toast('已使用最新摘要创建新的上下文');return await refresh();}
    if(action==='archive'){await api(`/api/books/${selectedBook}/archive`,{archived:!bookData.book.archived});closeDialog();page='library';return await refresh();}
    if(action==='backup'){const r=await api('/api/backup',{});toast('数据库备份已保存：'+r.file);return;}
  }catch(error){showActionError(error);}
});
document.addEventListener('submit',async e=>{
  e.preventDefault();const form=e.target,fd=new FormData(form),p=Object.fromEntries(fd),button=form.querySelector('button[type=submit],button.primary');if(button)button.disabled=true;
  try {
    if(form.id==='cast-form'){
      const cast=fd.getAll('cast');
      if(p.bookId)await api(`/api/books/${p.bookId}/cast`,{cast});
      else{const b=await api('/api/books',{cast,requestId:requestId()});selectedBook=b.id;selectedChapter=null;page='book';window.scrollTo(0,0);}
      closeDialog();await refresh();return;
    }
    if(form.id==='local-image-form'){captureArtDraft();await submitJob({...artDraft,type:'localImage'});}
    if(form.id==='rename-form'){await api(`/api/books/${selectedBook}/rename`,{title:p.title});closeDialog();toast('书名已保存');await refresh();}
    if(form.id==='planning-form'){
      const bookId=selectedBook;
      await api('/api/jobs',{type:'plan',bookId,model:p.model,thinkingLevel:p.thinkingLevel,message:p.planningMessage,requestId:requestId(),...(p.webResearch?{webResearch:true}:{})});
      drafts['plan:'+bookId]='';delete drafts['plan-web:'+bookId];
      localStorage.setItem('drafts',JSON.stringify(drafts));await refresh();
    }
    if(form.id==='fork-form'){const b=await api(`/api/books/${p.bookId}/fork`,p);selectedBook=b.id;selectedChapter=null;page='book';closeDialog();toast('故事分支已创建，从下一章开始续写');await refresh();}
    if(form.id==='write-form'){await submitJob({type:'write',bookId:selectedBook,model:p.model,thinkingLevel:p.thinkingLevel,instruction:p.instruction,illustrate:!!p.illustrate,imageCount:Number(p.imageCount),...referenceParams(fd)},{close:!!quickWriter});}
    if(form.id==='rewrite-form')await submitJob({type:'rewrite',bookId:p.bookId,chapterId:p.chapterId,model:p.model,thinkingLevel:p.thinkingLevel},{close:true});
    if(form.id==='image-form'){await submitJob({type:'images',bookId:selectedBook,chapterId:p.chapterId,count:Number(p.count),...referenceParams(fd)});closeDialog();}
    if(form.id==='import-form'){await api(`/api/books/${selectedBook}/import`,p);closeDialog();toast('章节已导入');await refresh();}
    if(form.id==='memory-form'){await api('/api/memory/save',{baseVersion:renderedMemory.version,canon:Object.fromEntries(CANON_FIELDS.map(([key])=>[key,p['canon-'+key]||''])),cards:renderedMemory.cards.map((c,i)=>({...c,traits:p[`traits-${i}`],notes:p[`notes-${i}`]})),summaries:renderedMemory.summaries.map((s,i)=>({...s,summary:p[`summary-${i}`]})),conflicts:renderedMemory.conflicts});memoryDirty=false;toast('已保存为新版本');await refresh();}
    if(form.id==='settings-form'){await api('/api/settings',{mainProvider:p.mainProvider,defaultWriter:p.defaultWriter,imageCount:Number(p.imageCount),autoIllustrate:!!p.autoIllustrate});toast('偏好已保存');await refresh();}
    if(form.id==='chat-form'){await submitJob({type:'chat',message:p.message});drafts.chat='';localStorage.setItem('drafts',JSON.stringify(drafts));render();}
  }catch(error){showActionError(error);}finally{if(button)button.disabled=false;}
});
document.addEventListener('toggle',e=>{if(e.target.matches('#local-image-form details'))captureArtDraft();},true);
document.addEventListener('change',e=>{
  if(e.target.name==='ref')e.target.form.elements.manualRefs.checked=true;
  if(e.target.dataset.refCharacter){
    const input=e.target,file=input.files?.[0];
    if(file){input.disabled=true;void (async()=>{
      try{
        if(file.size>8*1024*1024)throw Error('单张参考图最多 8 MB');
        const result=await fetch('/api/character-references?character='+encodeURIComponent(input.dataset.refCharacter),{method:'POST',headers:{'X-Novel-Client':'studio','Content-Type':'application/octet-stream'},body:file});
        if(!result.ok)throw Error((await result.json()).error||'参考图上传失败');
        await refreshCharacterReferences();
      }catch(error){showActionError(error);}finally{input.disabled=false;input.value='';}
    })();}
  }
  if(e.target.id==='narration-rate')narrator.setOptions({rate:Number(e.target.value)});
  if(e.target.id==='narration-voice')narrator.setOptions({voiceId:e.target.value});
  if(e.target.id==='narration-seek')narrator.seek(Number(e.target.value));
  if(e.target.closest('#local-image-form'))captureArtDraft();
  if(e.target.id==='fork-chapter'){const c=bookData.chapters.find(x=>x.id===e.target.value);if(c)$('#fork-preview').textContent=`继承前 ${c.number} 章及配图，从第 ${c.number+1} 章另行续写。`;}
  if(e.target.id==='chapter-select')selectReaderChapter(e.target.value);
  if(e.target.id==='writer-model'||e.target.id==='rewrite-model'){
    const field=e.target.form.querySelector('[data-thinking-mode]');
    if(field)field.outerHTML=thinkingField(e.target.value,field.dataset.thinkingMode);
  }
  if(e.target.dataset.thinkingKey){
    drafts[e.target.dataset.thinkingKey]=e.target.value;
    localStorage.setItem('drafts',JSON.stringify(drafts));
  }
  if(e.target.id==='writer-model'){writerModel=e.target.value;drafts['model:'+selectedBook]=writerModel;localStorage.setItem('drafts',JSON.stringify(drafts));$('#writer-quota').innerHTML=writerModel==='cpa'&&!state.mobile?quotaSlot():'';paintPlanningWeb(writerModel);void loadCpaQuota();}
  if(e.target.id==='planning-web'){
    const key='plan-web:'+selectedBook;
    if(e.target.checked)delete drafts[key];else drafts[key]=false;
    localStorage.setItem('drafts',JSON.stringify(drafts));
    paintPlanningWeb($('#writer-model').value);
  }
});
document.addEventListener('input',e=>{
  if(e.target.closest('#local-image-form'))captureArtDraft();
  if(e.target.closest('#memory-form')&&!e.target.dataset.refCharacter)memoryDirty=true;
  if(e.target.id==='instruction'){drafts[selectedBook]=e.target.value;localStorage.setItem('drafts',JSON.stringify(drafts));}
  if(e.target.name==='planningMessage'){drafts['plan:'+selectedBook]=e.target.value;localStorage.setItem('drafts',JSON.stringify(drafts));}
  if(e.target.name==='message'){drafts.chat=e.target.value;localStorage.setItem('drafts',JSON.stringify(drafts));}
});
async function copy(text){let copied=false;if(window.NativeStudio?.copyText)copied=window.NativeStudio.copyText(String(text||''));else{if(navigator.clipboard&&window.isSecureContext)try{await navigator.clipboard.writeText(text||'');copied=true;}catch{}if(!copied){const focused=document.activeElement,area=document.createElement('textarea');area.value=text||'';area.readOnly=true;area.style.cssText='position:fixed;left:0;top:0;opacity:0';document.body.append(area);area.select();copied=document.execCommand('copy');area.remove();focused?.focus({preventScroll:true});}}if(!copied)throw Error('复制失败，请选中文字后复制');toast('已复制');}
async function poll(){if(polling||document.hidden)return;polling=true;try{
  if(state?.mobile?.revision&&online&&!pendingRender&&!activeJobs().length&&!requestApi.pending().length){
    const revision=state.mobile.revision;
    if((await api('/api/mobile/revision')).revision===revision)return;
  }
  const next=await api('/api/state');const newlyFailed=next.jobs.find(j=>['write','plan','rewrite','images'].includes(j.type)&&j.status==='failed'&&state?.jobs.some(old=>old.id===j.id&&['queued','running','cancelling'].includes(old.status)));state=next;online=true;requestApi.reconcile(state);paintConnection();if(newlyFailed)toast(types[newlyFailed.type]+'未完成：'+jobMessage(newlyFailed));const changed=stateSignature()!==signature;
  paintQuota();void loadCpaQuota();
  if(changed){signature=stateSignature();pendingRender=true;if(page==='art')artData=await api('/api/local-images');if(selectedBook&&state.books.some(b=>b.id===selectedBook))bookData=await api(`/api/books/${selectedBook}`);}
  if(page==='art'&&await settleArtTranslation())pendingRender=true;
  $$('[data-image-failures]').forEach(el=>{const chapterId=el.dataset.imageFailures,jobs=chapterId?bookData?.imageJobs||state.jobs:state.jobs,html=imageFailures(jobs,{chapterId,bookTitles:Object.fromEntries(state.books.map(b=>[b.id,b.title])),isDismissed:imageNotices.isDismissed});if(el.innerHTML!==html)el.innerHTML=html;});
  $$('[data-writer-failures]').forEach(el=>{const bookId=el.dataset.writerFailures,jobs=bookId?bookData?.writerJobs||state.jobs:state.jobs,html=writerFailures(jobs,{bookId,bookTitles:Object.fromEntries(state.books.map(b=>[b.id,b.title]))});if(el.innerHTML!==html)el.innerHTML=html;});
  if(pendingRender&&!(page==='memory'&&memoryDirty)&&!['TEXTAREA','INPUT','SELECT'].includes(document.activeElement?.tagName)&&!$('#dialog').open&&getSelection()?.isCollapsed!==false){pendingRender=false;render({keepReading:true});}
  for(const j of state.jobs){
    $$(`[data-progress="${j.id}"]`).forEach(el=>el.textContent=jobMessage(j));
    $$(`[data-job-status="${j.id}"]`).forEach(el=>el.textContent=statuses[j.status]);
    $$(`[data-job-timing="${j.id}"]`).forEach(el=>el.textContent=jobTiming(j));
    $$(`[data-image-summary="${j.id}"]`).forEach(el=>el.textContent=`已保留 ${j.imageCount||0}/${j.imageTotal||1} 张 · 第 ${j.attemptCount||1} 次尝试`);
    $$(`[data-job-retry="${j.id}"]`).forEach(el=>{const html=retryButton(j);if(el.innerHTML!==html)el.innerHTML=html;});
  }
  const target=$('#live-text'),live=activeJobs().find(j=>j.id===target?.dataset.liveJob);
  if(live){
    const full=await api(`/api/jobs/${live.id}`);
    if(typeof full.partial==='string'&&full.partial){
      rememberLiveText(live.id,full.partial);
      // Navigation may have replaced the reader while the request was in flight.
      if(target.isConnected&&target.dataset.liveJob===live.id){
        if(live.type==='plan')updatePlanningMarkdown(target,full.partial);
        else appendStreamText(target,live.type==='write'?visibleChapterText(full.partial):full.partial);
      }
    }
  }
  if($('#connection-status'))$('#connection-status').textContent='电脑服务在线';
}catch{online=false;if($('#connection-status'))$('#connection-status').textContent='连接中断，正在重连';}finally{polling=false;}}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)poll();});
try{await refresh();if('serviceWorker'in navigator&&window.isSecureContext)navigator.serviceWorker.register('/sw.js').catch(()=>{});}catch(e){$('#app').innerHTML=`<div class="error-screen"><h2>暂时无法连接工作室</h2><p>${esc(e.message)}</p><p>请确认电脑服务正在运行，并连接 Tailscale。</p><button data-action="reload">重试</button></div>`;document.querySelector('button').onclick=()=>location.reload();}
setInterval(poll,2000);
function displayChapter(chapter){
  const chosen=chapter?.mainVersion;
  if(!chosen)return chapter;
  const saved=(bookData.chapterVersions||[]).find(v=>v.id===chosen.id);
  return {...chapter,...chosen,id:chapter.id,bodyTitle:undefined,usage:saved?.usage,elapsedMs:saved?.elapsedMs,cost:saved?.cost};
}
