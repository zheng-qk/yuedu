import fs from 'node:fs';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';import {execFileSync} from 'node:child_process';import {ROOT,DATA} from '../src/config.mjs';
import {trimResearchRow} from '../src/planning-web-history.mjs';
import {readRequestBlob} from '../src/writing-archive.mjs';
import {uploadedNames} from '../src/characters.mjs';
const android=path.join(ROOT,'android'),stage=path.join(android,'private','export-'+Date.now());fs.mkdirSync(path.join(stage,'images'),{recursive:true});
const db=new DatabaseSync(path.join(DATA,'novel.sqlite'),{readOnly:true});const kinds=['book','chapter','planning','replay','memory','memory-version','settings','job','ledger','chat','sync-conflict','write-request','chapter-version'];
const rows=db.prepare(`SELECT kind,id,value,updated FROM objects WHERE kind IN (${kinds.map(()=>'?').join(',')}) ORDER BY kind,id`).all(...kinds).map(r=>trimResearchRow({...r,value:JSON.parse(r.value)}));
const find=db.prepare('SELECT value FROM objects WHERE kind=? AND id=?');
const requests=new Map(rows.filter(r=>r.kind==='write-request'&&r.value.sha256).map(r=>[r.value.sha256,r.value.size]));
if(requests.size)fs.mkdirSync(path.join(stage,'requests'));
for(const [hash,size] of requests){
  const packed=readRequestBlob({get(kind,id){const row=find.get(kind,id);return row&&JSON.parse(row.value);}},hash,size);
  fs.writeFileSync(path.join(stage,'requests',hash+'.gz'),packed);
}
db.close();
const data=JSON.stringify({format:'zhangjian-library',version:1,created:new Date().toISOString(),rows});if(Buffer.byteLength(data)>64*1024*1024)throw Error('书架 JSON 超过当前手机版导入上限，请先分批整理');fs.writeFileSync(path.join(stage,'library.json'),data);
const names=new Set([...uploadedNames(rows.find(r=>r.kind==='memory'&&r.id==='current')?.value),...rows.filter(r=>r.kind==='chapter'||r.kind==='chat').flatMap(r=>r.value.images||[]).map(image=>image.filename)]);for(const name of names){if(!/^[a-f0-9-]+\.(png|jpg|webp)$/.test(name))throw Error('图片文件名不正确');fs.copyFileSync(path.join(DATA,'images',name),path.join(stage,'images',name));}
const sdk=path.join(ROOT,'.android-tools'),jdk=path.join(sdk,fs.readdirSync(sdk).find(n=>n.startsWith('jdk-17'))),out=path.join(android,'releases','books-backup.zip');
execFileSync(path.join(jdk,'bin/jar.exe'),['cfM',out+'.new','-C',stage,'.'],{windowsHide:true,stdio:'pipe'});fs.renameSync(out+'.new',out);
if(!path.resolve(stage).startsWith(path.join(android,'private','export-')))throw Error('导出临时路径校验失败');fs.rmSync(stage,{recursive:true,force:true});
console.log(JSON.stringify({backup:out,books:rows.filter(r=>r.kind==='book').length,chapters:rows.filter(r=>r.kind==='chapter').length,images:names.size,size:fs.statSync(out).size}));
