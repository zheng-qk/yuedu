import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,initialize} from '../src/store.mjs';
import {Studio} from '../src/service.mjs';
import {createReplay,buildTurn,writerBody} from '../src/requests.mjs';

function fixture(){
  const store=new Store(':memory:');initialize(store);const studio=new Studio(store,{});studio.stopped=true;
  const book=studio.createBook({title:'原故事',premise:'共同背景',style:'共同写作要求'});
  const chapters=[1,2,3].map(n=>studio.importChapter(book.id,{title:`第${n}章`,text:n===3?'FUTURE_CHAPTER_ONLY':`共同前文${n}`}));
  store.put('chapter',{...chapters[0],images:[{id:'image',filename:'fixture.png',title:'共同画面'}],usage:{prompt_cache_hit_tokens:9000},cost:{usd:0.2},elapsedMs:100,jobId:'original-job'});
  store.put('replay',{...createReplay(book,store.get('memory','current'),'claude'),messages:[{role:'assistant',content:[{type:'thinking',thinking:'FUTURE_THINKING_ONLY',signature:'signed'}]}],seen:chapters.map(c=>c.id),lastCacheRead:9000});
  store.put('ledger',{id:'original-charge',bookId:book.id,cost:{usd:0.2}});
  studio.saveMemory({...store.get('memory','current'),summaries:[{bookId:book.id,summary:'FUTURE_SUMMARY_ONLY'}]},'原书第三章后更新',chapters.map(c=>({bookId:book.id,chapterId:c.id,number:c.number})));
  store.put('book',{...book,contextStartChapterIds:chapters.map(c=>c.id)});
  return {store,studio,book,chapters};
}

test('fork inherits only the selected prefix and images, without copying sessions or charges',()=>{
  const {store,studio,book,chapters}=fixture();
  const before={book:studio.book(book.id),chapters:studio.chapters(book.id),memory:store.get('memory','current'),replays:store.all('replay'),ledger:store.all('ledger')};
  const branch=studio.forkBook(book.id,{chapterId:chapters[1].id,title:'另一个方向',direction:' 留在城里 ',requestId:'once'});
  const copied=studio.chapters(branch.id);
  assert.equal(branch.premise,book.premise);assert.equal(branch.style,book.style);assert.equal(branch.fork.direction,'留在城里');assert.notEqual(branch.epoch,book.epoch);
  assert.equal(branch.contextStartChapterIds,undefined);assert.equal(copied.length,2);
  assert.deepEqual(copied.map(c=>c.text),['共同前文1','共同前文2']);assert.equal(copied[0].images[0].filename,'fixture.png');
  assert.ok(copied.every(c=>c.bookId===branch.id&&!chapters.some(old=>old.id===c.id)));
  for(const field of ['usage','cost','elapsedMs','jobId'])assert.equal(copied[0][field],undefined);
  assert.deepEqual(copied[0].inheritedFrom,{bookId:book.id,chapterId:chapters[0].id});
  assert.deepEqual({book:studio.book(book.id),chapters:studio.chapters(book.id),memory:store.get('memory','current'),replays:store.all('replay'),ledger:store.all('ledger')},before);
  assert.equal(store.all('job').length,0);store.close();
});

test('both writer requests start fresh, include all inherited prose, and exclude later plot and summaries',()=>{
  const {store,studio,book,chapters}=fixture();
  const branch=studio.forkBook(book.id,{chapterId:chapters[1].id,title:'新分支',direction:'改走水路'});
  const memory=store.get('memory','current'),copied=studio.chapters(branch.id);
  for(const model of ['ds','claude']){
    const replay=createReplay(branch,memory,model),turn=buildTurn(replay,branch,copied,memory,'顺着这个方向继续');
    const body=writerBody(replay,turn),serialized=JSON.stringify(body);
    for(const text of ['共同前文1','共同前文2','共同背景','共同写作要求','改走水路','请写第 3 章'])assert.ok(serialized.includes(text),text);
    for(const text of ['FUTURE_CHAPTER_ONLY','FUTURE_SUMMARY_ONLY','FUTURE_THINKING_ONLY'])assert.ok(!serialized.includes(text),text);
    assert.equal(replay.lastCacheRead,0);assert.equal(replay.messages.length,0);assert.deepEqual(replay.seen,[]);
    assert.equal(turn.forkApplied,true);
    if(model==='claude')assert.notEqual(body.session_id,writerBody(createReplay(book,memory,model),{messages:[]}).session_id);
    const continued={...replay,messages:[...turn.messages,{role:'assistant',content:model==='claude'?[{type:'text',text:'新第三章'}]:'新第三章'}],forkApplied:turn.forkApplied};
    const next=buildTurn(continued,branch,copied,memory,'第四章');assert.ok(!JSON.stringify(next.user).includes('故事分支：'));
  }
  store.close();
});

test('new chapters and images on a branch cannot change the original, and branches can fork again',()=>{
  const {store,studio,book,chapters}=fixture();
  const branch=studio.forkBook(book.id,{chapterId:chapters[1].id,title:'分支'}),copies=studio.chapters(branch.id);
  studio.importChapter(branch.id,{title:'新第三章',text:'BRANCH_ONLY'});
  copies[0].images.push({id:'new-image',filename:'branch.png'});store.put('chapter',copies[0]);
  assert.equal(studio.chapters(book.id)[2].text,'FUTURE_CHAPTER_ONLY');assert.equal(studio.chapters(book.id)[0].images.length,1);
  assert.equal(studio.chapters(branch.id)[2].number,3);
  const nested=studio.forkBook(branch.id,{chapterId:copies[0].id,title:'再分一次'});
  assert.equal(studio.chapters(nested.id).length,1);assert.equal(nested.fork.bookId,branch.id);assert.equal(nested.fork.rootBookId,book.id);
  store.close();
});

test('fork retry is idempotent and invalid cross-book cut points cannot create a branch',()=>{
  const {store,studio,book,chapters}=fixture();
  const p={chapterId:chapters[1].id,title:'分支',requestId:'double-click'};
  const branch=studio.forkBook(book.id,p);assert.equal(studio.forkBook(book.id,p).id,branch.id);assert.equal(studio.books().length,2);
  assert.throws(()=>studio.forkBook(branch.id,p),/本书已完成/);
  assert.throws(()=>studio.forkBook(book.id,{...p,chapterId:chapters[0].id}),/原提交不一致/);
  assert.throws(()=>studio.forkBook(book.id,{chapterId:chapters[0].id,direction:'x'.repeat(20001)}),/20000/);
  assert.equal(studio.books().length,2);assert.equal(studio.chapters(branch.id).length,2);store.close();
});
