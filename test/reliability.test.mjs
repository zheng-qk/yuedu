import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,initialize} from '../src/store.mjs';
import {Studio,validateMemory} from '../src/service.mjs';
import {writer,sse} from '../src/providers.mjs';
test('duplicate submit has one durable job and one writer lock',()=>{
  const s=new Store(':memory:');initialize(s);const studio=new Studio(s,{});studio.stopped=true;
  const b=studio.createBook({title:'Test'});
  studio.setStage(b.id,'writing');
  const p={bookId:b.id,model:'ds',instruction:'第1章',requestId:'unique'};
  const j=studio.enqueue('write',p);assert.equal(studio.enqueue('write',p).id,j.id);
  assert.throws(()=>studio.enqueue('write',{...p,requestId:'different'}),/已有写作任务/);
  assert.throws(()=>studio.importChapter(b.id,{title:'x',text:'x'}),/正在写作/);
  assert.equal(s.get('memory','current').version,0);s.close();
});
test('interrupted requests are not automatically replayed after restart',()=>{
  const s=new Store(':memory:');initialize(s);s.put('job',{id:'x',type:'write',status:'running',partial:'部分正文'});
  const studio=new Studio(s,{});studio.start();assert.equal(s.get('job','x').status,'interrupted');assert.equal(s.get('job','x').partial,'部分正文');studio.stop();s.close();
});
test('memory updates preserve a rollback version',()=>{
  const s=new Store(':memory:');initialize(s);const studio=new Studio(s,{});const initial=s.get('memory','current');
  studio.saveMemory({...initial,cards:initial.cards.map(c=>({...c,traits:'新特质'}))},'手动编辑');
  assert.equal(s.get('memory-version','0').cards[0].traits,'');assert.equal(s.get('memory','current').version,1);
  assert.throws(()=>validateMemory({cards:[],summaries:[]}),/角色卡/);s.close();
});
function response(events){return new Response(events.map(e=>`data: ${JSON.stringify(e)}\r\n\r\n`).join(''),{status:200});}
test('DS SSE keeps partial text and usage on a truncated connection',async()=>{
  let used;
  await assert.rejects(writer('ds',{}, {secrets:{deepseek:'test'},onUsage:u=>used=u,fetcher:async()=>response([{choices:[{delta:{content:'半章'}}]},{usage:{prompt_tokens:10,completion_tokens:20}}])}),e=>e.partial==='半章'&&e.usage.completion_tokens===20);
  assert.equal(used.prompt_tokens,10);
});
test('Claude native streamed content blocks retain signatures (offline fixture only)',async()=>{
  const r=await writer('cpa',{}, {secrets:{cpa:'fixture'},fetcher:async()=>response([
    {type:'message_start',message:{id:'test',usage:{input_tokens:100,cache_read_input_tokens:4096}}},
    {type:'content_block_start',index:0,content_block:{type:'thinking',thinking:'',signature:''}},
    {type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'fixture'}},
    {type:'content_block_delta',index:0,delta:{type:'signature_delta',signature:'unaltered-signature'}},
    {type:'content_block_start',index:1,content_block:{type:'text',text:''}},
    {type:'content_block_delta',index:1,delta:{type:'text_delta',text:'正文'}},
    {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:20}}, {type:'message_stop'}
  ])});assert.equal(r.assistant.content[0].signature,'unaltered-signature');assert.equal(r.text,'正文');assert.equal(r.usage.cache_read_input_tokens,4096);
});
