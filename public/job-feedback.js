const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function jobMessage(j){
  if(!j.error)return j.progress||'';
  const error=String(j.error),image=j.type==='images',model=j.model||j.params?.model;
  const source=image?'GPT 生图':model==='gemini'||model?.startsWith('gemini-')?'Google Gemini':({claude:'OpenRouter',cpa:'本机 CPA',ds:'DeepSeek'}[model]||'模型服务');
  if(model==='cpa'&&['plan','write'].includes(j.type)&&/context[_ -](?:length|window)|prompt (?:is )?too long|input token count exceeds/i.test(error))return 'Opus 的输入超过上游上下文限制。可以更新角色卡与摘要，再从小说菜单新建上下文。';
  if(/violation of (?:provider )?terms of service/i.test(error))return `${source} 以“供应商使用条款限制”为由拒绝了本次请求（HTTP 403）。上游未返回具体限制原因，请查看原始错误或联系服务方。`;
  if(/moderation_blocked|safety_violations|rejected by the safety system/i.test(error))return image?'GPT 因内容审核拒绝了这张图片请求。可以改选本章其他普通日常场景重新生成，已成功的图片会保留。':`${source} 因内容审核拒绝了本次请求，已有内容和原始要求仍保留。`;
  if(/HTTP 401/.test(error))return image?'GPT 生图身份验证失败（HTTP 401），请检查订阅登录状态。':`${source} 身份验证失败（HTTP 401），请检查对应服务的 API 密钥。`;
  if(/HTTP 403/.test(error))return `${source} 拒绝访问（HTTP 403），请检查模型访问权限或上游策略限制；具体信息见原始错误。`;
  if(/HTTP 402/.test(error))return `${source} 提示余额或额度不足（HTTP 402），请检查对应账户。`;
  if(/HTTP 429/.test(error))return `${source} 限流或额度暂时不足，请稍后重试。`;
  if(/HTTP 5\d\d/.test(error))return `${source} 暂时不可用，可以稍后重试；已有结果仍保留。`;
  if(/fetch failed|failed to fetch|networkerror|load failed/i.test(error))return '连接模型服务失败，请稍后重试；已有结果仍保留。';
  if(/timeout|timed out|超时/i.test(error))return '模型请求超时，已有结果仍保留，可以重试未完成的部分。';
  return error;
}
export function writerFailures(jobs,{bookId,bookTitles={}}={}){
  const latest=new Map();
  for(const j of [...(jobs||[])].sort((a,b)=>String(b.created||'').localeCompare(String(a.created||''))))if(j.type==='write'&&!latest.has(j.bookId))latest.set(j.bookId,j);
  return [...latest.values()].filter(j=>(!bookId||j.bookId===bookId)&&['failed','interrupted','cancelled'].includes(j.status)).map(j=>`<section class="warning writer-job-failure" role="alert"><strong>${j.chapterNumber?'第 '+esc(j.chapterNumber)+' 章':'章节'}写作未完成</strong><p class="small-text">${esc(bookTitles[j.bookId]||'')}</p><p>${esc(jobMessage(j))}</p><p class="small-text">${hasWritingDraft(j)?'已收到的正文已保留，可直接阅读或导出。':'原写作要求仍保留。'}不会自动重新发送。</p><div class="row">${draftButton(j)}<button class="small" data-action="restore-writing" data-id="${esc(j.id)}">取回写作要求</button><button class="small subtle" data-action="job" data-id="${esc(j.id)}">查看详情</button></div></section>`).join('');
}
export function hasWritingDraft(j){return j.type==='write'&&['failed','interrupted','cancelled'].includes(j.status)&&!!String(j.partial||j.preview||'').trim();}
export function draftButton(j){return hasWritingDraft(j)?`<button class="small primary" data-action="read-draft" data-id="${esc(j.id)}">阅读中断稿</button>`:'';}
export function retryButton(j){
  if(!j.retryable)return '';
  const left=Math.max(0,(j.imageTotal||1)-(j.imageCount||0));
  return `<button class="small primary" data-action="retry-images" data-id="${esc(j.id)}" title="${left?'保留成功图片，重新选景补齐剩余 '+left+' 张':'恢复已完成结果，不再生图'}">${left?'换个场景重试':'恢复任务状态'}</button>`;
}
export const imageNoticeKey=j=>JSON.stringify([j.id,Number(j.attemptCount)||1]);
export function createImageNoticeDismissals(storage){
  const key='novel-dismissed-image-notices';let saved=[];try{saved=JSON.parse(storage?.getItem(key)||'[]');}catch{}
  const hidden=new Set(Array.isArray(saved)?saved.filter(value=>typeof value==='string'):[]);
  return {isDismissed:j=>hidden.has(imageNoticeKey(j)),dismiss:notice=>{hidden.add(notice);try{storage?.setItem(key,JSON.stringify([...hidden]));}catch{}}};
}
export function imageFailures(jobs,{chapterId,bookTitles={},isDismissed=()=>false}={}){
  const latest=new Map();
  for(const j of jobs||[])if(j.type==='images'&&!latest.has(j.chapterId))latest.set(j.chapterId,j);
  return [...latest.values()].filter(j=>(!chapterId||j.chapterId===chapterId)&&['failed','interrupted','cancelled'].includes(j.status)&&!isDismissed(j)).map(j=>`<section class="warning image-job-failure" role="alert" data-image-notice="${esc(imageNoticeKey(j))}"><button class="notice-dismiss" data-action="dismiss-image-notice" data-notice="${esc(imageNoticeKey(j))}" aria-label="关闭配图未完成提醒" title="关闭提醒">×</button><strong>章节配图未完成 · 已保留 ${j.imageCount||0}/${j.imageTotal||1} 张</strong><p class="small-text">${esc(bookTitles[j.bookId]||'')}${j.chapterNumber?' · 第 '+j.chapterNumber+' 章':''}</p><p>${esc(jobMessage(j))}</p>${j.retryError?`<p>${esc(j.retryError)}</p>`:''}<div class="row">${retryButton(j)}<button class="small subtle" data-action="job" data-id="${esc(j.id)}">查看详情</button></div></section>`).join('');
}
