import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,initialize} from '../src/store.mjs';
import {Studio} from '../src/service.mjs';
import {translationInput,translationBody,translatedPrompt} from '../src/prompt-translation.mjs';
import {receiveTranslation,applyTranslation,undoTranslation} from '../public/art-translation.js';

const source='丫丫穿着短裤，盘腿坐在床上，头发扎着';
const english='wearing shorts, sitting cross-legged on a bed, hair tied up';
function fixture(writer){
  const store=new Store(':memory:');initialize(store);
  const studio=new Studio(store,{}, {writer,localImage:async()=>{throw Error('Translation must not generate images');}});
  studio.stopped=true;studio.manager=async()=>{throw Error('Translation must not call Pi');};
  return {store,studio};
}
async function run(studio,params={}){const job=studio.enqueue('translatePrompt',{prompt:source,...params});studio.stopped=false;await studio.pump();studio.stopped=true;return studio.store.get('job',job.id);}

test('translation request uses DeepSeek without thinking and sends only scene plus separate trigger',()=>{
  const body=translationBody({prompt:source,trigger:'丫丫',bookId:'not-sent',cards:'not-sent'});
  assert.equal(body.model,'deepseek-flash');assert.deepEqual(body.thinking,{type:'disabled'});assert.equal(body.messages.length,2);
  assert.deepEqual(JSON.parse(body.messages[1].content),{prompt:source,trigger:'丫丫'});assert.equal(body.tools,undefined);
  for(const input of [{prompt:''},{prompt:'x'.repeat(2001)},{prompt:source,trigger:'unknown'}])assert.throws(()=>translationInput(input));
  for(const output of ['', '仅中文', '{"prompt":"hi"}'])assert.throws(()=>translatedPrompt(output));
  assert.equal(translatedPrompt('```text\n'+english+'\n```'),english);
});

test('manual translation is durable and billed once, without writing a novel, memory or image',async()=>{
  let calls=0;
  const f=fixture(async(model,body,options)=>{calls++;assert.equal(model,'ds');assert.equal(JSON.parse(body.messages[1].content).prompt,source);options.onDelta(english,english);return {text:english,usage:{prompt_tokens:100,completion_tokens:20},stop:'stop',elapsedMs:123};});
  const before=structuredClone(f.store.get('memory','current'));
  const job=await run(f.studio,{requestId:'translate-once',bookId:'ignored'});assert.equal(job.status,'done');assert.equal(job.bookId,null);
  assert.deepEqual(job.result,{prompt:english,source,trigger:'丫丫'});assert.equal(f.store.all('ledger').length,1);assert.equal(f.store.all('ledger')[0].model,'ds');assert.equal(f.store.all('ledger')[0].kind,'提示词翻译');assert.ok(f.store.all('ledger')[0].cost.usd>0);
  for(const type of ['book','chapter','replay','local-image'])assert.equal(f.store.all(type).length,0);
  assert.deepEqual(f.store.get('memory','current'),before);assert.equal(f.studio.enqueue('translatePrompt',{requestId:'translate-once'}).id,job.id);assert.equal(calls,1);f.store.close();
});

test('truncated or failed translation keeps partial text and usage without publishing a replacement',async()=>{
  for(const networkFailure of [false,true]){
    const f=fixture(async()=>{
      if(networkFailure)throw Object.assign(Error('connection ended'),{partial:'shorts',usage:{prompt_tokens:100,completion_tokens:1}});
      return {text:'shorts',stop:'length',usage:{prompt_tokens:100,completion_tokens:1}};
    });
    const job=await run(f.studio);assert.equal(job.status,'failed');assert.equal(job.result,null);assert.equal(job.params.prompt,source);assert.equal(f.store.all('ledger')[0].usage.completion_tokens,1);assert.equal(f.store.all('local-image').length,0);f.store.close();
  }
});

test('translation fills an unchanged draft, restores original, and survives a serialized pending draft',()=>{
  const draft=JSON.parse(JSON.stringify({prompt:source,trigger:'丫丫',seed:0,chapterId:'chapter',translation:{jobId:'j',status:'pending',source,trigger:'丫丫'}}));
  const done=receiveTranslation(draft,{id:'j',status:'done',result:{prompt:english}});
  assert.equal(done.prompt,english);assert.equal(done.translation.status,'applied');assert.equal(done.chapterId,'chapter');assert.equal(done.seed,0);
  assert.equal(undoTranslation(done).prompt,source);assert.equal(applyTranslation(undoTranslation(done)).prompt,english);
  assert.equal(receiveTranslation(draft,{id:'other',status:'done',result:{prompt:'wrong'}}),draft);
});

test('late or failed translation never overwrites user edits or a changed character trigger',()=>{
  const draft={prompt:'我刚刚改的新场景',trigger:'丫丫',translation:{jobId:'j',status:'pending',source,trigger:'丫丫'}};
  const done=receiveTranslation(draft,{id:'j',status:'done',result:{prompt:english}});assert.equal(done.prompt,draft.prompt);assert.equal(done.translation.status,'ready');
  assert.equal(applyTranslation(done).prompt,english);
  const changedTrigger=receiveTranslation({...draft,prompt:source,trigger:''},{id:'j',status:'done',result:{prompt:english}});assert.equal(changedTrigger.prompt,source);assert.equal(changedTrigger.translation.status,'ready');
  const failed=receiveTranslation(draft,{id:'j',status:'failed',error:'offline'});assert.equal(failed.prompt,draft.prompt);assert.equal(failed.translation.status,'failed');assert.equal(failed.translation.error,'offline');
});
