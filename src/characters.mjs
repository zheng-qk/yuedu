import {createHash,randomUUID} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import path from 'node:path';

export const LEGACY_CAST=['丫丫','邦邦','苏颖'];
export const DRACONIA={name:'德拉科妮娅马尔福',fullName:'德拉科妮娅马尔福',
  traits:'斯莱特林的马尔福家族继承人，骄傲、自持、敏锐。习惯用冷淡和带刺的措辞保护自己，对在意的人常以克制的行动表达关心。',
  notes:'人物基调参考 Foyege《在另一个宇宙》的 Draconia Malfoy。家族期待与自己的选择之间有张力。与其他人物的关系、年代和世界线由本书设定决定。'};
export const CHARACTER_NAMES=[...LEGACY_CAST,DRACONIA.name];
export const MAX_REFERENCE_BYTES=8*1024*1024;
export const validReferenceName=name=>/^[a-f0-9-]+\.(png|jpg|webp)$/.test(name);

export function withDraconia(cards){return cards.some(c=>c.name===DRACONIA.name)?cards:[...cards,DRACONIA];}
export function castFor(book){return book.cast??LEGACY_CAST;}
export function castFingerprint(book){return book.cast?createHash('sha256').update(JSON.stringify([...book.cast].sort())).digest('hex').slice(0,20):'';}
export function validateCast(names,cards){
  if(!Array.isArray(names)||new Set(names).size!==names.length||names.some(name=>!cards.some(c=>c.name===name)))throw Error('主要人物选择无效，请重新勾选');
  return [...names];
}
export function cardsFor(book,memory){return memory.cards.filter(card=>castFor(book).includes(card.name));}
export function uploadedNames(memory){return Object.keys(memory?.characterRefs||{});}
export function referenceExtension(bytes){
  if(bytes.length>=24&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&bytes.toString('ascii',12,16)==='IHDR')return 'png';
  if(bytes.length>=4&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'jpg';
  if(bytes.length>=16&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'&&['VP8 ','VP8L','VP8X'].includes(bytes.toString('ascii',12,16)))return 'webp';
  throw Error('请选择 JPG、PNG 或 WebP 图片');
}
export function addCharacterReference(store,directory,character,bytes){
  if(bytes.length>MAX_REFERENCE_BYTES)throw Error('单张参考图最多 8 MB');
  const extension=referenceExtension(bytes),memory=store.get('memory','current');
  if(!memory.cards.some(c=>c.name===character))throw Error('角色卡不存在');
  const filename=`${randomUUID()}.${extension}`;
  writeFileSync(path.join(directory,'images',filename),bytes,{flag:'wx'});
  store.put('memory',{...memory,characterRefs:{...memory.characterRefs,[filename]:character}});
  return filename;
}
