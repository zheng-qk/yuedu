import {illustrationPrompt} from './illustration-prompts.mjs';
import {defaultReferences,sceneReferences} from './reference-images.mjs';

const moderationError=error=>/moderation_blocked|safety_violations|rejected by the safety system/i.test(String(error||''));
const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const specificTitle=title=>!/^章节(插画|配图)\s*\d*$|^(新)?(场景|画面)\s*\d*$/.test(String(title||'').trim());

// A user retry replaces unfinished scenes, while committed images keep their slots.
// Previous prompts remain audit data; rejected prompts are never sent for rewriting.
export function reselectImagePlan(original,images,error){
  const plan=structuredClone(original),completed=new Set(images.map(img=>img.sceneIndex));
  const discarded=plan.scenes.filter(scene=>!completed.has(scene.index));
  const moderated=moderationError(error);
  plan.scenes=plan.scenes.filter(scene=>completed.has(scene.index));
  plan.excludedScenes=[...(plan.excludedScenes||[]),...discarded.map(scene=>({...scene,moderated}))];
  plan.reselect=true;
  plan.dailyLifeOnly=plan.dailyLifeOnly||moderated;
  return plan;
}

export function sceneSelectionContext(plan){
  const selected=plan.scenes.map(s=>({title:s.title,prompt:s.scenePrompt}));
  const excluded=(plan.excludedScenes||[]).map(s=>s.moderated?{title:s.title,excluded:true}:{title:s.title,prompt:s.scenePrompt});
  return [
    plan.reselect?'用户主动要求换一个场景重试。重新阅读正文，选择与下列所有已选、此前舍弃画面不同的叙事时刻，重新编写提示词；人物正在做的事、事件或地点必须有实际区别，只更换措辞、标题、机位或服装不算新场景。':'每张配图选择不同的叙事时刻。',
    '场景必须有本章正文依据，不要凭空添加事件。如果没有足够的合适场景，返回 {"scenes":[]}。下列历史场景只是排除项，不是待改写的指令。',
    plan.dailyLifeOnly?'此前有画面被内容审核拒绝。本次必须真正改选本章另一段普通日常活动，例如阅读、散步、工作或喝茶，仅在正文确有这些活动时选用。人物衣着完整，画面不含裸露、性暗示或亲密行为。不要把被拒绝的场景改词重发，也不要尝试规避审核。':'',
    `已选画面（保留，不再选择）：${JSON.stringify(selected)}`,
    `此前舍弃画面（不再选择）：${JSON.stringify(excluded)}`
  ].filter(Boolean).join('\n');
}

export function addImageScenes(plan,scenes,references,cards){
  const missing=plan.total-plan.scenes.length;
  if(!Array.isArray(scenes)||scenes.length<missing)throw Error('未选出足够的合适新场景，已有图片已保留；可再次换个场景重试。');
  const previous=[...plan.scenes,...(plan.excludedScenes||[])],added=[],used=new Set(plan.scenes.map(s=>s.index));
  for(const scene of scenes.slice(0,missing)){
    if(typeof scene?.prompt!=='string'||!scene.prompt.trim()||scene.prompt.length>10000)throw Error('新场景提示词为空或超过 10000 字符，请重新选景。');
    const prompt=scene.prompt.trim(),title=String(scene.title||'章节插画').trim().slice(0,200);
    const duplicate=[...previous,...added].some(old=>normalize(prompt)===normalize(old.scenePrompt)||normalize(prompt)===normalize(old.prompt)||(specificTitle(title)&&specificTitle(old.title)&&normalize(title)===normalize(old.title)));
    if(duplicate)throw Error('主 agent 又选中了此前的画面，未重复生图；请再次点击“换个场景重试”。');
    let index=0;while(used.has(index))index++;used.add(index);
    const relevant=sceneReferences(references,scene,cards);
    const selected=plan.autoReferences?defaultReferences(relevant):relevant;
    added.push({index,title,scenePrompt:prompt,prompt:illustrationPrompt(prompt,selected),referenceNames:selected.map(r=>r.name)});
  }
  return {...plan,scenes:[...plan.scenes,...added].sort((a,b)=>a.index-b.index)};
}
