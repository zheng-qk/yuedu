// Keep late replies from overwriting edits made while DeepSeek was working.
export function receiveTranslation(draft,job){
  const t=draft.translation;
  if(!t||t.status!=='pending'||t.jobId!==job.id||['queued','running','cancelling'].includes(job.status))return draft;
  if(job.status!=='done'||!job.result?.prompt)return {...draft,translation:{...t,status:'failed',error:job.error||'翻译未完成，原文已保留'}};
  const unchanged=draft.prompt===t.source&&(draft.trigger??'丫丫')===t.trigger;
  return {...draft,...(unchanged?{prompt:job.result.prompt}:{}),translation:{...t,status:unchanged?'applied':'ready',result:job.result.prompt}};
}
export function applyTranslation(draft){
  if(!draft.translation?.result)return draft;
  return {...draft,prompt:draft.translation.result,translation:{...draft.translation,status:'applied'}};
}
export function undoTranslation(draft){
  if(!draft.translation)return draft;
  return {...draft,prompt:draft.translation.source,translation:{...draft.translation,status:'restored'}};
}
