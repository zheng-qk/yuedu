import fs from 'node:fs';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';
import {recoverRows,conflictEvidence} from '../src/sync-text-recovery.mjs';
import {sharedRows,stable,validateRows} from '../src/mobile-merge.mjs';
import {splitChapterOutput} from '../public/chapter-options.js';
const directory=path.resolve('data'),db=new DatabaseSync(path.join(directory,'novel.sqlite'));
db.exec('PRAGMA busy_timeout=5000');
const apply=process.argv.includes('--apply');
try{
  db.exec('BEGIN IMMEDIATE');
  const all=db.prepare('SELECT kind,id,value,updated FROM objects ORDER BY kind,id').all().map(r=>({...r,value:JSON.parse(r.value)}));
  if(all.some(r=>r.kind==='job'&&['queued','running','cancelling'].includes(r.value.status)))throw Error('有任务执行中，未修改');
  const before=sharedRows(all),sources=[...before],snapshots=path.join(directory,'backups/mobile-sync');
  if(fs.existsSync(snapshots))for(const name of fs.readdirSync(snapshots).filter(n=>n.endsWith('.json'))){const saved=JSON.parse(fs.readFileSync(path.join(snapshots,name),'utf8'));sources.push(...sharedRows(saved.rows));}
  const jobs=new Map(all.filter(r=>r.kind==='job').map(r=>[r.id,r.value]));
  for(const row of before){
    const job=jobs.get(row.value.jobId);
    if(job?.status==='done'&&job.partial){if(row.kind==='chapter')sources.push({...row,value:{id:row.id,text:splitChapterOutput(job.partial).text}});else if(row.kind==='planning')sources.push({...row,value:{id:row.id,assistant:job.partial,user:job.params?.message}});}
    if(row.kind==='chapter')for(const {value:j} of all.filter(r=>r.kind==='job'&&r.value.params?.chapterId===row.id))sources.push({...row,value:{id:row.id,images:j.result?.images||[],...(j.chapterTitle?{title:j.chapterTitle}:{})}});
  }
  for(const row of all.filter(r=>r.kind==='memory-version'))sources.push({kind:'memory',id:'current',value:{...row.value,id:'current'}});
  sources.push(...conflictEvidence(sources));const after=recoverRows(before,sources);validateRows(after);
  const changed=after.filter((r,i)=>stable(r.value)!==stable(before[i].value));
  const damaged=rows=>rows.filter(r=>r.kind!=='sync-conflict'&&JSON.stringify(r.value).includes('\ufffd'));
  console.log(JSON.stringify({applied:apply,changed:changed.length,byKind:Object.fromEntries([...new Set(changed.map(r=>r.kind))].map(k=>[k,changed.filter(r=>r.kind===k).length])),damagedBefore:damaged(before).length,damagedAfter:damaged(after).length,remainingByKind:Object.fromEntries([...new Set(damaged(after).map(r=>r.kind))].map(k=>[k,damaged(after).filter(r=>r.kind===k).length]))}));
  if(apply&&changed.length){
    const backup=path.join(directory,'backups','before-utf8-recovery-'+Date.now()+'.json');fs.writeFileSync(backup,JSON.stringify({format:'zhangjian-library',version:1,rows:before}),{flag:'wx'});
    const update=db.prepare('UPDATE objects SET value=?,updated=? WHERE kind=? AND id=?');for(const row of changed)update.run(JSON.stringify(row.value),new Date().toISOString(),row.kind,row.id);
  }
  db.exec(apply?'COMMIT':'ROLLBACK');
}catch(e){db.exec('ROLLBACK');throw e;}finally{db.close();}
