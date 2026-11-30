import {selectReferences} from './reference-images.mjs';

// Older jobs saved their current prompt and chapter images, but not the scene plan.
// Recover only images corroborated by their completed charge and time window.
export function recoverImages(job,chapter,ledger,catalog){
  if(!chapter)throw Error('原章节已不存在，无法重试配图');
  if(job.imagePlan){
    const images=[...(job.result?.images||[]),...chapter.images.filter(i=>i.jobId===job.id)];
    return {plan:structuredClone(job.imagePlan),images:[...new Map(images.map(i=>[i.id,i])).values()]};
  }
  const charges=ledger.filter(l=>l.jobId===job.id&&l.model==='subscription'&&l.kind==='image');
  const completed=charges.filter(l=>l.status==='done').length;
  const images=chapter.images.filter(i=>i.jobId===job.id||(!i.jobId&&!i.checkpoint&&i.model==='subscription'&&Date.parse(i.created)>=Date.parse(job.started||job.created)&&Date.parse(i.created)<=Date.parse(job.ended||new Date().toISOString()))).sort((a,b)=>a.created.localeCompare(b.created));
  if(images.length!==completed)throw Error('历史任务的图片记录无法准确对应，已保留现有图片；请查看任务详情后从章节重新选择画面');
  const total=Math.min(2,Math.max(completed,Number(job.progress?.match(/订阅生图\s*·\s*\d+\/(\d+)/)?.[1])||Number(job.params.count)||1));
  const referenceNames=images[0]?.references||selectReferences(catalog,job.params.referenceIds).map(r=>r.name);
  const scenes=images.map((img,index)=>({index,title:img.title,prompt:img.prompt,scenePrompt:img.scenePrompt||img.prompt}));
  // Recover the failed prompt as history so a manual retry can exclude that scene.
  if(charges.some(l=>l.status!=='done')&&job.partial?.trim()&&scenes.length<total){
    scenes.push({index:scenes.length,title:`章节配图 ${scenes.length+1}`,prompt:job.partial,scenePrompt:job.partial});
  }
  return {plan:{version:1,total,referenceNames,scenes,recovered:true},images:images.map((img,index)=>({...img,sceneIndex:index,jobId:job.id}))};
}

export function resolveImageReferences(plan,catalog){
  return plan.referenceNames.map(name=>{const ref=catalog.find(r=>r.name===name);if(!ref)throw Error(`原参考图 ${name} 已不存在，请恢复该文件后重试`);return ref;});
}
