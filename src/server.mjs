import http from 'node:http';
import path from 'node:path';
import {readFile,stat} from 'node:fs/promises';
import {Store,initialize,id,now} from './store.mjs';
import {Studio,references,validateMemory,cleanError} from './service.mjs';
import {ROOT,DATA,config,loadSecrets} from './config.mjs';
import {localImageCatalog} from './local-images.mjs';
import {CpaQuota} from './cpa-quota.mjs';
import {cpaOpusAvailability} from './providers.mjs';
import {queueView} from './job-queue.mjs';
import {NarrationAudio,serveAudio} from './narration-audio.mjs';
import {readJsonBody,readBody} from './http-json.mjs';
import {withDraconia,addCharacterReference,MAX_REFERENCE_BYTES} from './characters.mjs';
import {GOOGLE_MODELS,thinkingLevels} from './gemini.mjs';
import {readWritingRequest} from './writing-archive.mjs';
import {effectiveChapter,mainlineFingerprint,bookForWriting} from './chapter-mainline.mjs';
const store=new Store(path.join(DATA,'novel.sqlite'));initialize(store);
const existingMemory=store.get('memory','current'),cards=withDraconia(existingMemory.cards);
if(cards!==existingMemory.cards)store.put('memory',{...existingMemory,cards});
const secrets=loadSecrets();const studio=new Studio(store,secrets);
const cpaQuota=new CpaQuota({key:secrets.cpaManagement,baseUrl:config.cpaBaseUrl});
const hasCpaOpus=cpaOpusAvailability({key:secrets.cpa});
const googleReady=()=>!!secrets.gemini&&!!config.geminiProject&&!config.testMode;
const googleConnections=()=>Object.fromEntries(Object.keys(GOOGLE_MODELS).map(model=>[model,googleReady()]));
const narration=new NarrationAudio({directory:path.join(DATA,'narration')});
function jobSummary(job,jobs){const {params,partial,result,imagePlan,attempts,...j}=queueView(job,jobs);return {...j,preview:partial?.slice(0,300),...studio.imageStatus(job),...(j.type==='localImage'?{imageCount:result?.images?.length||0}:{}),...(j.type==='write'?{model:params.model,input:params.instruction,chapterNumber:studio.chapters(j.bookId).filter(c=>c.created<=j.created).length+1}:{}),...(j.type==='rewrite'?{model:params.model,chapterId:params.chapterId,chapterNumber:store.get('chapter',params.chapterId)?.number}:{}),...(j.type==='plan'?{input:params.message,model:params.model,webResearch:params.webResearch===true}:{})};}
const mimetypes={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp'};
function json(res,value,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));}
async function payload(req){return readJsonBody(req);}
async function file(res,name){const content=await readFile(name);res.writeHead(200,{'Content-Type':mimetypes[path.extname(name)]||'application/octet-stream','Cache-Control':'no-cache'});res.end(content);}
function guard(req){
  const host=new URL(`http://${req.headers.host}`).hostname;
  const local=['localhost','127.0.0.1','[::1]'].includes(host);
  if(!local&&![config.tailHost,config.tailIP].includes(host))throw Error('不允许的访问地址');
  if(!local&&req.headers['tailscale-user-login']!==config.tailUser)throw Error('请使用已登录同一账号的 Tailscale 设备访问');
  if(!['GET','HEAD'].includes(req.method)) {
    if(req.headers['x-novel-client']!=='studio')throw Error('缺少客户端标识');
    if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)throw Error('来源不匹配');
    if(req.headers['sec-fetch-site']==='cross-site')throw Error('不允许跨站操作');
  }
}
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  try {
    guard(req);const url=new URL(req.url,'http://localhost'),route=url.pathname,method=req.method;
    if(method==='GET'&&route==='/api/health'){
      const health={ok:true,version:'0.1.0',characterReferences:true,imageWorkflow:true,imageResponseFormats:['json','sse'],pid:process.pid,testMode:config.testMode};
      if(url.searchParams.has('writers'))health.writers={...googleConnections(),cpa:await hasCpaOpus(),planningWeb:googleReady(),chapterRewrite:true};
      return json(res,health);
    }
    if(method==='GET'&&/^\/api\/ledger(?:\/\d+)?$/.test(route))return json(res,store.ledgerPage(Number(route.split('/')[3]||0)));
    if(method==='GET'&&/^\/api\/chapter-versions\/[A-Za-z0-9-]+$/.test(route)){
      const version=store.get('chapter-version',route.split('/')[3]);
      return json(res,version||{error:'重写版本不存在'},version?200:404);
    }
    if(method==='GET'&&/^\/api\/writing-requests\/[A-Za-z0-9-]+\/export$/.test(route)){
      const request=store.get('write-request',route.split('/')[3]);
      if(!request?.sha256)return json(res,{error:'这条请求没有可导出的完整请求体'},404);
      const body=readWritingRequest(store,request);
      res.setHeader('Content-Disposition',`attachment; filename="request-${request.id}.json"`);
      return json(res,body);
    }
    if(method==='GET'&&/^\/api\/jobs\/[^/]+\/export$/.test(route)){const j=store.get('job',route.split('/')[3]);if(!j?.partial)throw Error('没有可导出的正文');res.setHeader('Content-Disposition',`attachment; filename="draft-${j.id.replace(/[^a-z0-9-]/gi,'')}.txt"`);res.setHeader('Content-Type','text/plain; charset=utf-8');return res.end(j.partial);}
    if(method==='GET'&&route==='/api/narration')return json(res,await narration.catalog());
    if(method==='GET'&&/^\/api\/narration\/[a-f0-9]{64}$/.test(route))return json(res,await narration.status(route.split('/')[3]));
    if(['GET','HEAD'].includes(method)&&/^\/audio\/[a-f0-9]{64}\.wav$/.test(route))return await serveAudio(req,res,await narration.audioPath(route.slice(7,-4)),{download:url.searchParams.has('download')});
    if(method==='GET'&&route==='/api/cpa/quota')return json(res,await cpaQuota.refresh());
    if(method==='GET'&&route==='/api/local-images')return json(res,{...localImageCatalog(),images:store.all('local-image').slice(-60).reverse()});
    if(method==='GET'&&route==='/api/state') {
      const ledger=store.all('ledger'),jobs=store.all('job');
      return json(res,{books:studio.books(),memory:store.get('memory','current'),settings:studio.settings(),references:references(store).filter(r=>!r.legacy).map(({path,...r})=>r),
        jobs:jobs.slice(-40).reverse().map(job=>jobSummary(job,jobs)),mobileSync:store.get('mobile-sync-state','app')||{lastSync:null},
        chat:store.all('chat').slice(-30),ledger:ledger.slice(-120).reverse(),cpaQuota:cpaQuota.peek(),totals:{usd:ledger.filter(l=>l.model!=='cpa').reduce((a,l)=>a+(l.cost?.usd||0),0),unknown:ledger.filter(l=>l.model!=='cpa'&&l.cost?.basis==='unknown').length,subscription:ledger.filter(l=>l.cost?.basis==='subscription').length},
        connections:{thinkingLevels,ds:!!secrets.deepseek,...googleConnections(),planningWeb:googleReady(),chapterRewrite:true,claude:false,cpa:!!secrets.cpa&&!config.noClaude&&!config.testMode,defaultWriter:studio.defaultWriter(),subscription:await stat(config.piAuth).then(()=>true,()=>false),testMode:config.testMode,phoneUrl:`http://${config.tailHost}:${config.port}`}});
    }
    if(method==='GET'&&route.startsWith('/api/books/')) {
      const parts=route.split('/'),bookId=parts[3],book=studio.book(bookId),chapters=studio.chapters(bookId);
      if(parts[4]==='export') {res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(book.title)}.txt`);res.setHeader('Content-Type','text/plain; charset=utf-8');return res.end(book.title+'\n\n'+chapters.map(c=>effectiveChapter(c).text).join('\n\n----------------\n\n'));}
      const jobs=store.all('job'),chapterIds=new Set(chapters.map(c=>c.id)),jobIds=new Set(chapters.map(c=>c.jobId));
      const chapterVersions=store.all('chapter-version').filter(r=>chapterIds.has(r.chapterId)).reverse().map(({text,nextOptions,...version})=>version);
      const writeRequests=store.all('write-request').filter(r=>r.bookId===bookId||jobIds.has(r.id)).reverse();
      const {epoch}=bookForWriting(book,chapters);
      return json(res,{book,chapters,planning:studio.planning(bookId),
        imageJobs:jobs.filter(j=>j.type==='images'&&j.bookId===bookId).reverse().map(j=>jobSummary(j,jobs)),
        writerJobs:jobs.filter(j=>j.type==='write'&&j.bookId===bookId).reverse().map(j=>jobSummary(j,jobs)),writeRequests,chapterVersions,
        sessions:store.all('replay').filter(r=>r.bookId===bookId&&r.epoch===epoch).map(r=>({model:r.model,lastRequestAt:r.lastRequestAt,lastCacheRead:r.lastCacheRead,messages:r.messages.length,memoryVersion:r.memoryVersion}))});
    }
    if(method==='GET'&&route.startsWith('/api/jobs/')) {const j=store.get('job',route.split('/')[3]);return json(res,j?{...queueView(j,store.all('job')),...studio.imageStatus(j)}:{error:'任务不存在'},j?200:404);}
    if(method==='GET'&&route==='/api/memory/versions')return json(res,store.all('memory-version').sort((a,b)=>b.version-a.version));
    if(method==='GET'&&route.startsWith('/assets/')) {const name=route.slice(8);if(!/^[a-f0-9-]+\.(png|jpg|webp)$/.test(name))throw Error('图片不存在');return await file(res,path.join(DATA,'images',name));}
    if(method==='GET'&&route.startsWith('/references/')) {const ref=references(store).find(r=>r.id===route.split('/')[2]);if(!ref)throw Error('参考图不存在');return await file(res,ref.path);}
    if(method==='POST') {
      if(route==='/api/character-references'){
        const bytes=await readBody(req,MAX_REFERENCE_BYTES,'单张参考图最多 8 MB');
        return json(res,{filename:addCharacterReference(store,DATA,url.searchParams.get('character'),bytes)},201);
      }
      const p=await payload(req);
      if(route==='/api/narration') {const chapter=store.get('chapter',String(p.chapterId));if(!chapter)throw Error('章节不存在');return json(res,await narration.prepare(effectiveChapter(chapter),p.voiceId),202);}
      if(route==='/api/cpa/quota')return json(res,await cpaQuota.refresh(true));
      if(route==='/api/books')return json(res,studio.createBook(p),201);
      if(/^\/api\/books\/[^/]+\/cast$/.test(route))return json(res,studio.setCast(route.split('/')[3],p.cast));
      if(route==='/api/jobs')return json(res,studio.enqueue(p.type,p),202);
      if(/^\/api\/books\/[^/]+\/stage$/.test(route))return json(res,studio.setStage(route.split('/')[3],p.stage));
      if(/^\/api\/books\/[^/]+\/rename$/.test(route))return json(res,studio.renameBook(route.split('/')[3],p.title));
      if(/^\/api\/books\/[^/]+\/mainline$/.test(route))return json(res,studio.setMainVersion(route.split('/')[3],p));
      if(/^\/api\/jobs\/[^/]+\/cancel$/.test(route)){studio.cancel(route.split('/')[3]);return json(res,{ok:true});}
      if(/^\/api\/jobs\/[^/]+\/retry$/.test(route))return json(res,studio.retryImages(route.split('/')[3],p),202);
      if(/^\/api\/books\/[^/]+\/import$/.test(route))return json(res,studio.importChapter(route.split('/')[3],p),201);
      if(/^\/api\/books\/[^/]+\/fork$/.test(route))return json(res,studio.forkBook(route.split('/')[3],p),201);
      if(/^\/api\/books\/[^/]+\/archive$/.test(route)){const b=studio.book(route.split('/')[3]);if(studio.busy(b.id))throw Error('请先等待写作结束');return json(res,store.put('book',{...b,archived:!!p.archived}));}
      if(/^\/api\/books\/[^/]+\/checkpoint$/.test(route)){
        const b=studio.book(route.split('/')[3]);if(studio.busy(b.id))throw Error('请先等待写作结束');const m=store.get('memory','current'),chapters=studio.chapters(b.id);
        if(!m.summaries.some(s=>s.bookId===b.id)||chapters.some(c=>!m.sources.some(s=>s.chapterId===c.id&&(s.versionId||'')===(c.mainVersion?.id||''))))throw Error('请先点击更新角色卡与摘要，确保当前主线已有摘要');
        return json(res,store.put('book',{...b,epoch:id(),contextStartChapterIds:chapters.map(c=>c.id),contextMainline:mainlineFingerprint(chapters)}));
      }
      if(route==='/api/settings')return json(res,studio.saveSettings(p));
      if(route==='/api/memory/save'){validateMemory(p,store.get('memory','current').cards.map(c=>c.name));if(p.baseVersion!==store.get('memory','current').version)throw Error('记忆已在另一设备或任务中更新。请保留当前编辑，重新打开此页后再合并修改。');return json(res,studio.saveMemory(p,'用户手动编辑',store.get('memory','current').sources));}
      if(route==='/api/memory/restore'){const v=store.get('memory-version',String(p.version));if(!v)throw Error('版本不存在');return json(res,studio.saveMemory({...v,canon:v.canon||{}},`恢复自版本 ${p.version}`,v.sources));}
      if(route==='/api/backup'){const name=await store.backup(path.join(DATA,'backups'));return json(res,{ok:true,file:path.basename(name)});}
    }
    if(method==='GET'){
      const staticMap={'/':'index.html','/app.js':'app.js','/theme.js':'theme.js','/chapter-reader.js':'chapter-reader.js','/chapter-options.js':'chapter-options.js','/planning-markdown.js':'planning-markdown.js','/markdown-it.min.js':'markdown-it.min.js','/api-client.js':'api-client.js','/job-feedback.js':'job-feedback.js','/local-art.js':'local-art.js','/art-translation.js':'art-translation.js','/cpa-quota.js':'cpa-quota.js','/narration.js':'narration.js','/audio-narrator.js':'audio-narrator.js','/style.css':'style.css','/manifest.webmanifest':'manifest.webmanifest','/sw.js':'sw.js','/icon.svg':'icon.svg'};
      if(staticMap[route])return await file(res,path.join(ROOT,'public',staticMap[route]));
    }
    json(res,{error:'未找到'},404);
  }catch(e){if(!res.headersSent)json(res,{error:cleanError(e.message)},400);else res.destroy();}
});
server.listen(config.port,'127.0.0.1',()=>{console.log(`Novel Studio http://127.0.0.1:${config.port}`);studio.start();});
async function shutdown(){narration.close();await studio.stop();server.close();setTimeout(()=>process.exit(0),1500).unref();}
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
