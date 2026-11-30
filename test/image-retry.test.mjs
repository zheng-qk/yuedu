import test from 'node:test';
import assert from 'node:assert/strict';
import {Studio} from '../src/service.mjs';
import {Store,initialize} from '../src/store.mjs';
import {recoverImages} from '../src/image-recovery.mjs';
import {reselectImagePlan,addImageScenes,sceneSelectionContext} from '../src/image-scenes.mjs';
import {queueView} from '../src/job-queue.mjs';
import {jobMessage,imageFailures} from '../public/job-feedback.js';
import {decodeImageResult,parseImageResponse,retryableImage,ImageResponseError} from '../src/image-output.mjs';

const initial=[{title:'窗边读书',prompt:'丫丫在窗边看书。'},{title:'庭院喝茶',prompt:'丫丫与邦邦在庭院喝茶。'}];
const alternative=[{title:'湖边散步',prompt:'丫丫与邦邦穿着外套，在湖边散步。'},{title:'书房工作',prompt:'丫丫穿着衬衫，在书房用电脑处理工作。'}];
const third=[{title:'餐厅早餐',prompt:'丫丫与邦邦穿着整齐，在餐厅吃早餐。'}];
function fixture(t,image,{batches=[initial,alternative,third]}={}){
  const store=new Store(':memory:');initialize(store);const managerPrompts=[];
  const studio=new Studio(store,{}, {writer:async()=>{throw Error('No paid writers');},subscriptionImage:image});studio.stopped=true;
  studio.manager=async(_j,prompt)=>{managerPrompts.push(prompt);return JSON.stringify({chapterTitle:"日常的温度",scenes:batches[managerPrompts.length-1]||[]});};
  const b=studio.createBook({title:'重试测试'}),chapter=studio.importChapter(b.id,{title:'第一章',text:'丫丫先在窗边读了一会儿书，和邦邦在庭院喝茶。他们还穿着外套在湖边散步。丫丫穿着衬衫在书房用电脑处理工作。第二天两人衣着整齐，在餐厅吃早餐。'});
  t.after(async()=>{await studio.stop();store.close();});return {store,studio,chapter,managerPrompts,managers:()=>managerPrompts.length};
}
async function run(studio){studio.stopped=false;await studio.pump();studio.stopped=true;}
const image=n=>({filename:'fixture-'+n+'.png',model:'subscription',usage:null});

const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6GAAAAABJRU5ErkJggg==';
const response=b64_json=>({data:[{b64_json}]});
const sseFrame=event=>'data: '+JSON.stringify(event)+'\r\n\r\n';
test('image transport reads JSON and completed streams and rejects partial-only streams',()=>{
  const headers={status:200,contentType:'application/json',requestId:'req_fixture'};
  assert.deepEqual(parseImageResponse(Buffer.from(JSON.stringify(response(pixel))),headers),response(pixel));
  const partial=sseFrame({type:'image_edit.partial_image',b64_json:'preview'});
  const final=sseFrame({type:'image_edit.completed',b64_json:pixel,usage:{output_tokens:20}});
  const result=parseImageResponse(Buffer.from(partial+final),headers);
  assert.equal(decodeImageResult(result).ext,'png');assert.deepEqual(result.usage,{output_tokens:20});
  assert.throws(()=>parseImageResponse(Buffer.from(partial+'data: [DONE]\n\n'),headers),/未收到最终图片/);
  const denied=parseImageResponse(Buffer.from(sseFrame({type:'error',code:'moderation_blocked'})),headers);
  assert.throws(()=>decodeImageResult(denied),error=>/moderation_blocked/.test(error.message)&&!retryableImage(error));
});

test('image transport diagnoses a web page separately and stores no response text',()=>{
  assert.throws(()=>parseImageResponse(Buffer.from('<html>private content</html>'),{status:200,contentType:'text/html',requestId:'req_fixture'}),error=>{
    assert.match(error.message,/返回网页.*HTTP 200.*text\/html.*req_fixture/);
    assert.doesNotMatch(error.message,/private content/);return !retryableImage(error);
  });
  assert.throws(()=>parseImageResponse(Buffer.from('{bad input'),{status:200,contentType:'application/json'}),error=>retryableImage(error)&&/不是有效的 JSON/.test(error.message)&&!error.message.includes('bad input'));
});

test('image response validation rejects absent, disguised and truncated image data',()=>{
  const {bytes,ext}=decodeImageResult(response(pixel));assert.equal(ext,'png');
  for(const invalid of [{},response('?!'),response('YWJj'),response(bytes.subarray(0,-12).toString('base64'))]){
    assert.throws(()=>decodeImageResult(invalid),ImageResponseError);
  }
});

test('invalid tool JSON feeds a diagnostic to the next scene selection before any image call',async t=>{
  let selections=0,images=0;const f=fixture(t,async()=>{assert.equal(selections,2);return image(++images);});
  f.studio.manager=async(_j,prompt,_signal,options)=>{
    assert.equal(options.imagePlan,true);assert.match(prompt,/submit_image_plan/);
    if(++selections===1)return '{"chapterTitle":}';
    assert.match(prompt,/JSON 语法错误/);
    return JSON.stringify({chapterTitle:'日常的温度',scenes:[initial[0]]});
  };
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,count:1,referenceIds:[]});await run(f.studio);
  assert.equal(f.store.get('job',j.id).status,'done');assert.equal(images,1);
});

test('direct chat retries invalid provider data and records the saved image before returning success',async t=>{
  let calls=0;const f=fixture(t,async()=>{
    decodeImageResult(response(++calls===1?'YWJj':pixel));return {filename:'abc.png',usage:null};
  });
  const j=f.studio.enqueue('chat',{message:'画一张小镇的雨夜'}), result=await f.studio.chatImage(j,j.params.message,new AbortController().signal);
  assert.deepEqual(result,{ok:true,filename:'abc.png'});
  assert.deepEqual(f.store.get('chat','image-'+j.id).images,[{filename:'abc.png',title:'生成的图片'}]);
  assert.equal(calls,2);assert.equal(f.store.all('ledger').filter(entry=>entry.status==='done').length,1);
});

test('failed second image selects a new scene once and preserves the successful image and charges',async t=>{
  const calls=[];const f=fixture(t,async(prompt,refs)=>{calls.push({prompt,refs});if(calls.length>=2&&calls.length<=5)throw Error('HTTP 503');return image(calls.length);});
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,bookId:f.chapter.bookId,count:2,referenceIds:[]});await run(f.studio);
  let job=f.store.get('job',j.id);assert.equal(job.status,'failed');assert.equal(job.result.images.length,1);assert.equal(job.imagePlan.scenes.length,2);
  const original=f.store.get('chapter',f.chapter.id).images[0];assert.equal(f.studio.imageStatus(job).imageCount,1);
  const retry=f.studio.retryImages(j.id,{requestId:'retry-one'});assert.equal(retry.imagePlan.scenes.length,1);
  assert.equal(f.studio.retryImages(j.id,{requestId:'retry-one'}).id,j.id);
  assert.equal(f.studio.retryImages(j.id,{requestId:'another-click'}).id,j.id);await run(f.studio);
  job=f.store.get('job',j.id);assert.equal(job.status,'done');assert.equal(calls.length,6);assert.equal(f.managers(),2);
  assert.equal(calls[1].prompt,calls[2].prompt);assert.notEqual(calls[1].prompt,calls[5].prompt);assert.deepEqual(calls[1].refs,calls[5].refs);
  assert.match(calls[5].prompt,/湖边散步/);assert.match(calls[5].prompt,/9:16/);
  assert.equal(job.result.images.length,2);assert.equal(job.attempts[0].status,'failed');
  assert.equal(job.imagePlan.excludedScenes[0].scenePrompt,initial[1].prompt);
  assert.deepEqual(job.imagePlan.scenes.map(s=>s.index),[0,1]);assert.match(f.managerPrompts[1],/窗边读书/);assert.match(f.managerPrompts[1],/庭院喝茶/);
  assert.deepEqual(f.store.get('chapter',f.chapter.id).images[0],original);assert.equal(f.store.get('chapter',f.chapter.id).images.length,2);
  assert.equal(f.store.all('ledger').length,6);assert.equal(f.studio.retryImages(j.id,{requestId:'retry-one'}).status,'done');
  assert.throws(()=>f.studio.retryImages(j.id,{requestId:'new-after-done'}),/仅可重试/);assert.equal(calls.length,6);
});

test('first-image failure replaces both unfinished scenes and keeps their old prompts as history',async t=>{
  const calls=[];const f=fixture(t,async prompt=>{calls.push(prompt);if(calls.length<=4)throw Error('fetch failed');return image(calls.length);});
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,count:2,referenceIds:[]});await run(f.studio);
  const oldPlan=f.store.get('job',j.id).imagePlan;
  const retry=f.studio.retryImages(j.id,{requestId:'first-failure'});assert.equal(retry.imagePlan.scenes.length,0);await run(f.studio);
  const job=f.store.get('job',j.id);assert.equal(job.status,'done');assert.equal(calls.length,6);assert.equal(f.managers(),2);
  assert.deepEqual(job.imagePlan.scenes.map(s=>s.scenePrompt),alternative.map(s=>s.prompt));
  assert.deepEqual(job.imagePlan.excludedScenes.map(s=>s.prompt),oldPlan.scenes.map(s=>s.prompt));
  assert.deepEqual(oldPlan.scenes.map(s=>s.scenePrompt),initial.map(s=>s.prompt));
});

test('legacy second-image failure preserves the saved image but replaces the failed prompt',async t=>{
  const calls=[];const f=fixture(t,async prompt=>{calls.push(prompt);return image(2);},{batches:[alternative]});
  const old={id:'old',type:'images',status:'failed',bookId:f.chapter.bookId,params:{chapterId:f.chapter.id,count:2,referenceIds:[]},created:'2026-10-24T00:00:00.000Z',started:'2026-10-24T00:00:01.000Z',ended:'2026-10-24T00:02:00.000Z',progress:'订阅生图 · 2/2',partial:'原来的第二张提示词',error:'moderation_blocked'};
  const saved={id:'saved',...image(1),prompt:'第一张提示词',title:'第一张',references:[],created:'2026-10-24T00:01:00.000Z'};
  f.store.put('chapter',{...f.chapter,images:[saved]});f.store.put('job',old);
  for(const [id,status] of [['charge1','done'],['charge2','failed']])f.store.put('ledger',{id,jobId:'old',model:'subscription',kind:'image',status});
  const before=structuredClone(f.store.get('job','old'));assert.equal(f.studio.imageStatus(old).imageCount,1);assert.deepEqual(f.store.get('job','old'),before);
  f.studio.retryImages('old',{requestId:'legacy-retry'});await run(f.studio);
  const job=f.store.get('job','old');assert.equal(job.status,'done');assert.equal(calls.length,1);assert.match(calls[0],/湖边散步/);assert.equal(f.managers(),1);
  assert.ok(!f.managerPrompts[0].includes(old.partial));assert.equal(job.imagePlan.excludedScenes[0].prompt,old.partial);
  assert.equal(f.store.get('chapter',f.chapter.id).images.length,2);assert.deepEqual(f.store.get('chapter',f.chapter.id).images[0],saved);
});

test('unverifiable legacy images never silently regenerate successful work',()=>{
  const job={id:'ambiguous',params:{count:2},created:'2026-10-24T00:00:00Z',status:'failed'};
  assert.throws(()=>recoverImages(job,{images:[]},[{jobId:job.id,model:'subscription',kind:'image',status:'done'}],[]),/无法准确对应/);
});

test('moderation stays explicit; only a manual retry selects a different benign daily-life scene',async t=>{
  const calls=[];const f=fixture(t,async prompt=>{calls.push(prompt);throw Error('HTTP 400 moderation_blocked safety_violations=[sexual]');});
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,count:1,referenceIds:[]});await run(f.studio);
  await f.studio.pump();assert.equal(calls.length,1);let job=f.store.get('job',j.id);assert.match(jobMessage(job),/内容审核/);
  const html=imageFailures([{...job,...f.studio.imageStatus(job)}]);assert.match(html,/换个场景重试/);assert.match(html,/普通日常场景/);
  f.studio.retryImages(j.id,{requestId:'explicit-manual'});await run(f.studio);job=f.store.get('job',j.id);
  assert.equal(calls.length,2);assert.notEqual(calls[0],calls[1]);assert.equal(f.managers(),2);assert.equal(job.status,'failed');
  assert.equal(job.imagePlan.dailyLifeOnly,true);assert.match(f.managerPrompts[1],/人物衣着完整/);assert.match(f.managerPrompts[1],/不要尝试规避审核/);
  assert.ok(!sceneSelectionContext(job.imagePlan).includes(initial[0].prompt));
  // A late transport confirmation of the same click does not become another scene retry.
  assert.equal(f.studio.retryImages(j.id,{requestId:'explicit-manual'}).status,'failed');await f.studio.pump();assert.equal(calls.length,2);
});

test('retry returns to the end of its own queue rather than jumping ahead using the old creation time',async t=>{
  const f=fixture(t,async()=>{throw Error('HTTP 503');});
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,count:1,referenceIds:[]});await run(f.studio);
  f.studio.enqueue('chat',{message:'先提交的对话'});f.studio.retryImages(j.id,{requestId:'queued-retry'});
  assert.equal(queueView(f.store.get('job',j.id),f.store.all('job')).queue.ahead,1);
});

test('cancelling the second image preserves the first and replaces only the unfinished scene',async t=>{
  const calls=[];let entered;const waiting=new Promise(resolve=>entered=resolve);
  const f=fixture(t,async(prompt,_refs,{signal})=>{calls.push(prompt);if(calls.length===2)return new Promise((_resolve,reject)=>{signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true});entered();});return image(calls.length);});
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,count:2,referenceIds:[]});
  f.studio.stopped=false;const pumping=f.studio.pump();await waiting;f.studio.cancel(j.id);await pumping;f.studio.stopped=true;
  assert.equal(f.store.get('job',j.id).status,'cancelled');assert.equal(f.store.get('job',j.id).result.images.length,1);
  f.studio.retryImages(j.id,{requestId:'resume-cancelled'});await run(f.studio);
  assert.equal(calls.length,3);assert.equal(f.store.get('job',j.id).status,'done');assert.equal(f.store.get('chapter',f.chapter.id).images.length,2);
  assert.notEqual(calls[1],calls[2]);assert.equal(f.managers(),2);
});

test('an interrupted task with all images committed finishes without generating again',async t=>{
  let calls=0;const f=fixture(t,async()=>image(++calls));
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,count:2,referenceIds:[]});await run(f.studio);
  f.studio.patchJob(j.id,{status:'interrupted',error:'connection ended after saved result'});
  f.studio.retryImages(j.id,{requestId:'recover-committed'});await run(f.studio);
  assert.equal(calls,2);assert.equal(f.managers(),1);assert.equal(f.store.get('job',j.id).status,'done');
});

test('multiple manual retries exclude every previous scene, not just the most recent failure',async t=>{
  const calls=[];const f=fixture(t,async prompt=>{calls.push(prompt);if(calls.length<9)throw Error('HTTP 503');return image(calls.length);});
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,count:1,referenceIds:[]});await run(f.studio);
  for(const requestId of ['new-scene-1','new-scene-2']){f.studio.retryImages(j.id,{requestId});await run(f.studio);}
  const job=f.store.get('job',j.id);assert.equal(job.status,'done');assert.equal(new Set(calls).size,3);assert.equal(f.managers(),3);
  assert.deepEqual(job.imagePlan.excludedScenes.map(s=>s.title),[initial[0].title,alternative[0].title]);
  assert.match(f.managerPrompts[2],/窗边读书/);assert.match(f.managerPrompts[2],/湖边散步/);
});

for(const duplicate of [{title:'只是改名',prompt:' 丫丫在窗边看书！ '},{title:initial[0].title,prompt:'同一个窗边阅读场景，只换了机位。'}])test('repeated scene is stopped before another image request ('+duplicate.title+')',async t=>{
  let calls=0;const f=fixture(t,async()=>{calls++;throw Error('HTTP 503');},{batches:[initial,...Array(4).fill([duplicate])]});
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,count:1,referenceIds:[]});await run(f.studio);
  f.studio.retryImages(j.id,{requestId:'duplicate-scene'});await run(f.studio);
  const job=f.store.get('job',j.id);assert.equal(calls,4);assert.equal(job.status,'failed');assert.match(job.error,/又选中了此前的画面/);
  assert.equal(job.imagePlan.scenes.length,0);assert.equal(job.imagePlan.excludedScenes.length,1);
});

test('too few replacement scenes do not silently reduce the requested image count',async t=>{
  let calls=0;const f=fixture(t,async()=>{calls++;throw Error('HTTP 503');},{batches:[initial,...Array(4).fill([alternative[0]])]});
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,count:2,referenceIds:[]});await run(f.studio);
  f.studio.retryImages(j.id,{requestId:'incomplete-scene-plan'});await run(f.studio);
  const job=f.store.get('job',j.id);assert.equal(job.status,'failed');assert.match(job.error,/未选出足够/);assert.equal(job.imagePlan.total,2);assert.equal(calls,4);
});

test('a transient second-image error retries once with the same prompt and keeps the first image',async t=>{
  const calls=[];const f=fixture(t,async(prompt,refs)=>{calls.push({prompt,refs});if(calls.length===2)throw Error('HTTP 503');return image(calls.length);});
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,count:2,referenceIds:[]});await run(f.studio);
  const job=f.store.get('job',j.id);assert.equal(job.status,'done');assert.equal(calls.length,3);assert.equal(f.managers(),1);
  assert.deepEqual(calls[1],calls[2]);assert.equal(job.result.images.length,2);assert.equal(job.result.images[0].filename,'fixture-1.png');
  assert.equal(f.store.all('ledger').filter(l=>l.status==='failed').length,1);assert.equal(f.store.all('ledger').filter(l=>l.status==='done').length,2);
  assert.equal(job.lastImageRetry.sceneIndex,1);await f.studio.pump();assert.equal(calls.length,3);
});

test('cancelling during automatic retry delay prevents the second provider request',async t=>{
  let calls=0,started;const entered=new Promise(resolve=>started=resolve);
  const f=fixture(t,async()=>{calls++;started();throw Error('HTTP 503');});
  const j=f.studio.enqueue('images',{chapterId:f.chapter.id,count:1,referenceIds:[]});f.studio.stopped=false;const running=f.studio.pump();await entered;
  while(!f.store.get('job',j.id).lastImageRetry)await new Promise(resolve=>setImmediate(resolve));
  f.studio.cancel(j.id);await running;f.studio.stopped=true;
  assert.equal(calls,1);assert.equal(f.store.get('job',j.id).status,'cancelled');assert.equal(f.store.get('chapter',f.chapter.id).images.length,0);
});

test('replacement scenes fill unoccupied indices even if the successful image is not a prefix',()=>{
  const original={total:2,scenes:initial.map((s,index)=>({index,title:s.title,scenePrompt:s.prompt,prompt:s.prompt})),referenceNames:[]};
  const retry=reselectImagePlan(original,[{sceneIndex:1}],'HTTP 503');
  const plan=addImageScenes(retry,[alternative[0]],[]);
  assert.deepEqual(plan.scenes.map(s=>s.index),[0,1]);assert.equal(plan.scenes[1].prompt,initial[1].prompt);assert.equal(plan.scenes[0].scenePrompt,alternative[0].prompt);
});

