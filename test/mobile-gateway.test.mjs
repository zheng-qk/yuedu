import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Store,initialize} from '../src/store.mjs';import {MobileGateway} from '../src/mobile-gateway.mjs';
import {Readable} from 'node:stream';
import {gzipSync} from 'node:zlib';
import {archiveHash,readWritingRequest} from '../src/writing-archive.mjs';
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'novel-sync-'));fs.mkdirSync(path.join(dir,'images'));const store=new Store(path.join(dir,'novel.sqlite'));initialize(store);store.put('book',{id:'b1',title:'book',premise:'premise',style:'style',epoch:'e',stage:'writing'});store.put('chapter',{id:'c1',bookId:'b1',number:1,title:'one',text:'shared',images:[]});const gateway=new MobileGateway({directory:dir,port:1});t.after(()=>{gateway.db.close();store.close();fs.rmSync(dir,{recursive:true,force:true});});return {store,gateway};}
test('chat images accompany merged chat rows and validate filenames before syncing',t=>{
  const {store,gateway}=fixture(t),base=gateway.raw(),filename='abc123.png';
  fs.writeFileSync(path.join(gateway.directory,'images',filename),'fixture bytes');
  const row={kind:'chat',id:'picture',updated:'2026-11-29T00:00:00Z',value:{id:'picture',role:'assistant',text:'',images:[{filename}]}};
  const result=gateway.merge({deviceId:'p60',baseRows:base,rows:[...base,row]});
  assert.equal(result.images[0].name,filename);assert.match(result.images[0].sha256,/^[0-9a-f]{64}$/);
  assert.equal(store.get('chat','picture').images[0].filename,filename);
  row.value.images[0].filename='../any.png';assert.throws(()=>gateway.merge({deviceId:'p60',baseRows:base,rows:[...base,row]}),/对话图片格式/);
});
test('successful merge records its time without changing the shared revision',t=>{const {store,gateway}=fixture(t),base=gateway.raw(),first=gateway.merge({deviceId:'p60',rows:base,baseRows:base});assert.ok(Date.parse(store.get('mobile-sync-state','app').lastSync));assert.ok(!gateway.raw().some(row=>row.kind==='mobile-sync-state'));const second=gateway.merge({deviceId:'p60',rows:first.rows,baseRows:first.rows});assert.equal(first.revision,second.revision);store.put('job',{id:'active',status:'running'});assert.equal(gateway.merge({deviceId:'p60',rows:second.rows,baseRows:second.rows}).pullOnly,true);assert.ok(Date.parse(store.get('mobile-sync-state','app').lastSync));});
test('gateway merge commits both changes and retains a pre-merge snapshot',t=>{const {store,gateway}=fixture(t),base=gateway.raw(),phone=structuredClone(base);phone.find(r=>r.kind==='book').value.style='phone style';store.put('book',{...store.get('book','b1'),title:'desktop name'});const result=gateway.merge({deviceId:'p60',rows:phone,baseRows:base});assert.equal(result.conflicts,0);assert.equal(store.get('book','b1').title,'desktop name');assert.equal(store.get('book','b1').style,'phone style');assert.ok(fs.readdirSync(path.join(gateway.directory,'backups/mobile-sync')).length);});
test('active computer work accepts a read-only pull, rejects incoming writes atomically',t=>{const {store,gateway}=fixture(t),base=gateway.raw();store.put('job',{id:'active',status:'running'});assert.equal(gateway.merge({deviceId:'p60',rows:base,baseRows:base}).pullOnly,true);const changed=structuredClone(base);changed.find(r=>r.kind==='book').value.title='phone edit';assert.throws(()=>gateway.merge({deviceId:'p60',rows:changed,baseRows:base}),/任务正在运行/);assert.equal(store.get('book','b1').title,'book');});
test('lost relay response is reconciled by durable request id without another backend call',async t=>{const {store,gateway}=fixture(t);let calls=0;gateway.backend=async(method,route,p)=>{calls++;store.put('job',{id:'remote-job',type:p.type,requestId:p.requestId,status:'running',params:p});throw Error('response lost after accept');};const payload={method:'POST',route:'/api/jobs',payload:{type:'write',model:'gemini',bookId:'b1',requestId:'request-1',instruction:'fixture only'}};await assert.rejects(()=>gateway.relay(payload),/response lost/);assert.equal(gateway.all('mobile-receipt')[0].status,'uncertain');const retry=await gateway.relay(payload);assert.equal(retry.body.id,'remote-job');assert.equal(calls,1);assert.equal(gateway.poll({requestIds:['request-1']}).jobs[0].id,'remote-job');});
test('relay refuses unsupported providers and general-purpose proxy URLs',async t=>{const {gateway}=fixture(t);gateway.backend=()=>{throw Error('must not call');};for(const model of ['ds','claude-sonnet-4-6','gemini-4-argon','gemini-carbon'])await assert.rejects(()=>gateway.relay({method:'POST',route:'/api/jobs',payload:{type:'write',model,requestId:'a'}}),/Google/);await assert.rejects(()=>gateway.relay({method:'GET',route:'https://example.com/'}),/不允许/);await assert.rejects(()=>gateway.relay({method:'POST',route:'/api/settings',payload:{}}),/不允许/);});
test('relay advertises available Opus, preserves model choice for both phases, and rejects unavailable Opus before enqueueing',async t=>{
  const {gateway,store}=fixture(t);
  let cpa=true,calls=0;
  gateway.workstation=async()=>({ok:true,writers:{gemini:true,cpa}});
  gateway.backend=async(method,route,payload)=>{
    calls++;
    assert.equal(method,'POST');assert.equal(route,'/api/jobs');assert.equal(payload.model,'cpa');
    const job={id:'cpa-'+payload.type,requestId:payload.requestId,status:'queued',params:payload};
    store.put('job',job);
    return {status:200,body:job};
  };
  const submit=(type,requestId)=>gateway.relay({method:'POST',route:'/api/jobs',payload:{type,model:'cpa',bookId:'b1',requestId}});
  assert.deepEqual((await gateway.status()).writers,{gemini:true,cpa:true,planningWeb:false});
  for(const type of ['plan','write'])assert.equal((await submit(type,type)).body.params.model,'cpa');
  cpa=false;
  assert.equal((await gateway.status()).writers.cpa,false);
  assert.equal((await submit('write','unavailable')).status,409);
  assert.equal((await submit('write','write')).body.id,'cpa-write');
  assert.equal(calls,2);
});
test('a web planning relay stays opt-in and rejects an older workstation before submitting',async t=>{
  const {gateway}=fixture(t);
  let enabled=false,calls=0;
  gateway.workstation=async()=>({ok:true,writers:{gemini:true,...(enabled?{planningWeb:true}:{})}});
  gateway.backend=async(method,route,payload)=>{
    calls++;
    return {status:200,body:{id:'plan-from-phone',params:payload}};
  };
  const request={method:'POST',route:'/api/jobs',payload:{type:'plan',model:'gemini',bookId:'b1',requestId:'web',webResearch:true}};
  assert.equal((await gateway.relay(request)).status,409);assert.equal(calls,0);
  enabled=true;
  assert.equal((await gateway.status()).writers.planningWeb,true);
  assert.deepEqual((await gateway.relay(request)).body.params,request.payload);assert.equal(calls,1);
});
test('in-progress relay receipts survive gateway restart as uncertain instead of being replayed',t=>{const {gateway}=fixture(t);gateway.put('mobile-receipt',{id:'r1',status:'sending'});const reopened=new MobileGateway({directory:gateway.directory,port:1});assert.equal(reopened.all('mobile-receipt')[0].status,'uncertain');reopened.db.close();});

test('old APK resolve defers to fresh phone payload instead of returning stale-target 409',t=>{
  const {store,gateway}=fixture(t),base=gateway.raw(),phone=structuredClone(base);
  store.put('sync-conflict',{id:'old',recordKind:'chapter',recordId:'c1',path:['text'],status:'open',desktopValue:'outdated PC',phoneValue:'outdated phone'});
  store.put('chapter',{...store.get('chapter','c1'),text:'PC changed again'});phone.find(r=>r.kind==='chapter').value.text='Latest phone content';
  assert.equal(gateway.resolve({id:'old',choice:'phone'}).syncRequired,true);assert.equal(store.get('chapter','c1').text,'PC changed again');
  const result=gateway.merge({deviceId:'p60',rows:phone,baseRows:base});assert.equal(result.conflictPolicy,'phone');assert.equal(result.conflicts,0);assert.equal(store.get('chapter','c1').text,'Latest phone content');
  assert.throws(()=>gateway.resolve({id:'old',choice:'desktop'}),/采用手机/);
});
test('HTTP sync preserves large Chinese JSON split in the middle of multibyte characters',async t=>{
  const {store,gateway}=fixture(t),base=gateway.raw(),phone=structuredClone(base),text='雨后的故事🌙。'.repeat(12000);phone.find(r=>r.kind==='chapter').value.text=text;
  const bytes=Buffer.from(JSON.stringify({deviceId:'p60',rows:phone,baseRows:base})),chunks=[];for(let at=0;at<bytes.length;at+=16384)chunks.push(bytes.subarray(at,at+16384));
  const req=Readable.from(chunks);req.method='POST';req.headers={'x-novel-client':'studio'};let status,body;const res={writeHead(code){status=code;},end(value){body=JSON.parse(value);}};
  assert.equal(await gateway.handle(req,res,new URL('http://localhost/sync/merge')),true);assert.equal(status,200);assert.equal(body.conflicts,0);assert.equal(store.get('chapter','c1').text,text);
  const repeat=gateway.merge({deviceId:'p60',rows:body.rows,baseRows:body.rows});assert.equal(repeat.revision,body.revision);
});

test('phone mainline and request archives merge separately, and relay sees the selected rewrite',async t=>{
  const {store,gateway}=fixture(t),base=gateway.raw(),phone=structuredClone(base),created=new Date().toISOString();
  const selected={id:'phone-version',title:'手机稿',text:'手机选中的正文。',model:'gemini-carbon',nextOptions:[]};
  store.put('chapter',{...store.get('chapter','c1'),mainVersion:{...selected,id:'other-version',title:'电脑稿',text:'电脑选中的正文。'}});
  phone.find(r=>r.kind==='chapter').value.mainVersion=selected;
  gateway.merge({deviceId:'p60',rows:phone,baseRows:base});
  assert.deepEqual(store.get('chapter','c1').mainVersion,selected);
  assert.equal(store.get('chapter','c1').text,'shared');

  async function send(method,route,body){
    const req=Readable.from(body?[body]:[]);req.method=method;req.headers={'x-novel-client':'studio'};
    let response;await gateway.handle(req,{writeHead(code){response={code};},end(data){response.data=data;}},new URL(route,'http://localhost'));
    return response;
  }
  const original={contents:[{role:'user',parts:[{text:'手机续写要求🌙'}]}]},packed=gzipSync(JSON.stringify(original)),sha256=archiveHash(packed);
  const route='/sync/writing/blob/'+sha256;
  assert.equal((await send('POST',route,Buffer.from('tampered'))).code,409);
  assert.equal((await send('POST',route,packed)).code,200);
  assert.deepEqual((await send('GET',route)).data,packed);

  const request={id:'phone-request',bookId:'b1',number:1,input:'手机续写要求🌙',model:'gemini-hydrogen',created,sha256,size:packed.length};
  const old={id:'phone-old-request',bookId:'b1',number:2,input:'旧指令',model:'gemini',created};
  const current=gateway.writingRevision(),merged=gateway.mergeWriting({requests:[request,old],versions:[{...selected,bookId:'b1',chapterId:'c1',number:1,created}]});
  assert.notEqual(merged.revision,current);
  assert.deepEqual(readWritingRequest(store,store.get('write-request',request.id)),original);
  assert.equal(store.get('write-request',old.id).input,'旧指令');
  assert.ok(gateway.raw().every(r=>!['write-request','request-part','chapter-version'].includes(r.kind)));
  assert.throws(()=>gateway.mergeWriting({requests:[{...request,input:'conflicting request'}],versions:[]}),/内容不同/);

  gateway.workstation=async()=>({ok:true,writers:{gemini:true,'gemini-helium':true,'gemini-neon':true,'gemini-hydrogen':true,chapterRewrite:true}});
  gateway.backend=async(method,route,payload)=>({status:202,body:{id:'job',model:payload.model,mainline:store.get('chapter','c1').mainVersion.id}});
  const result=await gateway.relay({method:'POST',route:'/api/jobs',payload:{type:'rewrite',model:'gemini-hydrogen',bookId:'b1',chapterId:'c1',requestId:'remote-rewrite'}});
  assert.deepEqual(result.body,{id:'job',model:'gemini-hydrogen',mainline:selected.id});
});
