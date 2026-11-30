import {createHash} from 'node:crypto';
import {recoverRows,conflictEvidence} from './sync-text-recovery.mjs';
import {effectiveChapter} from './chapter-mainline.mjs';
import {CHARACTER_NAMES,DRACONIA,validReferenceName} from './characters.mjs';

export const SYNC_KINDS=new Set(['book','chapter','planning','memory','ledger','chat','sync-conflict']);
export const stable=value=>value===undefined?'undefined':Array.isArray(value)?'['+value.map(stable).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stable(value[k])).join(',')+'}':JSON.stringify(value);
export const digest=value=>createHash('sha256').update(stable(value)).digest('hex');
const equal=(a,b)=>stable(a)===stable(b),clone=v=>v===undefined?undefined:structuredClone(v);
export const key=row=>row.kind+':'+row.id;
export function sharedRows(rows){return rows.filter(r=>SYNC_KINDS.has(r.kind)&&(r.kind!=='memory'||r.id==='current')).map(r=>{const row={...r,value:typeof r.value==='string'?JSON.parse(r.value):clone(r.value)};if(row.kind==='book')delete row.value.syncRevision;return row;});}
export function validateRows(rows){
  if(!Array.isArray(rows)||rows.length>50000)throw Error('同步记录数量无效');const keys=new Set();
  for(const r of rows){
    if(!r||!SYNC_KINDS.has(r.kind)||typeof r.id!=='string'||!r.id.match(/^[A-Za-z0-9:_-]{1,160}$/)||!r.value||r.value.id!==r.id||keys.has(key(r)))throw Error('同步记录无效或重复');
    keys.add(key(r));
    if(r.kind==='book'&&r.value.cast!==undefined){
      const names=r.value.cast;
      if(!Array.isArray(names)||new Set(names).size!==names.length||names.some(name=>!CHARACTER_NAMES.includes(name)))throw Error('同步主要人物格式不正确');
    }
    if(r.kind==='memory'&&r.value.characterRefs!==undefined){
      const refs=r.value.characterRefs;
      if(!refs||typeof refs!=='object'||Array.isArray(refs)||Object.entries(refs).some(([name,character])=>!validReferenceName(name)||!CHARACTER_NAMES.includes(character)))throw Error('同步角色参考图格式不正确');
    }
    if(r.kind==='chat'&&r.value.images!==undefined){
      if(!Array.isArray(r.value.images)||r.value.images.some(img=>!img||!validReferenceName(img.filename)))throw Error('同步对话图片格式不正确');
    }
    if(r.kind!=='chapter')continue;
    const {text,number,images,mainVersion}=r.value;
    if(typeof text!=='string'||!Number.isInteger(number)||number<1||!Array.isArray(images))throw Error('同步章节格式不正确');
    if(mainVersion!=null&&(typeof mainVersion.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(mainVersion.id)||typeof mainVersion.title!=='string'||typeof mainVersion.text!=='string'||!mainVersion.text.trim()||typeof mainVersion.model!=='string'||!Array.isArray(mainVersion.nextOptions)))throw Error('同步主线版本格式不正确');
    for(const img of images)if(!/^[a-f0-9-]+\.(png|jpg|webp)$/.test(img.filename))throw Error('同步图片文件名无效');
  }
}
const ordered=(rows,bookId)=>rows.filter(r=>r.kind==='chapter'&&r.value.bookId===bookId).sort((a,b)=>a.value.number-b.value.number);
const makeRow=(kind,value,updated)=>({kind,id:value.id,value,updated});

/** Three-way union. Phone wins overlapping edits; the audit and pre-merge snapshot retain both originals. */
export function mergeLibrary({desktop,phone,base=[],deviceId='phone',now=new Date().toISOString(),conflictPolicy='phone'}){
  desktop=sharedRows(desktop);phone=sharedRows(phone);base=sharedRows(base);validateRows(desktop);validateRows(phone);validateRows(base);
  const originals=[...desktop,...phone,...base,...conflictEvidence([...desktop,...phone,...base])];desktop=recoverRows(desktop,originals);phone=recoverRows(phone,originals);base=recoverRows(base,originals);
  const branchNotes=[],conflicts=[],phoneWins=conflictPolicy==='phone';const dmap=new Map(desktop.map(r=>[key(r),r]));
  const pending=[...desktop,...phone].filter(r=>r.kind==='sync-conflict'&&r.value.status==='open'&&r.value.recordKind!=='sync-conflict').map(r=>r.value);
  // A previous sync response may have been lost. Keep subsequent offline continuation on its existing branch.
  for(const branch of desktop.filter(r=>r.kind==='book'&&r.value.syncFork?.deviceId===deviceId)){
    const f=branch.value.syncFork,ids=new Set(f.phoneChapterIds);const matches=phone.filter(r=>r.kind==='chapter'&&r.value.bookId===f.originalBookId&&ids.has(r.id));
    if(!matches.length)continue;
    for(const r of phone)if(r.kind==='chapter'&&r.value.bookId===f.originalBookId&&r.value.number>=f.fromNumber&&!desktop.some(d=>d.kind==='chapter'&&d.id===r.id&&d.value.bookId===f.originalBookId))r.value.bookId=branch.id;
    if(!phone.some(r=>r.kind==='book'&&r.id===branch.id))phone.push(clone(branch));
  }
  for(const remoteBook of desktop.filter(r=>r.kind==='book')){
    const localBook=phone.find(r=>r.kind==='book'&&r.id===remoteBook.id);if(!localBook)continue;
    const dc=ordered(desktop,remoteBook.id),pc=ordered(phone,remoteBook.id);
    const collision=pc.find(p=>dc.some(d=>d.value.number===p.value.number&&d.id!==p.id));if(!collision)continue;
    const from=collision.value.number,localTail=pc.filter(r=>r.value.number>=from&&!dc.some(d=>d.id===r.id));if(!localTail.length)continue;
    const branchId='sync-branch-'+digest([remoteBook.id,deviceId,from,localTail.map(r=>r.id)]).slice(0,24);
    const branch={...clone(localBook.value),id:branchId,title:localBook.value.title+' · 手机分支',epoch:'sync-'+digest(branchId).slice(0,24),contextStartChapterIds:[],created:now,archived:false,
      fork:{bookId:remoteBook.id,chapterId:pc.find(r=>r.value.number===from-1)?.id||null,chapterNumber:from-1,title:remoteBook.value.title,rootBookId:remoteBook.value.fork?.rootBookId||remoteBook.id,direction:'两端离线续写产生不同情节，完整保留手机一侧故事。'},
      syncFork:{deviceId,originalBookId:remoteBook.id,fromNumber:from,phoneChapterIds:localTail.map(r=>r.id)}};
    phone.push(makeRow('book',branch,now));
    for(const c of pc){if(c.value.number>=from){if(localTail.some(t=>t.id===c.id))c.value.bookId=branchId;continue;}const inherited={...clone(effectiveChapter(c.value)),id:'sync-chapter-'+digest([branchId,c.id]).slice(0,24),bookId:branchId,inheritedFrom:{bookId:remoteBook.id,chapterId:c.id}};for(const prop of ['jobId','usage','cost','elapsedMs','mainVersion'])delete inherited[prop];phone.push(makeRow('chapter',inherited,now));}
    for(const p of phone.filter(r=>r.kind==='planning'&&r.value.bookId===remoteBook.id&&!r.value.webResearch)){const copy={...clone(p.value),id:'sync-plan-'+digest([branchId,p.id]).slice(0,24),bookId:branchId,inheritedFrom:{bookId:remoteBook.id,planningId:p.id}};for(const prop of ['jobId','usage','cost','elapsedMs'])delete copy[prop];phone.push(makeRow('planning',copy,now));}
    const jobs=new Set(localTail.map(r=>r.value.jobId));for(const row of phone)if(row.kind==='ledger'&&jobs.has(row.value.jobId)&&!dmap.has(key(row)))row.value.bookId=branchId;
    const m=phone.find(r=>r.kind==='memory'&&r.id==='current');if(m){const summary=m.value.summaries?.find(s=>s.bookId===remoteBook.id);if(summary)m.value.summaries.push({...clone(summary),bookId:branchId});for(const source of m.value.sources||[])if(localTail.some(c=>c.id===source.chapterId))source.bookId=branchId;}
    // Discard neither provider's history, but start a fresh active prefix after divergent continuation.
    remoteBook.value.epoch='sync-'+digest([remoteBook.id,branchId]).slice(0,24);remoteBook.value.contextStartChapterIds=[];localBook.value.epoch=remoteBook.value.epoch;localBook.value.contextStartChapterIds=[];
    branchNotes.push({bookId:remoteBook.id,branchId,fromNumber:from,title:branch.title});
  }
  const dm=new Map(desktop.map(r=>[key(r),r])),pm=new Map(phone.map(r=>[key(r),r])),bm=new Map(base.map(r=>[key(r),r]));
  function mergeValue(d,p,b,record,path=[]){
    if(equal(d,p))return clone(d);if(p===undefined)return clone(d);if(d===undefined)return clone(p);if(equal(p,b))return clone(d);if(equal(d,b))return clone(p);
    const atomicSelection=path.length===1&&(record.kind==='chapter'&&path[0]==='mainVersion'||record.kind==='book'&&path[0]==='cast');
    if(!atomicSelection&&Array.isArray(d)&&Array.isArray(p)){
      const all=[...d,...p,...(Array.isArray(b)?b:[])];const field=['id','name','bookId','chapterId'].find(f=>all.length&&all.every(v=>v&&typeof v==='object'&&!Array.isArray(v)&&typeof v[f]==='string')&&new Set(d.map(v=>v[f])).size===d.length&&new Set(p.map(v=>v[f])).size===p.length);
      if(field){const result=[];for(const id of new Set([...d,...p].map(v=>v[field])))result.push(mergeValue(d.find(v=>v[field]===id),p.find(v=>v[field]===id),Array.isArray(b)?b.find(v=>v[field]===id):undefined,record,[...path,'@'+field+':'+id]));return result;}
      if(!phoneWins)return [...new Map([...d,...p].map(v=>[stable(v),clone(v)])).values()];
    }
    if(!atomicSelection&&d&&p&&typeof d==='object'&&typeof p==='object'&&!Array.isArray(d)&&!Array.isArray(p)){const result={};for(const prop of new Set([...Object.keys(d),...Object.keys(p)])){if(['updated','lastRequestAt'].includes(prop)){result[prop]=[d[prop],p[prop]].filter(v=>v!==undefined).sort().at(-1);continue;}if(record.kind==='memory'&&prop==='version'){result[prop]=Math.max(d[prop]||0,p[prop]||0);continue;}result[prop]=mergeValue(d[prop],p[prop],b?.[prop],record,[...path,prop]);}return result;}
    const id='sync-conflict-'+digest([record.kind,record.id,path,b,d,p]).slice(0,32);conflicts.push(makeRow('sync-conflict',{id,recordKind:record.kind,recordId:record.id,path,baseValue:clone(b)??null,desktopValue:clone(d),phoneValue:clone(p),created:now,status:phoneWins?'resolved':'open',...(phoneWins?{choice:'phone',resolved:now,policy:'phone-current'}:{}),description:`${record.kind} ${path.join(' / ')} 在两端都有修改`},now));return clone(phoneWins?p:d);
  }
  const merged=[];
  for(const k of new Set([...dm.keys(),...pm.keys()])){
    const d=dm.get(k),p=pm.get(k),b=bm.get(k),r=d||p;
    // Conflict records are an audit, not editable story content. Never make conflicts of conflicts.
    if(r.kind==='sync-conflict'){
      const kept=clone(d?.value.status==='resolved'?d:p?.value.status==='resolved'?p:d||p);
      if(phoneWins&&kept.value.status==='open'){Object.assign(kept.value,{status:'resolved',choice:'phone',resolved:now,policy:'phone-current'});kept.updated=now;}
      merged.push(kept);continue;
    }
    if(r.kind==='memory'&&d&&p?.value.version===0&&!p.value.cards?.some(c=>(c.traits||c.notes)&&!(c.name===DRACONIA.name&&c.traits===DRACONIA.traits&&c.notes===DRACONIA.notes))&&!Object.values(p.value.canon||{}).some(Boolean)&&!p.value.summaries?.length){
      const refs=mergeValue(d.value.characterRefs,p.value.characterRefs,b?.value.characterRefs,r,['characterRefs']);
      merged.push(refs===undefined?clone(d):makeRow('memory',{...d.value,characterRefs:refs},d.updated));continue;
    }
    let value=mergeValue(d?.value,p?.value,b?.value,r);
    // An old unresolved target may have changed again. Use the current phone payload, never its stale conflict snapshot.
    if(phoneWins&&p)for(const conflict of pending)if(conflict.recordKind===r.kind&&conflict.recordId===r.id&&Array.isArray(conflict.path)){
      const current=atPath(p.value,conflict.path);if(current!==undefined)value=replacePath(value,conflict.path,current);
    }
    if(r.kind==='memory'&&d&&p&&!equal(value,d.value)&&!equal(value,p.value))value={...value,version:Math.max(d.value.version||0,p.value.version||0)+1,updated:now,reason:'合并电脑与手机记忆'};
    merged.push(makeRow(r.kind,value,equal(value,d?.value)?d.updated:equal(value,p?.value)?p.updated:now));
  }
  const keys=new Set(merged.map(key));for(const conflict of conflicts)if(!keys.has(key(conflict))){merged.push(conflict);keys.add(key(conflict));}
  const books=new Set(merged.filter(r=>r.kind==='book').map(r=>r.id));for(const row of merged)if(['chapter','planning'].includes(row.kind)&&!books.has(row.value.bookId))throw Error('合并出现无法归属的章节或构思，未写入');
  const positions=new Set();for(const row of merged.filter(r=>r.kind==='chapter')){const position=row.value.bookId+':'+row.value.number;if(positions.has(position))throw Error('章节序号冲突未能安全分支，未写入数据');positions.add(position);}
  const revision=digest(merged.map(r=>[key(r),r.value]).sort((a,b)=>a[0].localeCompare(b[0])));
  for(const row of merged)if(row.kind==='book')row.value.syncRevision=revision;
  return {rows:merged,revision,branches:branchNotes,conflicts:merged.filter(r=>r.kind==='sync-conflict'&&r.value.status==='open').length};
}

function atPath(value,path){for(const part of path){if(typeof part!=='string')return undefined;if(part.startsWith('@')){const at=part.indexOf(':'),field=part.slice(1,at),id=part.slice(at+1);value=Array.isArray(value)?value.find(v=>v?.[field]===id):undefined;}else value=value?.[part];}return value;}
function replacePath(value,path,replacement){if(!path.length)return clone(replacement);const parent=atPath(value,path.slice(0,-1)),part=path.at(-1);if(!parent||typeof parent!=='object')return value;if(part.startsWith('@')){const at=part.indexOf(':'),field=part.slice(1,at),id=part.slice(at+1),index=Array.isArray(parent)?parent.findIndex(v=>v?.[field]===id):-1;if(index>=0)parent[index]=clone(replacement);}else if(!['__proto__','constructor','prototype'].includes(part))parent[part]=clone(replacement);return value;}

export function resolveConflict(rows,id,choice,now=new Date().toISOString()){
  const out=sharedRows(rows),conflict=out.find(r=>r.kind==='sync-conflict'&&r.id===id)?.value;if(!conflict||conflict.status!=='open')throw Error('冲突不存在或已处理');if(!['desktop','phone'].includes(choice))throw Error('未知冲突选择');
  const record=out.find(r=>r.kind===conflict.recordKind&&r.id===conflict.recordId);if(!record)throw Error('原记录不存在');let value=record.value;
  for(const part of conflict.path.slice(0,-1)){if(part.startsWith('@')){const at=part.indexOf(':'),field=part.slice(1,at),id=part.slice(at+1);value=value.find(v=>v[field]===id);}else value=value[part];if(!value)throw Error('冲突位置已变化，请重新同步');}
  const property=conflict.path.at(-1);if(!equal(value[property],conflict.desktopValue))throw Error('这处内容在冲突之后又被修改，未覆盖新内容');value[property]=clone(choice==='phone'?conflict.phoneValue:conflict.desktopValue);record.updated=now;
  if(record.kind==='memory'){record.value.version++;record.value.updated=now;record.value.reason='手动处理双端同步冲突';}
  conflict.status='resolved';conflict.choice=choice;conflict.resolved=now;return out;
}
