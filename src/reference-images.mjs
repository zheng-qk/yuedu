import {existsSync} from 'node:fs';
import path from 'node:path';
import {castFor,validReferenceName} from './characters.mjs';
import {fileURLToPath} from 'node:url';

export const MAX_REFERENCES=5;
const originals=['yaya1.jpg','yaya2.jpg','yaya3.jpg','yaya4.jpg','bangbang-portrait.jpg','yaya-portrait.jpg','yb.jpg'];
export const PREFERRED=['bangbang-portrait.jpg','yaya-portrait.jpg',...originals.slice(0,4)];
export function bundledReferences(directory){
  const portraits=fileURLToPath(new URL('../data/reference-portraits/',import.meta.url));
  return originals.map((name,index)=>{
    const legacy=name==='yb.jpg',character=index===4?'邦邦':'丫丫';
    return {id:String(index),name,path:path.join(name.endsWith('-portrait.jpg')?portraits:directory,name),mime:'image/jpeg',
      characters:legacy?['邦邦','丫丫']:[character],character:legacy?'丫丫与邦邦':character,
      description:legacy?'合照左侧是邦邦，右侧是丫丫。':character+'的外貌参考图。',...(legacy?{legacy:true}:{})};
  }).filter(r=>existsSync(r.path));
}
export function characterReferences(memory,bundled,directory){
  return [...bundled,...Object.entries(memory?.characterRefs||{}).filter(([name])=>validReferenceName(name)).map(([name,character])=>({id:name,name,character,characters:[character],description:character+'的外貌参考图。',
    path:path.join(directory,'images',name),mime:name.endsWith('.jpg')?'image/jpeg':name.endsWith('.webp')?'image/webp':'image/png',uploaded:true}))];
}
export function referencesFor(refs,book){return refs.filter(r=>!r.legacy&&(!r.characters||r.characters.some(name=>castFor(book).includes(name))));}
export function defaultReferences(refs){
  refs=refs.filter(r=>!r.legacy);
  const preferred=PREFERRED.flatMap(name=>refs.filter(r=>r.name.toLowerCase()===name));
  if(refs.length<=MAX_REFERENCES)return [...preferred,...refs.filter(r=>!preferred.includes(r))];
  const ranked=[...refs.filter(r=>r.uploaded).reverse(),...preferred,...refs.filter(r=>!r.uploaded&&!preferred.includes(r))];
  const main=new Set(ranked.flatMap(r=>r.characters||[]).map(name=>ranked.find(r=>r.characters?.includes(name))));
  return [...new Set([...main,...ranked])].slice(0,MAX_REFERENCES);
}
export function selectReferences(refs,ids){
  if(ids===undefined)return defaultReferences(refs);
  if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'))throw Error('参考图选择格式无效');
  if(ids.length>MAX_REFERENCES)throw Error('每张画面最多选择 5 张参考图');
  if(new Set(ids).size!==ids.length||ids.some(id=>!refs.some(r=>r.id===id)))throw Error('参考图已变化，请刷新页面后重新选择');
  return refs.filter(r=>ids.includes(r.id));
}
export function sceneReferences(refs,scene,cards){
  if(!Array.isArray(scene.characters)&&!cards)return refs;
  const names=new Set(Array.isArray(scene.characters)?scene.characters:[]);
  if(!Array.isArray(scene.characters))for(const card of cards)if(scene.prompt.includes(card.name)||card.fullName&&scene.prompt.includes(card.fullName))names.add(card.name);
  return refs.filter(r=>r.characters?.some(name=>names.has(name)));
}
