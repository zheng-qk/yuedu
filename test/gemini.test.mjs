import test from 'node:test';
import assert from 'node:assert/strict';
import {config} from '../src/config.mjs';
import {geminiEndpoint,geminiUsage} from '../src/gemini.mjs';
import {createReplay,buildTurn,writerBody,estimateCost} from '../src/requests.mjs';
import {writer} from '../src/providers.mjs';
import {Store,initialize} from '../src/store.mjs';
import {Studio,cleanError} from '../src/service.mjs';
import {jobMessage} from '../public/job-feedback.js';

const book={id:'book',epoch:'epoch',title:'海边的家',premise:'成年夫妻的日常',style:'自然细腻'};
const memory={version:0,cards:[],summaries:[]};
function eventsResponse(events){
  const bytes=new TextEncoder().encode(events.map(e=>`data: ${JSON.stringify(e)}\r\n\r\n`).join(''));
  return new Response(new ReadableStream({start(controller){for(let i=0;i<bytes.length;i+=7)controller.enqueue(bytes.slice(i,i+7));controller.close();}}));
}

test('published Google routes and global rates keep Carbon billing read-only',()=>{
  const usage={prompt_tokens:1000000,prompt_cache_hit_tokens:400000,completion_tokens:100000};
  for(const [model,id,usd] of [['gemini','gemini-4-argon',4.48],['gemini-helium','gemini-helium',1.68],['gemini-hydrogen','gemini-4-hydrogen',1.68],['gemini-neon','gemini-4-neon',3.36]]){
    assert.ok(geminiEndpoint('123456789',model).endsWith('/'+id+':streamGenerateContent?alt=sse'));
    assert.equal(estimateCost(model,usage,new Date('2026-12-20')).usd,usd);
  }
  assert.throws(()=>geminiEndpoint('123456789','gemini-carbon'));
  assert.equal(estimateCost('gemini-carbon',usage,new Date('2026-12-20')).usd,4.48);
});

test('Gemini uses project-scoped global native requests without explicit caching or sampling parameters',()=>{
  assert.equal(geminiEndpoint('123456789'),'https://aiplatform.googleapis.com/v1/projects/123456789/locations/global/publishers/google/models/gemini-4-argon:streamGenerateContent?alt=sse');
  assert.match(geminiEndpoint('novel-project-123'),/\/locations\/global\//);
  for(const project of ['', '../other', 'project?key=secret', 'https://example.com'])assert.throws(()=>geminiEndpoint(project),/项目/);
  const replay=createReplay(book,memory,'gemini'),turn=buildTurn(replay,book,[],memory,'聊聊开篇',{mode:'plan'}),body=writerBody(replay,turn,32768);
  assert.deepEqual(body.systemInstruction,{parts:[{text:replay.system}]});
  assert.equal(body.contents[0].role,'user');assert.match(body.contents[0].parts[0].text,/构思阶段/);
  assert.deepEqual(body.generationConfig,{maxOutputTokens:32768,thinkingConfig:{thinkingLevel:'HIGH'}});
  const writing=buildTurn(replay,book,[],memory,'写第一章',{mode:'write'});
  assert.equal(writerBody(replay,writing,32768).generationConfig.thinkingConfig.thinkingLevel,'MEDIUM');
  for(const key of ['model','messages','provider','cache_control','cachedContent','temperature','tools'])assert.equal(body[key],undefined);
});

test('Gemini streaming preserves all native signatures, separates thoughts, and consumes cumulative usage once',async()=>{
  const original=config.geminiProject;config.geminiProject='123456789';
  const parts=[{text:'思考摘要',thought:true},{text:'第九章\n海风'}, {text:'拂过窗帘。',thoughtSignature:'SIGNED_TEXT'}, {text:'',thoughtSignature:'EMPTY_SIGNED_PART'}];
  const seen=[],usageSnapshots=[];
  try{
    const result=await writer('gemini',{contents:[]},{secrets:{gemini:'google-fixture',openrouter:'never-send',deepseek:'never-send'},onDelta:d=>seen.push(d),onUsage:u=>usageSnapshots.push(u),fetcher:async(url,options)=>{
      assert.equal(url,geminiEndpoint('123456789'));assert.equal(options.headers['x-goog-api-key'],'google-fixture');
      assert.equal(options.headers.Authorization,undefined);assert.equal(options.headers['anthropic-version'],undefined);assert.ok(!url.includes('google-fixture'));
      return eventsResponse([
        {usageMetadata:{trafficType:'ON_DEMAND'}},
        {responseId:'gemini-response',candidates:[{index:0,content:{role:'model',parts:parts.slice(0,2)}}],usageMetadata:{promptTokenCount:12000,cachedContentTokenCount:8192,candidatesTokenCount:3}},
        {candidates:[{index:0,content:{role:'model',parts:parts.slice(2,3)}}]},
        {candidates:[{index:0,content:{role:'model',parts:parts.slice(3)},finishReason:'STOP'}]},
        {usageMetadata:{promptTokenCount:12000,cachedContentTokenCount:8192,candidatesTokenCount:12,thoughtsTokenCount:50,totalTokenCount:12062}},
        {usageMetadata:{trafficType:'ON_DEMAND'}}
      ]);
    }});
    assert.equal(result.text,'第九章\n海风拂过窗帘。');assert.equal(seen.join(''),result.text);
    assert.deepEqual(result.assistant,{role:'model',parts});assert.equal(result.stop,'stop');assert.equal(result.requestId,'gemini-response');
    assert.equal(result.usage.prompt_tokens,12000);assert.equal(result.usage.prompt_cache_hit_tokens,8192);assert.equal(result.usage.prompt_cache_miss_tokens,3808);
    assert.equal(result.usage.completion_tokens,62);assert.equal(result.usage.visible_output_tokens,12);assert.equal(result.usage.reasoning_tokens,50);
    assert.equal(result.usage.trafficType,'ON_DEMAND');
    assert.equal(usageSnapshots.length,3);assert.equal(usageSnapshots[0].prompt_tokens,12000);assert.equal(usageSnapshots.at(-1).candidatesTokenCount,12);
  }finally{config.geminiProject=original;}
});

test('online planning reads Google search and URL status across chunks without retaining provider metadata',async()=>{
  const original=config.geminiProject;config.geminiProject='123456789';
  const tools=[{googleSearch:{}},{urlContext:{}}];
  const events=[
    {candidates:[{content:{parts:[{text:'构思可用的事实'}]},groundingMetadata:{
      groundingChunks:[{web:{uri:'https://example.com/search-result'}}],
      searchEntryPoint:{renderedContent:'PROVIDER_WIDGET'}
    }}]},
    {candidates:[{finishReason:'STOP',urlContextMetadata:{urlMetadata:[
      {retrievedUrl:'https://example.com/page',urlRetrievalStatus:'URL_RETRIEVAL_STATUS_SUCCESS'}
    ]}}]}
  ];
  try{
    const result=await writer('gemini',{tools},{secrets:{gemini:'fixture'},fetcher:async()=>eventsResponse(events)});
    assert.equal(result.text,'构思可用的事实');
    assert.deepEqual(result.web,{searched:true,read:true});
    assert.doesNotMatch(JSON.stringify(result),/example\.com|PROVIDER_WIDGET/);
  }finally{config.geminiProject=original;}
});

test('Gemini disconnect, blocked finish, and HTTP errors preserve available usage and never leak its key',async()=>{
  const original=config.geminiProject;config.geminiProject='123456789';
  try{
    const partial={candidates:[{content:{parts:[{text:'未写完'}]}}],usageMetadata:{promptTokenCount:9000,cachedContentTokenCount:6144,candidatesTokenCount:3}};
    await assert.rejects(writer('gemini',{}, {secrets:{gemini:'key'},fetcher:async()=>eventsResponse([partial])}),e=>e.partial==='未写完'&&e.usage.prompt_cache_hit_tokens===6144&&/连接提前结束/.test(e.message));
    await assert.rejects(writer('gemini',{}, {secrets:{gemini:'key'},fetcher:async()=>eventsResponse([partial,{candidates:[{finishReason:'SAFETY'}]}])}),e=>/SAFETY/.test(e.message)&&e.usage.prompt_tokens===9000);
    const key='AQ.'+'z'.repeat(40);
    await assert.rejects(writer('gemini',{}, {secrets:{gemini:key},fetcher:async()=>new Response(JSON.stringify({error:{message:'invalid '+key}}),{status:403})}),e=>/HTTP 403/.test(e.message)&&!e.message.includes(key));
    await assert.rejects(writer('gemini',{}, {secrets:{gemini:key},fetcher:async()=>{throw new DOMException('The operation timed out','TimeoutError');}}),e=>e.name==='TimeoutError'&&/timed out/.test(e.message));
    assert.equal(cleanError('bad '+key),'bad [已隐藏密钥]');
    assert.match(jobMessage({type:'write',model:'gemini',error:'HTTP 403'}),/Google Gemini/);
  }finally{config.geminiProject=original;}
});

test('Gemini costs count cache misses, cache hits, visible output and thoughts at the request-date rate',()=>{
  const raw={promptTokenCount:10000,cachedContentTokenCount:6000,candidatesTokenCount:120,thoughtsTokenCount:80,totalTokenCount:10200};
  const u=geminiUsage(raw);assert.equal(u.completion_tokens,200);assert.equal(geminiUsage(null),null);
  assert.equal(geminiUsage({trafficType:'ON_DEMAND'}),null);
  assert.equal(estimateCost('gemini',{trafficType:'ON_DEMAND'}).basis,'unknown');
  for(const usage of [raw,u]){
    assert.equal(estimateCost('gemini',usage,new Date('2026-11-30T23:59:59Z')).usd,.0106);
    assert.equal(estimateCost('gemini',usage,new Date('2026-12-01T00:00:00Z')).usd,.0212);
  }
  assert.equal(estimateCost('gemini',null).basis,'unknown');
  assert.deepEqual(estimateCost('gemini',{...u,cost:.08}),{usd:.08,basis:'provider'});
});

test('Gemini planning → chapter → DS → Gemini keeps the exact prefix and appends other-model facts and memory patches',async()=>{
  const store=new Store(':memory:');initialize(store);const calls=[];
  const studio=new Studio(store,{}, {writer:async(model,body)=>{
    calls.push({model,body:structuredClone(body)});const text=`第${calls.length}次：海边的家 ${model}`;
    return {text,stop:'stop',usage:model==='gemini'?geminiUsage({promptTokenCount:10000,cachedContentTokenCount:7000,candidatesTokenCount:90,thoughtsTokenCount:10}):{prompt_tokens:100,completion_tokens:30},assistant:model==='gemini'?{role:'model',parts:[{text,thoughtSignature:'GEMINI_PRIVATE_SIGNATURE'}]}:{role:'assistant',content:text}};
  }});studio.stopped=true;const b=studio.createBook({});
  async function run(type,model,instruction){const j=studio.enqueue(type,{bookId:b.id,model,message:instruction,instruction,illustrate:false});studio.stopped=false;await studio.pump();studio.stopped=true;assert.equal(store.get('job',j.id).status,'done');}
  await run('plan','gemini','讨论背景');const first=store.all('replay').find(r=>r.model==='gemini');
  await run('plan','gemini','确定已婚日常');assert.deepEqual(calls[1].body.contents.slice(0,-1),first.messages);
  studio.setStage(b.id,'writing');await run('write','gemini','第一章');
  const saved=store.all('replay').find(r=>r.model==='gemini');assert.equal(saved.lastCacheRead,7000);
  await run('write','ds','第二章约定去公园');assert.ok(!JSON.stringify(calls[3].body).includes('GEMINI_PRIVATE_SIGNATURE'));
  store.put('memory',{...store.get('memory','current'),version:1});studio.renameBook(b.id,'新的书名');
  await run('write','gemini','第三章兑现约定');
  const body=calls[4].body;
  assert.deepEqual(body.contents.slice(0,-1),saved.messages);assert.deepEqual(body.systemInstruction,calls[2].body.systemInstruction);assert.ok(body.systemInstruction.parts[0].text.startsWith(calls[0].body.systemInstruction.parts[0].text+'\n\n'));
  assert.match(body.contents.at(-1).parts[0].text,/海边的家 ds/);assert.match(body.contents.at(-1).parts[0].text,/设定补丁/);assert.match(body.contents.at(-1).parts[0].text,/新的书名/);assert.match(body.contents.at(-1).parts[0].text,/第 3 章/);
  assert.equal(body.generationConfig.maxOutputTokens,32768);assert.equal(studio.chapters(b.id).length,3);assert.equal(studio.planning(b.id).length,2);
  assert.equal(store.all('ledger').length,5);assert.equal(store.all('replay').length,2);assert.equal(store.get('memory','current').version,1);store.close();
});

test('truncated Gemini output stays in the failed task and billed usage without creating a chapter or changing its replay',async()=>{
  const store=new Store(':memory:');initialize(store);
  const studio=new Studio(store,{}, {writer:async()=>({text:'半截正文',stop:'max_tokens',usage:geminiUsage({promptTokenCount:500,candidatesTokenCount:20,thoughtsTokenCount:300}),assistant:{role:'model',parts:[{text:'半截正文'}]}})});
  studio.stopped=true;const b=studio.createBook({});studio.setStage(b.id,'writing');
  const job=studio.enqueue('write',{bookId:b.id,model:'gemini',instruction:'第一章'});studio.stopped=false;await studio.pump();studio.stopped=true;
  assert.equal(store.get('job',job.id).status,'failed');assert.equal(store.get('job',job.id).partial,'半截正文');
  assert.equal(studio.chapters(b.id).length,0);assert.equal(store.all('replay').length,0);assert.equal(store.all('ledger')[0].status,'failed');assert.ok(store.all('ledger')[0].cost.usd>0);store.close();
});

test('Gemini test-mode guard stops live requests before fetch',async()=>{
  const original=config.testMode;config.testMode=true;let sent=false;
  try{await assert.rejects(writer('gemini',{}, {secrets:{gemini:'fixture'},fetcher:async()=>{sent=true;}}),/禁止调用 Gemini/);assert.equal(sent,false);}
  finally{config.testMode=original;}
});

function longContextFixture(t,send){
  const store=new Store(':memory:');initialize(store);t.after(()=>store.close());
  const studio=new Studio(store,{}, {writer:send});studio.stopped=true;
  const b=studio.createBook({title:'长上下文测试'}),replay=createReplay(b,store.get('memory','current'),'gemini');
  replay.messages=[{role:'user',parts:[{text:'前'.repeat(320000)}]},{role:'model',parts:[{text:'已确认的故事',thoughtSignature:'s'.repeat(480000)}]}];
  store.put('replay',replay);
  return {store,studio,b,replay,async run(type){
    if(type==='write')studio.setStage(b.id,'writing');
    const j=studio.enqueue(type,{bookId:b.id,model:'gemini',...(type==='plan'?{message:'接着构思'}:{instruction:'继续下一章',illustrate:false})});
    studio.stopped=false;await studio.pump();studio.stopped=true;return store.get('job',j.id);
  }};
}

for(const type of ['plan','write'])test(`large Gemini ${type} reaches provider intact instead of treating JSON characters as tokens`,async t=>{
  let calls=0;const f=longContextFixture(t,async(model,body)=>{
    calls++;assert.equal(model,'gemini');assert.ok(JSON.stringify(body).length>700000);
    assert.deepEqual(body.contents.slice(0,-1),f.replay.messages);assert.equal(body.generationConfig.maxOutputTokens,32768);
    return {text:'新一章\n\n新的正文。',stop:'stop',usage:geminiUsage({promptTokenCount:320000,candidatesTokenCount:10}),assistant:{role:'model',parts:[{text:'新一章\n\n新的正文。',thoughtSignature:'NEW_SIGNATURE'}]}};
  });
  const job=await f.run(type);assert.equal(job.status,'done');assert.equal(calls,1);
  const saved=f.store.get('replay',f.replay.id);assert.deepEqual(saved.messages.slice(0,2),f.replay.messages);assert.equal(saved.messages.length,4);
  assert.equal(f.store.all('ledger')[0].usage.prompt_tokens,320000);assert.equal(f.studio.book(f.b.id).epoch,f.b.epoch);
  assert.equal(f.studio.chapters(f.b.id).length,type==='write'?1:0);assert.equal(f.studio.planning(f.b.id).length,type==='plan'?1:0);
});

test('provider context rejection leaves the long Gemini replay and memory unchanged and never retries automatically',async t=>{
  let calls=0;const f=longContextFixture(t,async()=>{calls++;throw Error('Google HTTP 400: input token count exceeds the supported limit (synthetic)');});
  const memoryBefore=f.store.get('memory','current'),job=await f.run('write');
  assert.equal(job.status,'failed');assert.match(job.error,/input token count/);assert.equal(calls,1);
  assert.deepEqual(f.store.get('replay',f.replay.id),f.replay);assert.deepEqual(f.store.get('memory','current'),memoryBefore);
  assert.equal(f.studio.book(f.b.id).epoch,f.b.epoch);assert.equal(f.studio.chapters(f.b.id).length,0);assert.equal(f.store.all('ledger')[0].status,'failed');
});
