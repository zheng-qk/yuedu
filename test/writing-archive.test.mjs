import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,initialize} from '../src/store.mjs';
import {Studio} from '../src/service.mjs';
import {effectiveChapter} from '../src/chapter-mainline.mjs';
import {readWritingRequest,recoverWritingRequests} from '../src/writing-archive.mjs';

function fixture(t){
  const store=new Store(':memory:'),calls=[];initialize(store);t.after(()=>store.close());
  const studio=new Studio(store,{}, {writer:async(model,body)=>{
    calls.push({model,body:structuredClone(body)});
    const text=JSON.stringify(body).includes('synthetic_refusal')?'抱歉，我不能继续生成这段正文。':({gemini:'原稿', 'gemini-helium':'氦稿','gemini-neon':'霓虹稿', 'gemini-hydrogen':'氢稿'})[model]+'\n\n正文版本 '+calls.length+'。';
    return {text,stop:'stop',assistant:{role:'model',parts:[{text,thoughtSignature:'opaque-fixture'}]}};
  }});
  const book=studio.createBook({title:'测试故事'});studio.setStage(book.id,'writing');studio.stopped=true;
  async function run(type,p){
    const job=studio.enqueue(type,{bookId:book.id,...p});studio.stopped=false;await studio.pump();studio.stopped=true;
    return store.get('job',job.id);
  }
  return {store,studio,book,calls,run};
}

test('rewrite changes only the selected thinking level in the archived Google input',async t=>{
  const {store,run,calls}=fixture(t);
  const first=await run('write',{model:'gemini',instruction:'旧稿',thinkingLevel:'HIGH'});
  const original=structuredClone(calls[0].body);
  const next=await run('rewrite',{model:'gemini-helium',chapterId:first.result.chapterId,thinkingLevel:'XHIGH'});
  assert.equal(next.status,'done');
  assert.deepEqual(readWritingRequest(store,store.get('write-request',first.id)),original);
  original.generationConfig.thinkingConfig.thinkingLevel='XHIGH';
  assert.deepEqual(calls[1].body,original);
  assert.deepEqual(readWritingRequest(store,store.get('write-request',next.id)),original);
});

test('a retired Carbon request can be replayed on Neon without changing the original',async t=>{
  const {store,studio,book,calls,run}=fixture(t);
  const j=await run('write',{model:'gemini',instruction:'旧稿'});
  store.put('book',{...book,writerModel:'gemini-carbon'});
  store.put('write-request',{...store.get('write-request',j.id),model:'gemini-carbon'});
  assert.equal(studio.book(book.id).writerModel,'gemini-neon');
  assert.throws(()=>studio.enqueue('write',{model:'gemini-carbon',bookId:book.id,instruction:'不应提交'}),/Carbon/);
  const rewritten=await run('rewrite',{model:'gemini-neon',chapterId:j.result.chapterId});
  assert.equal(rewritten.status,'done');
  assert.deepEqual(calls[1].body,calls[0].body);
  assert.equal(store.get('write-request',j.id).model,'gemini-carbon');
});

test('rewrite keeps the original, and selecting or reverting a version controls the next continuation',async t=>{
  const {store,studio,book,calls,run}=fixture(t);
  const written=await run('write',{model:'gemini',instruction:'第一章的要求'});
  assert.equal(written.status,'done');
  const chapter=store.get('chapter',written.result.chapterId);
  assert.deepEqual(readWritingRequest(store,store.get('write-request',written.id)),calls[0].body);

  const rewritten=await run('rewrite',{model:'gemini-helium',chapterId:chapter.id});
  assert.equal(rewritten.status,'done');
  const version=store.get('chapter-version',rewritten.result.versionId);
  assert.equal(calls[1].model,'gemini-helium');
  assert.deepEqual(calls[1].body,calls[0].body);
  assert.deepEqual(store.get('chapter',chapter.id),chapter);
  assert.equal(studio.chapters(book.id).length,1);
  assert.equal(studio.book(book.id).writerModel,'gemini');

  studio.setMainVersion(book.id,{chapterId:chapter.id,versionId:version.id});
  assert.equal(effectiveChapter(store.get('chapter',chapter.id)).text,version.text);
  const second=await run('write',{model:'gemini',instruction:'续写第二章'});
  assert.equal(second.status,'done');
  let raw=JSON.stringify(calls[2].body);
  assert.match(raw,/正文版本 2/);assert.doesNotMatch(raw,/正文版本 1|opaque-fixture/);
  const savedSecond=store.get('write-request',second.id);
  assert.match(savedSecond.mainline,/^[a-f0-9]{64}$/);

  studio.setMainVersion(book.id,{chapterId:chapter.id,versionId:''});
  assert.equal(effectiveChapter(store.get('chapter',chapter.id)).text,chapter.text);
  const recast=await run('rewrite',{model:'gemini-hydrogen',chapterId:second.result.chapterId});
  assert.equal(recast.status,'done');
  assert.equal(store.get('chapter-version',recast.result.versionId).original,false);
  raw=JSON.stringify(calls[3].body);
  assert.match(raw,/正文版本 1/);assert.doesNotMatch(raw,/正文版本 2|正文版本 3/);
  assert.match(raw,/续写第二章/);
  await run('write',{model:'gemini',instruction:'继续第三章'});
  raw=JSON.stringify(calls[4].body);
  assert.match(raw,/正文版本 1/);assert.doesNotMatch(raw,/正文版本 2/);
  assert.throws(()=>studio.setMainVersion(book.id,{chapterId:chapter.id,versionId:recast.result.versionId}),/不属于/);
  assert.equal(store.all('chapter-version').length,2);
});

test('failed writes retain the exact submitted request and older failures retain their instruction',async t=>{
  const {store,book,calls,run}=fixture(t);
  const refused=await run('write',{model:'gemini-hydrogen',instruction:'synthetic_refusal'});
  assert.equal(refused.status,'failed');
  assert.match(refused.error,/拒绝/);
  assert.equal(store.all('chapter').length,0);
  const saved=store.get('write-request',refused.id);
  assert.equal(saved.input,'synthetic_refusal');
  assert.deepEqual(readWritingRequest(store,saved),calls[0].body);
  store.put('job',{id:'legacy',type:'write',status:'failed',bookId:book.id,params:{model:'gemini',instruction:'可恢复的旧指令'},created:refused.created});
  recoverWritingRequests(store);
  assert.equal(store.get('write-request','legacy').input,'可恢复的旧指令');
  assert.equal(store.get('write-request','legacy').sha256,undefined);
});
