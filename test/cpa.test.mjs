import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,initialize} from '../src/store.mjs';
import {Studio} from '../src/service.mjs';
import {config} from '../src/config.mjs';
import {createReplay,buildTurn,writerBody,CPA_MODEL,isClaude,estimateCost} from '../src/requests.mjs';
import {writer,cpaEndpoint,cpaOpusAvailability} from '../src/providers.mjs';
import {jobMessage} from '../public/job-feedback.js';

const book={id:'book',epoch:'epoch',title:'海边',premise:'已婚日常',style:'细腻'},memory={version:0,cards:[],summaries:[]};
const response=events=>new Response(events.map(e=>`data: ${JSON.stringify(e)}\n\n`).join(''));

test('Opus availability reads and caches the exact Antigravity model from loopback',async()=>{
  let calls=0;
  const models=[{id:'claude-sonnet-4-6',owned_by:'antigravity'},{id:CPA_MODEL,owned_by:'antigravity'}];
  const available=cpaOpusAvailability({key:'fixture',fetcher:async(url,options)=>{
    calls++;
    assert.equal(url,cpaEndpoint(config.cpaBaseUrl,'models'));
    assert.equal(options.method,undefined);
    assert.equal(options.headers.Authorization,'Bearer fixture');
    return Response.json({data:models});
  }});
  assert.deepEqual(await Promise.all([available(),available()]),[true,true]);
  assert.equal(await available(),true);assert.equal(calls,1);
  const missing=cpaOpusAvailability({key:'fixture',fetcher:async()=>Response.json({data:[models[0],{id:CPA_MODEL,owned_by:'other'}]})});
  assert.equal(await missing(),false);
});

test('Opus sends the full long context once and leaves the book intact if the provider rejects it',async t=>{
  const store=new Store(':memory:');initialize(store);
  const text='雨停了，两人沿着河边回家。'.repeat(14000);
  let requests=0;
  const studio=new Studio(store,{}, {writer:async(model,body)=>{
    requests++;
    assert.equal(model,'cpa');
    assert.ok(JSON.stringify(body).length>150000);
    assert.ok(body.messages.at(-1).content[0].text.includes(text));
    throw Error('HTTP 400: input token count exceeds context window');
  }});
  t.after(async()=>{await studio.stop();store.close();});
  studio.stopped=true;
  const b=studio.createBook({title:'长书'});
  const saved=studio.importChapter(b.id,{title:'旧章',text});
  const job=studio.enqueue('write',{bookId:b.id,model:'cpa',instruction:'继续',illustrate:false});
  studio.stopped=false;await studio.pump();studio.stopped=true;
  assert.equal(requests,1);
  assert.deepEqual(studio.chapters(b.id),[saved]);
  const failed=store.get('job',job.id);
  assert.match(jobMessage(failed),/上游上下文限制/);
  assert.equal(failed.params.instruction,'继续');
});

test('CPA uses native Claude Messages and a low thinking budget without OpenRouter parameters',()=>{
  const r=createReplay(book,memory,'cpa'),turn=buildTurn(r,book,[],memory,'构思开篇',{mode:'plan'}),body=writerBody(r,turn,1024);
  assert.equal(body.model,CPA_MODEL);assert.deepEqual(body.thinking,{type:'enabled',budget_tokens:1024});assert.ok(body.max_tokens>body.thinking.budget_tokens);
  assert.match(body.messages[0].content[0].text,/构思阶段/);assert.equal(body.system[0].text,r.system);
  for(const k of ['provider','cache_control','session_id','output_config'])assert.equal(body[k],undefined);
  assert.equal(JSON.parse(body.metadata.user_id).session_id,`novel-${r.id}`);
  const or=writerBody(createReplay(book,memory,'claude'),{messages:[]});
  assert.equal(or.model,'anthropic/claude-opus-5.5');assert.deepEqual(or.provider,{only:['google-vertex/global'],allow_fallbacks:false});assert.equal(or.cache_control.ttl,'1h');
});

test('CPA request streams from loopback with its own key and retains native signatures (offline)',async()=>{
  const body=writerBody(createReplay(book,memory,'cpa'),{messages:[]});let calls=0;
  const result=await writer('cpa',body,{secrets:{cpa:'cpa-fixture',openrouter:'must-not-be-sent'},fetcher:async(url,options)=>{
    calls++;assert.equal(url,cpaEndpoint());assert.equal(new URL(url).hostname,'127.0.0.1');assert.equal(new URL(url).pathname,'/v1/messages');
    assert.equal(options.headers.Authorization,'Bearer cpa-fixture');assert.equal(options.headers['anthropic-version'],'2023-06-01');assert.equal(options.headers['X-OpenRouter-Metadata'],undefined);
    return response([
      {type:'message_start',message:{id:'cpa-response',usage:{input_tokens:100,cache_read_input_tokens:300}}},
      {type:'content_block_start',index:0,content_block:{type:'thinking',thinking:'',signature:''}},
      {type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'CPA_PRIVATE'}},
      {type:'content_block_delta',index:0,delta:{type:'signature_delta',signature:'CPA_SIGNED'}},
      {type:'content_block_start',index:1,content_block:{type:'text',text:''}},
      {type:'content_block_delta',index:1,delta:{type:'text_delta',text:'海边的家'}},
      {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:20}},{type:'message_stop'}
    ]);
  }});
  assert.equal(calls,1);assert.equal(result.text,'海边的家');assert.equal(result.assistant.content[0].signature,'CPA_SIGNED');assert.equal(result.usage.cache_read_input_tokens,300);
  assert.deepEqual(estimateCost('cpa',result.usage),{usd:null,basis:'cpa',note:'CPA / Antigravity 未返回实际金额'});
  assert.equal(estimateCost('cpa',null).usd,null);assert.deepEqual(estimateCost('cpa',{cost:0.02}),{usd:0.02,basis:'provider'});
  await assert.rejects(writer('cpa',body,{secrets:{cpa:'fixture'},fetcher:async()=>{throw Error('fetch failed');}}),/无法连接本机 CPA/);
  assert.throws(()=>cpaEndpoint('https://openrouter.ai/api/v1'),/回环/);
});

test('CPA → DS → CPA keeps its prefix and includes historical OpenRouter dialogue without private signatures',async()=>{
  const store=new Store(':memory:');initialize(store);const calls=[];
  const studio=new Studio(store,{cpa:'fixture'},{writer:async(model,body)=>{
    calls.push({model,body:structuredClone(body)});const text=`${model} 的已确认情节`;
    return {text,stop:'end_turn',usage:{input_tokens:20,output_tokens:30},assistant:{role:'assistant',content:isClaude(model)?[{type:'thinking',thinking:`${model}_PRIVATE`,signature:`${model}_SIGNATURE`},{type:'text',text}]:text}};
  }});studio.stopped=true;const b=studio.createBook({});
  async function run(model,message){const j=studio.enqueue('plan',{bookId:b.id,model,message});studio.stopped=false;await studio.pump();studio.stopped=true;assert.equal(store.get('job',j.id).status,'done');}
  await run('cpa','共同背景');const first=store.all('replay').find(r=>r.model==='cpa');
  const legacy={...createReplay(b,store.get('memory','current'),'claude'),messages:[{role:'assistant',content:[{type:'thinking',thinking:'claude_PRIVATE',signature:'claude_SIGNATURE'}]}]};
  store.put('replay',legacy);store.put('planning',{id:'legacy-dialogue',bookId:b.id,number:2,user:'换一个思路',assistant:'claude 的已确认情节',model:'claude'});
  await run('ds','确认选择');await run('cpa','接着讨论');
  assert.deepEqual(calls[2].body.messages.slice(0,-1),first.messages);assert.deepEqual(calls[2].body.system,calls[0].body.system);assert.equal(calls[2].body.metadata.user_id,calls[0].body.metadata.user_id);
  assert.match(calls[2].body.messages.at(-1).content[0].text,/claude 的已确认情节/);assert.match(calls[2].body.messages.at(-1).content[0].text,/ds 的已确认情节/);
  assert.ok(!JSON.stringify(calls[1].body).includes('_SIGNATURE'));assert.ok(!JSON.stringify(calls[2].body).includes('claude_SIGNATURE'));
  assert.deepEqual(store.get('replay',legacy.id),legacy);assert.equal(store.all('replay').length,3);assert.deepEqual(store.all('ledger').map(l=>l.model).sort(),['cpa','ds','cpa'].sort());store.close();
});

test('CPA becomes new-book default without modifying old books or the GPT manager, and settings retain it',()=>{
  const store=new Store(':memory:');store.put('settings',{id:'app',mainProvider:'codex',imageCount:2,autoIllustrate:false});
  store.put('book',{...book,writerModel:'claude',stage:'writing'});initialize(store);
  const studio=new Studio(store,{cpa:'fixture'});studio.stopped=true;
  assert.equal(studio.createBook({}).writerModel,'cpa');assert.equal(studio.book(book.id).writerModel,'cpa');assert.equal(store.get('book',book.id).writerModel,'claude');assert.equal(store.get('settings','app').mainProvider,'codex');
  studio.saveSettings({mainProvider:'codex',imageCount:1});assert.equal(store.get('settings','app').defaultWriter,'cpa');
  studio.saveSettings({mainProvider:'codex',defaultWriter:'ds'});assert.equal(studio.createBook({}).writerModel,'ds');
  assert.throws(()=>studio.saveSettings({mainProvider:'codex',defaultWriter:'random'}),/默认创作模型/);assert.equal(store.all('ledger').length,0);store.close();
});

test('test and no-Claude modes block CPA, and retired OpenRouter is always blocked before any request',async()=>{
  const old={testMode:config.testMode,noClaude:config.noClaude};let sent=0;
  try{
    for(const flag of ['testMode','noClaude']){
      config.testMode=false;config.noClaude=false;config[flag]=true;
      const store=new Store(':memory:');initialize(store);const studio=new Studio(store,{cpa:'fixture'});studio.stopped=true;const b=studio.createBook({});
      assert.equal(b.writerModel,'ds');
      for(const model of ['claude','cpa']){
        assert.throws(()=>studio.enqueue('plan',{bookId:b.id,model,message:'不会发送'}),model==='claude'?/OpenRouter 已停用/:/调用已禁用/);
        await assert.rejects(writer(model,{}, {secrets:{cpa:'fixture',openrouter:'fixture'},fetcher:async()=>{sent++;}}),model==='claude'?/OpenRouter 已停用/:/禁止调用 Claude/);
      }
      store.close();
    }
    assert.equal(sent,0);
  }finally{Object.assign(config,old);}
});
