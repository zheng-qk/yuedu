import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store,initialize} from '../src/store.mjs';
import {Studio} from '../src/service.mjs';
import {createReplay,buildTurn,writerBody} from '../src/requests.mjs';
import {NEXT_OPTIONS_INSTRUCTION} from '../public/chapter-options.js';
import {researchCutoff,trimResearchDatabase} from '../src/planning-web-history.mjs';

function fixture(store=new Store(':memory:')){
  initialize(store);const calls=[];
  const studio=new Studio(store,{}, {writer:async(model,body)=>{
    calls.push(structuredClone(body));const text=`第 ${calls.length} 轮：海边小城的共同生活`;
    return {text,stop:'stop',usage:{prompt_tokens:200,completion_tokens:30},elapsedMs:20,assistant:{role:'assistant',content:model==='cpa'?[{type:'thinking',thinking:'PRIVATE_THOUGHT',signature:'SIGNED_BLOCK'},{type:'text',text}]:text}};
  }});studio.stopped=true;
  return {store,studio,calls,book:studio.createBook({})};
}
async function run(studio,type,params){
  const j=studio.enqueue(type,params);studio.stopped=false;
  await studio.pump();studio.stopped=true;
  return studio.store.get('job',j.id);
}
const plan=(book,message,model='ds')=>({bookId:book.id,model,message});

test('thinking is validated before submission and reaches online planning and continuation',async t=>{
  const {store,studio,book,calls}=fixture();t.after(()=>store.close());
  assert.throws(()=>studio.enqueue('plan',{...plan(book,'开篇','gemini'),thinkingLevel:'XHIGH'}),/推理强度/);
  assert.throws(()=>studio.enqueue('plan',{...plan(book,'开篇','gemini-neon'),thinkingLevel:'MINIMAL'}),/推理强度/);
  await run(studio,'plan',{...plan(book,'构思','gemini-helium'),thinkingLevel:'MINIMAL',webResearch:true});
  assert.equal(calls[0].generationConfig.thinkingConfig.thinkingLevel,'MINIMAL');
  assert.ok(calls[0].tools.length);
  studio.setStage(book.id,'writing');
  await run(studio,'write',{bookId:book.id,instruction:'第一章',model:'gemini-neon',thinkingLevel:'XHIGH'});
  assert.equal(calls[1].generationConfig.thinkingConfig.thinkingLevel,'XHIGH');
});

test('new book opens planning without fields; creation, rename and stage change do not call a model',()=>{
  const {store,studio,calls,book}=fixture();
  assert.equal(book.stage,'planning');assert.equal(book.title,'未命名故事');
  const b=studio.createBook({requestId:'one-click'});assert.equal(studio.createBook({requestId:'one-click'}).id,b.id);
  assert.throws(()=>studio.enqueue('write',{bookId:book.id,model:'ds',instruction:'第一章'}),/准备第一章/);
  studio.renameBook(book.id,'海边');studio.setStage(book.id,'writing');studio.setStage(book.id,'planning');
  assert.equal(studio.book(book.id).title,'海边');assert.equal(calls.length,0);assert.equal(store.all('ledger').length,0);store.close();
});

test('multiple planning rounds flow into chapter one with exact cached prefix, separate billing, and unchanged memory',async()=>{
  const {store,studio,calls,book}=fixture(),memory=store.get('memory','current');
  assert.equal((await run(studio,'plan',plan(book,'想写海边小城'))).status,'done');
  const first=store.all('replay')[0];
  assert.equal((await run(studio,'plan',plan(book,'让他们已经结婚，慢慢写日常'))).status,'done');
  assert.equal(studio.chapters(book.id).length,0);assert.equal(studio.planning(book.id).length,2);
  assert.deepEqual(calls[1].messages.slice(1,-1),first.messages);
  const before=store.all('replay')[0];studio.renameBook(book.id,'小城家书');studio.setStage(book.id,'writing');
  assert.equal(calls.length,2);assert.equal(studio.chapters(book.id).length,0);
  assert.equal((await run(studio,'write',{bookId:book.id,model:'ds',instruction:'约150字',illustrate:false})).status,'done');
  assert.deepEqual(calls[2].messages.slice(1,-1),before.messages);assert.equal(calls[2].messages[0].content,calls[1].messages[0].content+'\n\n'+NEXT_OPTIONS_INSTRUCTION);assert.equal(store.all('replay')[0].system,before.system);
  assert.match(calls[2].messages.at(-1).content,/正文阶段/);assert.match(calls[2].messages.at(-1).content,/请写第 1 章/);assert.match(calls[2].messages.at(-1).content,/小城家书/);
  assert.equal(studio.chapters(book.id)[0].number,1);assert.deepEqual(store.get('memory','current'),memory);
  assert.deepEqual(store.all('ledger').map(l=>l.kind),['planning','planning','chapter']);assert.equal(store.all('job').some(j=>j.type==='images'),false);
  assert.throws(()=>studio.setStage(book.id,'planning'),/已经开始正文/);store.close();
});

test('online planning uses Argon and retains its reply for viewing without replaying it into any model',async()=>{
  const {store,studio,calls,book}=fixture();
  studio.writer=async(model,body)=>{
    calls.push(structuredClone(body));
    const web=!!body.tools,used=web&&body.contents.at(-1).parts[0].text.endsWith('用户本轮想法：核实一项公开事实');
    const text=used?'测试网页内容':web?'这一轮只讨论角色动机':'普通构思回复';
    return {text,stop:'stop',assistant:{role:'model',parts:[{text}]},...(web?{web:{searched:used,read:used}}:{})};
  };
  assert.throws(()=>studio.enqueue('plan',{...plan(book,'公开资料'),webResearch:true}),/Google Argon/);
  await run(studio,'plan',plan(book,'已有构思','gemini'));
  const original=store.all('replay')[0];
  const online=await run(studio,'plan',{...plan(book,'核实一项公开事实','gemini'),webResearch:true});
  assert.equal(online.status,'done');
  assert.deepEqual(calls[1].tools,[{googleSearch:{}},{urlContext:{}}]);
  assert.deepEqual(calls[1].contents.slice(0,-1),original.messages);
  assert.equal(calls[1].generationConfig.thinkingConfig.thinkingLevel,'HIGH');
  const recorded=studio.planning(book.id)[1];
  assert.equal(recorded.assistant,'测试网页内容');
  assert.deepEqual(recorded.webResearch,{searched:true,read:true});
  assert.equal(online.partial,'');assert.deepEqual(store.all('replay')[0],original);
  const ordinary=await run(studio,'plan',{...plan(book,'再聊聊这个人物的动机','gemini'),webResearch:true});
  assert.equal(ordinary.status,'done');
  assert.ok(calls[2].tools);
  assert.equal(studio.planning(book.id)[2].webResearch,undefined);
  assert.equal(store.all('replay')[0].messages.at(-1).parts[0].text,'这一轮只讨论角色动机');
  studio.setStage(book.id,'writing');
  assert.throws(()=>studio.enqueue('write',{bookId:book.id,model:'gemini',instruction:'尝试',webResearch:true}),/联网构思/);
  await run(studio,'write',{bookId:book.id,model:'gemini',instruction:'第一章'});
  assert.equal(calls[3].tools,undefined);
  assert.equal(calls[3].generationConfig.thinkingConfig.thinkingLevel,'MEDIUM');
  assert.match(JSON.stringify(calls[3]),/核实一项公开事实/);
  assert.match(JSON.stringify(calls[3]),/这一轮只讨论角色动机/);
  assert.doesNotMatch(JSON.stringify(calls[3]),/测试网页内容/);
  trimResearchDatabase(store.db,researchCutoff());
  assert.equal(store.get('planning',recorded.id).assistant,'测试网页内容');
  store.put('planning',{...recorded,created:'2020-01-01T00:00:00Z'});
  trimResearchDatabase(store.db,researchCutoff());
  assert.equal(store.get('planning',recorded.id).assistant,'');
  assert.equal(studio.planning(book.id).length,3);
  store.close();
});

test('planning model switches preserve CPA signatures and session, append only foreign visible dialogue (offline)',async()=>{
  const {store,studio,calls,book}=fixture();
  await run(studio,'plan',plan(book,'古代宅门','cpa'));
  const first=store.all('replay').find(r=>r.model==='cpa');
  await run(studio,'plan',plan(book,'改为现代海边，保留共同生活','ds'));
  assert.ok(!JSON.stringify(calls[1]).includes('PRIVATE_THOUGHT'));assert.ok(!JSON.stringify(calls[1]).includes('SIGNED_BLOCK'));
  assert.ok(JSON.stringify(calls[1]).includes('古代宅门'));
  await run(studio,'plan',plan(book,'按最新的现代方向，讨论开篇','cpa'));
  assert.deepEqual(calls[2].messages.slice(0,-1),first.messages);assert.deepEqual(calls[2].system,calls[0].system);
  assert.deepEqual(calls[2].metadata,calls[0].metadata);assert.match(calls[2].messages.at(-1).content[0].text,/改为现代海边/);
  assert.equal(calls[2].provider,undefined);assert.equal(calls[2].cache_control,undefined);
  studio.setStage(book.id,'writing');const before=store.all('replay').find(r=>r.model==='cpa');
  await run(studio,'write',{bookId:book.id,model:'cpa',instruction:'开始第一章'});
  assert.deepEqual(calls[3].messages.slice(0,-1),before.messages);assert.deepEqual(calls[3].metadata,calls[0].metadata);store.close();
});

test('pending planning locks same-book work and stages; duplicate sends do not create another request',()=>{
  const {store,studio,book}=fixture(),p={...plan(book,'聊一聊'),requestId:'one-turn'};
  const job=studio.enqueue('plan',p);assert.equal(studio.enqueue('plan',p).id,job.id);
  assert.throws(()=>studio.enqueue('plan',plan(book,'另一个想法')),/已有写作任务/);
  assert.throws(()=>studio.enqueue('write',{bookId:book.id,model:'ds',instruction:'第一章'}),/已有写作任务/);
  assert.throws(()=>studio.setStage(book.id,'writing'),/等本轮/);assert.throws(()=>studio.importChapter(book.id,{text:'导入'}),/正在写作或构思/);
  studio.cancel(job.id);studio.setStage(book.id,'writing');assert.equal(store.all('ledger').length,0);store.close();
});

test('truncated planning keeps partial output and cost but does not corrupt saved context',async()=>{
  const {store,studio,book}=fixture();await run(studio,'plan',plan(book,'第一轮'));
  const before=store.all('replay');studio.writer=async()=>({text:'半截回复',stop:'length',usage:{prompt_tokens:300,completion_tokens:100},assistant:{role:'assistant',content:'半截回复'}});
  const job=await run(studio,'plan',plan(book,'第二轮'));
  assert.equal(job.status,'failed');assert.equal(job.partial,'半截回复');assert.equal(studio.planning(book.id).length,1);assert.deepEqual(store.all('replay'),before);
  assert.equal(store.all('ledger').length,2);assert.ok(store.all('ledger')[1].cost.usd>0);store.close();
});

test('planning and stage survive reopening; fork inherits discussion without signatures, sessions or charges',async()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'novel-planning-')),filename=path.join(dir,'test.sqlite');
  try{
    const {store,studio,book}=fixture(new Store(filename));await run(studio,'plan',plan(book,'这是已确认的共同背景'));
    studio.setStage(book.id,'writing');store.close();
    const reopened=new Store(filename),next=new Studio(reopened,{});next.stopped=true;
    assert.equal(next.book(book.id).stage,'writing');assert.equal(next.planning(book.id)[0].user,'这是已确认的共同背景');
    const c=next.importChapter(book.id,{text:'共同第一章'}),branch=next.forkBook(book.id,{chapterId:c.id,direction:'后续另开方向'}),copied=next.planning(branch.id);
    assert.equal(copied.length,1);assert.notEqual(copied[0].id,next.planning(book.id)[0].id);
    for(const k of ['cost','usage','jobId','elapsedMs'])assert.equal(copied[0][k],undefined);
    assert.equal(reopened.all('replay').some(r=>r.bookId===branch.id),false);assert.equal(reopened.all('ledger').some(r=>r.bookId===branch.id),false);
    const memory=reopened.get('memory','current'),r=createReplay(branch,memory,'ds');
    assert.match(JSON.stringify(writerBody(r,buildTurn(r,branch,next.chapters(branch.id),memory,'继续',{planning:copied}))),/这是已确认的共同背景/);
    reopened.close();
  }finally{rmSync(dir,{recursive:true,force:true});}
});
