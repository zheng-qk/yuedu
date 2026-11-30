import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
import {Store} from './store.mjs';
import {mergeLibrary,sharedRows,validateRows,digest,stable,SYNC_KINDS} from './mobile-merge.mjs';
import {readJsonBody} from './http-json.mjs';
import {researchCutoff,trimResearchRow} from './planning-web-history.mjs';
import {GOOGLE_MODELS,isGemini} from './gemini.mjs';
import {WRITER_MODELS} from './requests.mjs';
import {hasRequestBlob,putRequestBlob,readRequestBlob,validArchiveHash,MAX_REQUEST_BLOB} from './writing-archive.mjs';
import {uploadedNames} from './characters.mjs';
const active=j=>['queued','running','cancelling'].includes(j.status),imageName=name=>/^[a-f0-9-]+\.(png|jpg|webp)$/.test(name);
const fingerprint=rows=>digest(['phone-priority-v1',sharedRows(rows).map(r=>[r.kind,r.id,r.value]).sort((a,b)=>stable(a.slice(0,2)).localeCompare(stable(b.slice(0,2))))]);
export class MobileGateway {
  constructor({directory,port=3219}){this.directory=directory;this.port=port;this.store=new Store(path.join(directory,'novel.sqlite'));this.db=this.store.db;this.hashes=new Map();for(const receipt of this.all('mobile-receipt'))if(receipt.status==='sending')this.put('mobile-receipt',{...receipt,status:'uncertain',error:'转发服务已重启，正在按原请求标识确认状态'});}
  all(kind){return this.db.prepare('SELECT value FROM objects WHERE kind=? ORDER BY updated,id').all(kind).map(r=>JSON.parse(r.value));}
  raw(){
    const kinds=[...SYNC_KINDS],marks=kinds.map(()=>'?').join(',');
    return this.db.prepare(`SELECT kind,id,value,updated FROM objects WHERE kind IN (${marks}) AND (kind<>'memory' OR id='current') ORDER BY kind,id`).all(...kinds).map(r=>({...r,value:JSON.parse(r.value)}));
  }
  put(kind,value,updated=new Date().toISOString()){this.db.prepare('INSERT INTO objects(kind,id,value,updated) VALUES(?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value,updated=excluded.updated').run(kind,value.id,JSON.stringify(value),updated);}
  busy(){return this.all('job').some(active);}
  snapshot(rows){const dir=path.join(this.directory,'backups','mobile-sync');fs.mkdirSync(dir,{recursive:true});const name=path.join(dir,`before-${Date.now()}-${Math.random().toString(16).slice(2,8)}.json`);fs.writeFileSync(name,JSON.stringify({format:'zhangjian-library',version:1,rows:rows.map(row=>trimResearchRow(row))}));}
images(rows){const names=new Set([...uploadedNames(rows.find(r=>r.kind==='memory'&&r.id==='current')?.value),...rows.filter(r=>r.kind==='chapter'||r.kind==='chat').flatMap(r=>r.value.images||[]).map(i=>i.filename)]);return [...names].sort().map(name=>{if(!imageName(name))throw Error('图片文件名无效');const file=path.join(this.directory,'images',name),stat=fs.statSync(file);let hash=this.hashes.get(name);if(!hash||hash.size!==stat.size||hash.mtime!==stat.mtimeMs){hash={name,size:stat.size,mtime:stat.mtimeMs,sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex')};this.hashes.set(name,hash);}return {name,size:hash.size,sha256:hash.sha256};});}
  response(rows,extra={}){return {rows,revision:fingerprint(rows),conflictPolicy:'phone',images:this.images(rows),conflicts:rows.filter(r=>r.kind==='sync-conflict'&&r.value.status==='open').length,...extra};}
  writeRows(rows,before){const previous=new Map(before.map(r=>[r.kind+':'+r.id,r]));for(const r of rows){const old=previous.get(r.kind+':'+r.id);if(old&&stable(old.value)===stable(r.value))continue;if(r.kind==='memory'&&old)this.put('memory-version',{...old.value,id:String(old.value.version)});this.put(r.kind,r.value,r.updated||new Date().toISOString());}}
  merge(payload){validateRows(payload.rows);validateRows(payload.baseRows||[]);if(!/^[A-Za-z0-9-]{1,100}$/.test(payload.deviceId||''))throw Error('设备标识无效');this.db.exec('BEGIN IMMEDIATE');try{const cutoff=researchCutoff(),before=this.raw(),merged=mergeLibrary({desktop:before,phone:payload.rows.map(row=>trimResearchRow(row,cutoff)),base:(payload.baseRows||[]).map(row=>trimResearchRow(row,cutoff)),deviceId:payload.deviceId});const changed=fingerprint(before)!==fingerprint(merged.rows);if(this.busy()){if(changed)throw Error('电脑有任务正在运行，待完成后再合并手机的新修改');this.put('mobile-sync-state',{id:'app',lastSync:new Date().toISOString()});this.db.exec('COMMIT');return this.response(before,{pullOnly:true,branches:[]});}this.images(merged.rows);if(changed)this.snapshot(before);this.writeRows(merged.rows,before);this.put('mobile-sync-state',{id:'app',lastSync:new Date().toISOString()});this.db.exec('COMMIT');return this.response(merged.rows,{branches:merged.branches});}catch(e){this.db.exec('ROLLBACK');throw e;}}
  // Older APKs call resolve before sending their full current library. Defer the choice to that merge.
  resolve(payload){if(payload.choice!=='phone')throw Error('同步已改为冲突采用手机内容，请直接合并');return {ok:true,conflictPolicy:'phone',syncRequired:true};}
  async backend(method,route,payload){const response=await fetch(`http://127.0.0.1:${this.port}${route}`,{method,headers:{'Content-Type':'application/json','X-Novel-Client':'studio'},...(method==='POST'?{body:JSON.stringify(payload)}:{}),signal:AbortSignal.timeout(15000)});return {status:response.status,body:await response.json()};}
  async workstation(){
    try{
      const response=await fetch(`http://127.0.0.1:${this.port}/api/health?writers=1`,{signal:AbortSignal.timeout(1800)});
      const health=response.ok?await response.json():null;
      return health?.ok?health:null;
    }catch{return null;}
  }
  writingRevision(){return digest(this.db.prepare("SELECT kind,id,updated FROM objects WHERE kind IN ('write-request','chapter-version') ORDER BY kind,id").all());}
  writing(){return {requests:this.all('write-request'),versions:this.all('chapter-version'),revision:this.writingRevision()};}
  mergeWriting(payload){
    const groups=[['write-request',payload.requests],['chapter-version',payload.versions]];
    this.store.tx(()=>{
      for(const [kind,records] of groups){
        if(!Array.isArray(records)||records.length>20000)throw Error('续写同步记录无效');
        for(const value of records){
          const key=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
          if(!value||!key(value.id)||!key(value.bookId)||!Number.isSafeInteger(value.number)||value.number<1||!this.store.get('book',value.bookId))throw Error('找不到续写记录所属的小说');
          if(typeof value.created!=='string'||!WRITER_MODELS.includes(value.model))throw Error('续写记录格式无效');
          if(kind==='write-request'){
            if(typeof value.input!=='string'||value.input.length>20000||value.mainline!==undefined&&!validArchiveHash(value.mainline))throw Error('续写请求格式无效');
            if((value.sha256!==undefined||value.size!==undefined)&&!hasRequestBlob(this.store,value.sha256,value.size))throw Error('续写请求缺少完整数据');
          }else{
            const chapter=key(value.chapterId)&&this.store.get('chapter',value.chapterId);
            if(!chapter||chapter.number!==value.number||typeof value.title!=='string'||typeof value.text!=='string'||!value.text.trim()||value.text.length>400000||!Array.isArray(value.nextOptions))throw Error('重写版本与原章节不匹配');
          }
          const saved=this.store.get(kind,value.id);
          if(saved&&stable(saved)!==stable(value))throw Error('同一条续写记录的内容不同');
          if(!saved)this.store.put(kind,value);
        }
      }
    });
    return this.writing();
  }
  async status(){
    const health=await this.workstation(),writers=health?.writers;
    const google=Object.fromEntries(Object.keys(GOOGLE_MODELS).filter(model=>model!=='gemini'&&writers?.[model]===true).map(model=>[model,true]));
    return {protocol:1,online:!!health,writers:{gemini:!!health&&(writers?.gemini??true),cpa:writers?.cpa===true,planningWeb:writers?.planningWeb===true,...google,...(writers?.chapterRewrite===true?{chapterRewrite:true}:{})},
      conflictPolicy:'phone',active:this.all('job').filter(active).length,mainProvider:this.all('settings').find(s=>s.id==='app')?.mainProvider||'codex',revision:fingerprint(this.raw()),writingRevision:this.writingRevision()};
  }
  poll(payload){const jobs=this.all('job'),ids=new Set((payload.jobIds||[]).filter(x=>typeof x==='string')),requests=new Set((payload.requestIds||[]).filter(x=>typeof x==='string'));return {jobs:jobs.filter(j=>active(j)||ids.has(j.id)||requests.has(j.requestId)||j.retryRequestIds?.some(id=>requests.has(id))),receipts:this.all('mobile-receipt').filter(r=>requests.has(r.id)).map(({id,status,error})=>({id,status,error}))};}
  async relay(payload){const {method,route}=payload;if(!['GET','POST'].includes(method)||!/^\/api\/(?:jobs(?:\/[A-Za-z0-9-]+(?:\/(?:cancel|retry))?)?|books\/[A-Za-z0-9-]+)$/.test(route))throw Error('不允许的转发接口');const p=payload.payload||{};
    if(method==='POST'&&route==='/api/jobs'){
      if(!['plan','write','rewrite','images','chat','memory'].includes(p.type))throw Error('手机版不支持该任务类型');
      const writing=['plan','write','rewrite'].includes(p.type);
      if(writing&&!isGemini(p.model)&&p.model!=='cpa')throw Error('请选择 Google Gemini 或 CPA Opus 4.6');
      if((['images','chat','memory'].includes(p.type)||(p.type==='write'&&p.illustrate))&&this.all('settings').find(s=>s.id==='app')?.mainProvider!=='codex')throw Error('电脑主助手当前不是 GPT，请在电脑设置中切回 GPT 后转发');
      if(!/^[A-Za-z0-9:_-]{1,128}$/.test(p.requestId||''))throw Error('转发任务必须包含请求标识');
      const existing=this.all('job').find(j=>j.requestId===p.requestId);if(existing)return {status:200,body:existing};
      if(p.webResearch===true&&(!isGemini(p.model)||p.type!=='plan'))throw Error('联网构思需要选择 Google Argon、Carbon 或 Hydrogen');
      if(writing&&(p.webResearch===true||p.model!=='gemini'||p.type==='rewrite')){
        const supported=(await this.workstation())?.writers;
        if(p.model==='cpa'&&!supported?.cpa)return {status:409,body:{error:'电脑上的 CPA Opus 4.6 暂不可用，请检查 CPA 后重试'}};
        if(p.webResearch===true&&!supported?.planningWeb)return {status:409,body:{error:'当前电脑服务暂不支持联网构思，请更新电脑服务或在手机上切换到本机执行'}};
        if(p.type==='rewrite'&&!supported?.chapterRewrite||isGemini(p.model)&&p.model!=='gemini'&&!supported?.[p.model])return {status:409,body:{error:'电脑暂不支持此写作任务，可切换到手机本机执行'}};
      }
      const receipt=this.all('mobile-receipt').find(r=>r.id===p.requestId);if(receipt?.status==='sending')throw Error('电脑正在确认这次提交，请稍后查看任务状态');this.put('mobile-receipt',{id:p.requestId,status:'sending',created:new Date().toISOString()});
      try{const result=await this.backend(method,route,p);this.put('mobile-receipt',{id:p.requestId,status:result.status<400?'accepted':'rejected',jobId:result.body.id||null,error:result.status>=400?result.body.error:null,created:new Date().toISOString()});return result;}catch(e){this.put('mobile-receipt',{id:p.requestId,status:'uncertain',created:new Date().toISOString(),error:'电脑服务未确认响应；重连后按请求标识查找，不自动重复执行'});throw e;}
    }return this.backend(method,route,p);
  }
  async handle(req,res,url){const route=url.pathname;if(!route.startsWith('/sync/')&&route!=='/relay')return false;const json=(value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
    try{if(req.method==='GET'&&route==='/sync/status'){json(await this.status());return true;}if(req.method==='GET'&&route==='/sync/snapshot'){json(this.response(this.raw()));return true;}
      if(req.method==='GET'&&route==='/sync/writing'){json(this.writing());return true;}
      if(route.startsWith('/sync/writing/blob/')){
        const hash=route.slice('/sync/writing/blob/'.length);
        if(!validArchiveHash(hash))throw Error('续写请求标识无效');
        if(req.method==='GET'){
          const part=this.store.get('request-part',hash+':0');
          if(!part){json({error:'续写请求不存在'},404);return true;}
          const bytes=readRequestBlob(this.store,hash,part.size);
          res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':bytes.length,'Cache-Control':'no-store'});res.end(bytes);return true;
        }
        if(req.method==='POST'&&req.headers['x-novel-client']==='studio'){
          const parts=[];let size=0;
          for await(const chunk of req){size+=chunk.length;if(size>MAX_REQUEST_BLOB)throw Error('续写请求过大');parts.push(chunk);}
          putRequestBlob(this.store,hash,Buffer.concat(parts,size));json({ok:true});return true;
        }
        throw Error('不支持的续写同步操作');
      }
      if(route.startsWith('/sync/image/')){const name=route.slice('/sync/image/'.length);if(!imageName(name))throw Error('图片文件名无效');const file=path.join(this.directory,'images',name);
        if(req.method==='GET'){const stat=await fs.promises.stat(file);res.writeHead(200,{'Content-Type':name.endsWith('.png')?'image/png':name.endsWith('.webp')?'image/webp':'image/jpeg','Content-Length':stat.size});fs.createReadStream(file).pipe(res);return true;}
        if(req.method==='POST'){if(req.headers['x-novel-client']!=='studio')throw Error('缺少客户端标识');const expected=req.headers['x-content-sha256'];if(!/^[a-f0-9]{64}$/.test(expected||''))throw Error('图片缺少校验信息');const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>32*1024*1024)throw Error('图片过大');chunks.push(chunk);}const bytes=Buffer.concat(chunks);if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('图片校验失败');if(fs.existsSync(file)){if(createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==expected)throw Error('同名图片内容不同，未覆盖原文件');}else{const temp=file+'.sync-'+Date.now();fs.writeFileSync(temp,bytes,{flag:'wx'});fs.renameSync(temp,file);}json({ok:true});return true;}
      }
      if(req.method!=='POST'||req.headers['x-novel-client']!=='studio')throw Error('缺少客户端标识');const payload=await readJsonBody(req,32*1024*1024,'同步数据过大');
      if(route==='/sync/merge')json(this.merge(payload));else if(route==='/sync/writing')json(this.mergeWriting(payload));else if(route==='/sync/resolve')json(this.resolve(payload));else if(route==='/sync/poll')json(this.poll(payload));else if(route==='/relay')json(await this.relay(payload));else json({error:'接口不存在'},404);
    }catch(e){json({error:String(e.message).slice(0,1000)},409);}return true;
  }
}
