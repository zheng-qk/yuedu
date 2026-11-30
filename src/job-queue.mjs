// One slot per resource: long image work must not block short translations.
// Pi sessions share the manager slot; the two local checkpoints share one GPU slot.
export const LANES={writer:'小说写作',manager:'主 agent / GPT 配图',local:'本地 GPU 生图',translation:'提示词翻译'};
export function jobLane(type){
  if(type==='translatePrompt')return 'translation';
  if(type==='localImage')return 'local';
  if(type==='write'||type==='plan'||type==='rewrite')return 'writer';
  return 'manager';
}
export function queuedJobs(jobs){
  return jobs.filter(j=>j.status==='queued').sort((a,b)=>String(a.queuedAt||a.created||'').localeCompare(String(b.queuedAt||b.created||''))||(a.queueSequence||0)-(b.queueSequence||0)||a.id.localeCompare(b.id));
}
export function queueView(job,jobs){
  if(!job||!['queued','running','cancelling'].includes(job.status))return job;
  const lane=jobLane(job.type),label=LANES[lane];
  if(job.status!=='queued')return {...job,queue:{lane,label,ahead:0}};
  const waiting=queuedJobs(jobs).filter(j=>jobLane(j.type)===lane);
  const active=jobs.filter(j=>['running','cancelling'].includes(j.status)&&jobLane(j.type)===lane).length;
  const ahead=active+Math.max(0,waiting.findIndex(j=>j.id===job.id));
  return {...job,queue:{lane,label,ahead},progress:`${label}排队中 · ${ahead?'前面 '+ahead+' 个任务':'即将开始'}`};
}
