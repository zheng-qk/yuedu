import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,initialize} from '../src/store.mjs';
import {Studio,validateMemory} from '../src/service.mjs';
import {createReplay,buildTurn,writerBody} from '../src/requests.mjs';

const cards=[{name:'丫丫',fullName:'魏雅欣',traits:'人物底色',notes:'用户固定丫丫设定'},{name:'邦邦',fullName:'蒋振邦',traits:'独立能力',notes:'用户固定邦邦设定'},{name:'苏颖',fullName:'苏颖',traits:'忠诚与分寸',notes:'不参与爱情竞争'}];
const canon={relationship:'关系基线',worldlineRules:'世界线变量',writingPreferences:'叙事偏好',wealthAndSociety:'家庭与财富'};
function setup(){const store=new Store(':memory:');initialize(store);const studio=new Studio(store,{});studio.stopped=true;studio.saveMemory({cards,canon,summaries:[]},'用户指定');return {store,studio};}
test('new and existing writer sessions receive three characters and shared canon without rewriting the cached prefix',()=>{
  const book={id:'book',epoch:'epoch',title:'小说',premise:'',style:''};
  const old={version:0,cards:cards.slice(0,2),summaries:[]};
  const current={...old,version:1,cards,canon};
  for(const model of ['ds','claude']){
    const replay=createReplay(book,old,model),before=JSON.stringify(replay);
    const messages=buildTurn(replay,book,[],current,'继续写');
    const body=writerBody(replay,messages);
    assert.equal(JSON.stringify(replay),before);
    for(const value of ['苏颖','魏雅欣','蒋振邦',...Object.values(canon)])assert.ok(JSON.stringify(body).includes(value));
    assert.ok(JSON.stringify(body).includes('设定补丁'));
    assert.ok(createReplay(book,current,model).system.includes('家庭与财富'));
  }
});
test('manual memory maintenance keeps all configured characters and user-owned canon',async()=>{
  const {store,studio}=setup();
  const b=studio.createBook({title:'测试'});studio.importChapter(b.id,{title:'一',text:'小说片段'});
  const j={id:'job',type:'memory'};store.put('job',j);let calls=0;
  studio.manager=async (_j,prompt)=>{
    if(calls++===0)return '摘录证据';
    assert.ok(prompt.includes('苏颖'));assert.ok(prompt.includes('叙事偏好'));
    return JSON.stringify({cards:cards.map(c=>({...c,traits:c.traits+'，补充证据',notes:'模型试图改动'})),canon:{relationship:'模型试图改动'},summaries:[{bookId:b.id,summary:'本书摘要'}],conflicts:[]});
  };
  await studio.memoryJob(j,new AbortController().signal);
  const result=store.get('memory','current');assert.equal(result.cards.length,3);assert.equal(result.cards[2].notes,'不参与爱情竞争');assert.equal(result.cards[0].fullName,'魏雅欣');assert.deepEqual(result.canon,canon);assert.equal(result.sources.length,1);assert.equal(store.all('ledger').length,0);
  studio.saveMemory({cards:result.cards,summaries:result.summaries},'旧客户端未发送通用字段');assert.deepEqual(store.get('memory','current').canon,canon);
  assert.deepEqual(store.get('memory-version','1').canon,canon);store.close();
});
test('required character cannot disappear and duplicate characters are rejected',()=>{
  validateMemory({cards,canon,summaries:[]});
  assert.throws(()=>validateMemory({cards:cards.slice(0,2),summaries:[]},cards.map(c=>c.name)),/苏颖/);
  assert.throws(()=>validateMemory({cards:[...cards,cards[2]],summaries:[]}),/重复/);
  assert.throws(()=>validateMemory({cards,canon:{relationship:42},summaries:[]}),/通用设定/);
});
test('a manual edit during memory maintenance is not overwritten by an older result',async()=>{
  const {store,studio}=setup();const b=studio.createBook({title:'测试'});studio.importChapter(b.id,{title:'一',text:'章节'});const j={id:'j'};store.put('job',j);let calls=0;
  studio.manager=async()=>{
    if(calls++===0){studio.saveMemory({cards,canon:{...canon,relationship:'用户最新修改'},summaries:[]},'并发手动修改');return '摘录';}
    return JSON.stringify({cards,summaries:[{bookId:b.id,summary:'旧结果'}],conflicts:[]});
  };
  await assert.rejects(studio.memoryJob(j,new AbortController().signal),/已被手动修改/);
  assert.equal(store.get('memory','current').canon.relationship,'用户最新修改');store.close();
});
