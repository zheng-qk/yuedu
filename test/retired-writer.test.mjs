import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,initialize} from '../src/store.mjs';
import {Studio} from '../src/service.mjs';
import {writer} from '../src/providers.mjs';

test('retired provider is rejected before fetching, queuing, billing or changing the selected model',async()=>{
  const store=new Store(':memory:');initialize(store);let calls=0;
  const studio=new Studio(store,{cpa:'fixture'},{writer:async()=>{calls++;throw Error('unexpected model call');}});studio.stopped=true;
  try{
    const b=studio.createBook();
    assert.throws(()=>studio.enqueue('plan',{bookId:b.id,model:'claude',message:'旧页面提交'}),/OpenRouter 已停用/);
    studio.setStage(b.id,'writing');
    assert.throws(()=>studio.enqueue('write',{bookId:b.id,model:'claude',instruction:'旧页面提交'}),/OpenRouter 已停用/);
    assert.throws(()=>studio.saveSettings({mainProvider:'codex',defaultWriter:'claude'}),/默认创作模型/);
    await assert.rejects(writer('claude',{}, {secrets:{get openrouter(){throw Error('must not read retired key');}},fetcher:async()=>{calls++;}}),/OpenRouter 已停用/);
    assert.equal(studio.book(b.id).writerModel,'cpa');assert.equal(store.all('job').length,0);assert.equal(store.all('ledger').length,0);assert.equal(calls,0);
    // A persisted queue entry from before retirement must also stop before a charge.
    const legacy={id:'queued-before-retirement',bookId:b.id,type:'write',status:'queued',params:{bookId:b.id,model:'claude',instruction:'等待中的旧请求'}};
    store.put('job',legacy);studio.stopped=false;await studio.pump();studio.stopped=true;
    const result=store.get('job',legacy.id);assert.equal(result.status,'failed');assert.match(result.error,/OpenRouter 已停用/);assert.deepEqual(result.params,legacy.params);assert.equal(calls,0);assert.equal(store.all('ledger').length,0);
  }finally{store.close();}
});

test('legacy selections resolve to a current default without altering old story, replay or billing data',()=>{
  const store=new Store(':memory:');initialize(store);const studio=new Studio(store,{cpa:'fixture'});studio.stopped=true;
  try{
    const settings={...store.get('settings','app'),defaultWriter:'claude'};store.put('settings',settings);
    const b={id:'legacy-book',writerModel:'claude',stage:'writing'},chapter={id:'legacy-chapter',bookId:b.id,number:1,model:'claude',text:'完整的旧正文'},ledger={id:'legacy-bill',model:'claude',cost:{usd:.5,basis:'provider'}};
    store.put('book',b);store.put('chapter',chapter);store.put('ledger',ledger);
    assert.equal(studio.defaultWriter(),'cpa');assert.equal(studio.settings().defaultWriter,'cpa');assert.equal(studio.book(b.id).writerModel,'cpa');assert.equal(studio.createBook().writerModel,'cpa');
    assert.deepEqual(store.get('settings','app'),settings);assert.deepEqual(store.get('book',b.id),b);assert.deepEqual(studio.chapters(b.id),[chapter]);assert.deepEqual(store.get('ledger',ledger.id),ledger);
    store.put('book',{...b,writerModel:'gemini'});assert.equal(studio.book(b.id).writerModel,'gemini');
    studio.saveSettings({mainProvider:'codex',imageCount:2,autoIllustrate:true});assert.equal(store.get('settings','app').defaultWriter,'cpa');
  }finally{store.close();}
});
