import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,initialize} from '../src/store.mjs';
import {Studio} from '../src/service.mjs';
import {LOCAL_DEFAULTS,LOCAL_CHECKPOINTS,localImageCatalog,normalizeLocalImage} from '../src/local-images.mjs';
import {localArtPage,localArtDetail} from '../public/local-art.js';

const catalog={...localImageCatalog('missing-fixture-path'),ready:true,checkpoints:LOCAL_CHECKPOINTS.map(c=>({...c,available:true})),defaults:LOCAL_DEFAULTS};
function fixture(image){
  const store=new Store(':memory:');initialize(store);const calls=[];
  const studio=new Studio(store,{}, {localImageCatalog:()=>catalog,writer:async()=>{throw Error('Local images must not call a writer');},localImage:async(p,options)=>{
    calls.push({parameters:structuredClone(p),checkpoint:options.checkpoint});if(image)return image(p,options);
    options.onProgress('本地绘制 · 25/25 步');
    return picture(p,options);
  }});studio.stopped=true;studio.manager=async()=>{throw Error('Local images must not call manager/subscription');};
  return {store,studio,calls:()=>calls};
}
function picture(p,{checkpoint}){return {filename:`fixture-${checkpoint}.png`,parameters:p,model:'local',prompt:p.prompt,size:[p.width,p.height],elapsedMs:123};}
async function run(studio,params={}){const j=studio.enqueue('localImage',params);studio.stopped=false;await studio.pump();studio.stopped=true;return studio.store.get('job',j.id);}

test('local parameters bound GPU work and discard obsolete model overrides; random seed becomes durable',()=>{
  for(const patch of [{sampler:'$(anything)'},{width:8192,height:8192},{steps:61},{steps:5.1},{cfg:'NaN'},{seed:-1},{seed:4294967296},{seed:' '},{prompt:''},{offload:'none'}])assert.throws(()=>normalizeLocalImage(patch,catalog));
  assert.throws(()=>normalizeLocalImage({}, {...catalog,ready:false}),/未就绪/);
  const a=normalizeLocalImage({seed:'0'},catalog);assert.equal(a.seed,0);
  const b=normalizeLocalImage({seed:''},catalog);assert.ok(Number.isInteger(b.seed)&&b.seed>=0&&b.seed<=4294967295);assert.equal(normalizeLocalImage(b,catalog).seed,b.seed);
  const prompt='literal "quote" $(Write-Output hello) `nothing`';assert.equal(normalizeLocalImage({prompt},catalog).prompt,prompt);
  const legacy=normalizeLocalImage({lora:'../../secret.safetensors',weight:0.8,checkpoint:'other-model'},catalog);
  for(const key of ['lora','weight','checkpoint'])assert.equal(key in legacy,false);
  assert.equal(normalizeLocalImage({qualityTags:false},catalog).qualityTags,true);
});

test('manual generation runs 1200 then 1600 with identical parameters, saves both and never calls a model API',async()=>{
  const {store,studio,calls}=fixture(),before=structuredClone(store.get('memory','current'));
  const job=await run(studio,{prompt:'cafe portrait',seed:'0',requestId:'manual-one'});
  assert.equal(job.status,'done');assert.deepEqual(calls().map(c=>c.checkpoint),['1200','1600']);assert.deepEqual(calls()[0].parameters,calls()[1].parameters);assert.equal(store.all('local-image').length,2);
  assert.deepEqual(job.result.images.map(i=>i.checkpoint.id),['1200','1600']);
  assert.equal(store.all('local-image')[0].parameters.seed,0);assert.equal(store.all('local-image')[0].parameters.prompt,'cafe portrait');
  assert.equal(store.all('ledger').length,2);for(const l of store.all('ledger')){assert.equal(l.cost.basis,'local');assert.equal(l.usage,null);assert.equal(l.cost.usd,null);assert.equal(l.status,'done');}
  assert.deepEqual(store.get('memory','current'),before);assert.equal(store.all('replay').length,0);assert.equal(store.all('book').length,0);
  assert.equal(studio.enqueue('localImage',{requestId:'manual-one'}).id,job.id);assert.equal(calls().length,2);store.close();
});

test('random seed is shared and first image is committed before the second starts',async()=>{
  let f;f=fixture(async(p,options)=>{
    if(options.checkpoint==='1600'){
      assert.equal(f.store.all('local-image').length,1);
      assert.equal(f.store.all('job')[0].result.images[0].checkpoint.id,'1200');
      assert.equal(f.store.all('ledger').filter(l=>l.status==='done').length,1);
    }
    await new Promise(resolve=>setImmediate(resolve));return picture(p,options);
  });
  const job=await run(f.studio,{seed:''});assert.equal(job.status,'done');
  assert.equal(f.calls()[0].parameters.seed,job.params.seed);assert.equal(f.calls()[1].parameters.seed,job.params.seed);f.store.close();
});

test('manual chapter attachment preserves existing GPT images and rejects foreign chapter targets',async()=>{
  const {store,studio}=fixture(),book=studio.createBook({title:'第一本'}),other=studio.createBook({title:'第二本'});
  const c=studio.importChapter(book.id,{text:'正文',title:'第一章'}),original={id:'original',filename:'original.png',model:'subscription'};
  store.put('chapter',{...c,images:[original]});
  assert.throws(()=>studio.enqueue('localImage',{chapterId:c.id,bookId:other.id}),/不属于/);
  assert.throws(()=>studio.enqueue('localImage',{chapterId:'missing'}),/已完成/);
  assert.equal(store.all('job').length,0);
  const j=await run(studio,{chapterId:c.id});assert.equal(j.bookId,book.id);
  assert.deepEqual(studio.chapters(book.id)[0].images[0],original);assert.equal(studio.chapters(book.id)[0].images.length,3);
  for(const img of store.all('local-image'))assert.equal(img.chapterId,c.id);assert.equal(store.all('job').filter(j=>j.type==='images').length,0);store.close();
});

test('failed and cancelled local generation publishes no image and retains cost category',async()=>{
  const failed=fixture(async()=>{throw Error('显存不足');});
  assert.equal((await run(failed.studio)).status,'failed');assert.equal(failed.store.all('local-image').length,0);assert.equal(failed.store.all('ledger')[0].cost.basis,'local');failed.store.close();
  let entered;const started=new Promise(r=>entered=r);
  const f=fixture((_p,{signal})=>new Promise((_resolve,reject)=>{signal.addEventListener('abort',()=>reject(Error('stopped')));entered();}));
  const j=f.studio.enqueue('localImage',{});f.studio.stopped=false;const pumping=f.studio.pump();await started;f.studio.cancel(j.id);await pumping;f.studio.stopped=true;
  assert.equal(f.store.get('job',j.id).status,'cancelled');assert.equal(f.store.all('local-image').length,0);assert.equal(f.store.all('ledger')[0].status,'cancelled');f.store.close();
});

test('failed or cancelled 1600 preserves the completed 1200 image, chapter attachment and ledger',async()=>{
  for(const cancel of [false,true]){
    let entered;const started=new Promise(resolve=>entered=resolve);
    const f=fixture(async(p,options)=>{
      if(options.checkpoint==='1200')return picture(p,options);
      if(!cancel)throw Error('second model failed');
      return new Promise((_resolve,reject)=>{options.signal.addEventListener('abort',()=>reject(Error('stopped')));entered();});
    });
    const book=f.studio.createBook({title:'保留第一张'}),chapter=f.studio.importChapter(book.id,{text:'正文',title:'第一章'});
    const j=f.studio.enqueue('localImage',{chapterId:chapter.id});f.studio.stopped=false;const pumping=f.studio.pump();
    if(cancel){await started;f.studio.cancel(j.id);}await pumping;f.studio.stopped=true;
    const job=f.store.get('job',j.id);assert.equal(job.status,cancel?'cancelled':'failed');assert.match(job.error,/已保留/);
    assert.equal(job.result.images.length,1);assert.equal(job.result.images[0].checkpoint.id,'1200');
    assert.equal(f.store.all('local-image').length,1);assert.equal(f.studio.chapters(book.id)[0].images.length,1);
    const ledger=f.store.all('ledger');assert.equal(ledger.length,2);assert.equal(ledger.find(l=>l.checkpoint==='1200').status,'done');assert.equal(ledger.find(l=>l.checkpoint==='1600').status,cancel?'cancelled':'failed');f.store.close();
  }
});

test('gallery displays fixed pair in execution order and still opens legacy LoRA details',async()=>{
  const f=fixture();await run(f.studio);const images=f.store.all('local-image').reverse();
  const html=localArtPage({...catalog,images},{lora:'old',weight:0.8},{jobs:[]});
  assert.ok(html.indexOf('/assets/fixture-1200.png')<html.indexOf('/assets/fixture-1600.png'));
  assert.doesNotMatch(html,/name="(?:weight|lora|checkpoint|qualityTags)"/);assert.match(html,/依次生成两张/);assert.match(html,/固定质量前缀/);
  const old={...images[0],checkpoint:undefined,parameters:{...images[0].parameters,lora:'old.safetensors',weight:0.8}};
  assert.match(localArtDetail(old,catalog),/历史 LoRA · old.safetensors · 强度 0.8/);f.store.close();
});
