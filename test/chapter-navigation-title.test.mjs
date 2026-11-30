import test from 'node:test';import assert from 'node:assert/strict';
import {readerChapters,readerPosition,chapterBody} from '../public/chapter-reader.js';
import {chapterTitle,titledChapter} from '../src/chapter-title.mjs';
import {Store,initialize} from '../src/store.mjs';import {Studio} from '../src/service.mjs';
import {mergeLibrary} from '../src/mobile-merge.mjs';

test('reader arrows navigate both ways between the latest saved chapter and the live draft',()=>{
  const chapters=['a','b','c'].map((id,i)=>({id,number:i+1}));
  assert.deepEqual(readerPosition(chapters,null),{index:2,current:chapters[2],previous:chapters[1],next:null});
  assert.equal(readerPosition(chapters,'a').previous,null);assert.equal(readerPosition(chapters,'a').next.id,'b');
  assert.equal(readerPosition(chapters,'b').previous.id,'a');assert.equal(readerPosition(chapters,'b').next.id,'c');
  const entries=readerChapters(chapters,{id:'writing'}),draft=entries.at(-1);
  assert.deepEqual(draft,{id:'',number:4,title:'正在续写',live:true});
  assert.equal(readerPosition(entries,'c').next,draft);
  assert.equal(readerPosition(entries,draft.id).previous.id,'c');
  assert.equal(readerPosition(entries,draft.id).next,null);
  assert.equal(readerPosition(entries,null).current,draft);
  const completed=[...chapters,{id:'d',number:4,jobId:'writing'}];
  assert.equal(readerChapters(completed,{id:'writing'}),completed);
  assert.equal(readerPosition(completed,null).current.id,'d');
  assert.equal(readerPosition([],null).current,null);assert.equal(readerPosition([{id:'only'}],null).next,null);
});

test('generated display titles preserve original body and suppress only its old heading',()=>{
  const c={id:'c',title:'旧标题',text:'## 旧标题\n\n正文第一段。',images:[{id:'saved'}]},t=titledChapter(c,'# 第 9 章 新的标题','job','now');
  assert.equal(t.title,'新的标题');
  const clean=titledChapter(c,'# 第九章：雨停以后','job','now');assert.equal(clean.title,'雨停以后');
  assert.equal(clean.text,c.text);assert.deepEqual(clean.images,c.images);assert.equal(chapterBody(clean),'正文第一段。');
  const narrative={title:'她站在门口，雨停了。',text:'她站在门口，雨停了。\n\n另一段。'};
  assert.equal(chapterBody(titledChapter(narrative,'归途','job','now')),narrative.text);
  assert.equal(titledChapter(clean,'另一个标题','retry','later'),clean);
  for(const invalid of [undefined,42,'','第九章','换行\n标题','<img src=x>', '长'.repeat(61)])assert.throws(()=>chapterTitle(invalid),/章标题/);
});

function fixture(t,{selection,image}={}){
  const store=new Store(':memory:');initialize(store);let managerCalls=0,imageCalls=0;const prompts=[];
  const studio=new Studio(store,{}, {writer:async()=>{throw Error('Unexpected writer call');},subscriptionImage:async(...args)=>{imageCalls++;return image?image(...args):{filename:'test.png',usage:null};}});studio.stopped=true;
  const b=studio.createBook({title:'测试'}),chapter=studio.importChapter(b.id,{title:'旧标题',text:'旧标题\n\n两人在窗边喝茶。后来他们去了花园散步。'});
  studio.manager=async(j,prompt)=>{managerCalls++;prompts.push(prompt);return JSON.stringify(selection?await selection(managerCalls,j):{chapterTitle:managerCalls===1?'雨停以后':'不应改名',scenes:[{title:managerCalls===1?'窗边喝茶':'花园散步',prompt:managerCalls===1?'两人在窗边喝茶':'两人在花园散步'}]});};
  t.after(async()=>{await studio.stop();store.close();});
  const run=async()=>{studio.stopped=false;await studio.pump();studio.stopped=true;};
  return {store,studio,chapter,prompts,run,counts:()=>({manager:managerCalls,image:imageCalls})};
}

test('chapter title is durably saved before image request and survives failed image/retry without changing prose',async t=>{
  let f;f=fixture(t,{image:async()=>{assert.equal(f.store.get('chapter',f.chapter.id).title,'雨停以后');if(f.counts().image<=4)throw Error('HTTP 503');return {filename:'retry.png',usage:null};}});
  const job=f.studio.enqueue('images',{chapterId:f.chapter.id,count:1,referenceIds:[]});await f.run();
  assert.equal(f.store.get('job',job.id).status,'failed');assert.equal(f.store.get('job',job.id).chapterTitle,'雨停以后');
  assert.equal(f.store.get('chapter',f.chapter.id).text,f.chapter.text);assert.equal(f.store.get('chapter',f.chapter.id).bodyTitle,'旧标题');
  f.studio.retryImages(job.id,{requestId:'retry-title'});await f.run();assert.equal(f.store.get('job',job.id).status,'done');
  assert.equal(f.store.get('chapter',f.chapter.id).title,'雨停以后');assert.deepEqual(f.counts(),{manager:2,image:5});
  assert.match(f.prompts[0],/submit_image_plan/);assert.match(f.prompts[1],/沿用已确定/);
});

test('invalid title never starts an image call or overwrites saved chapter',async t=>{
  const f=fixture(t,{selection:()=>({scenes:[{title:'喝茶',prompt:'在窗边喝茶'}]})});const job=f.studio.enqueue('images',{chapterId:f.chapter.id,count:1,referenceIds:[]});await f.run();
  assert.equal(f.store.get('job',job.id).status,'failed');assert.match(f.store.get('job',job.id).error,/章标题/);assert.equal(f.counts().image,0);assert.deepEqual(f.store.get('chapter',f.chapter.id),f.chapter);
});

test('legacy saved image plan receives its missing chapter title without reselecting scenes',async t=>{
  const f=fixture(t,{selection:()=>({chapterTitle:'窗前的时光',scenes:[]})}),job=f.studio.enqueue('images',{chapterId:f.chapter.id,count:1,referenceIds:[]});
  f.store.put('job',{...job,imagePlan:{version:1,total:1,referenceNames:[],scenes:[{index:0,title:'原画面',scenePrompt:'原提示词',prompt:'原提示词'}]}});await f.run();
  assert.equal(f.store.get('job',job.id).status,'done');assert.match(f.prompts[0],/仅拟定章标题/);assert.equal(f.store.get('chapter',f.chapter.id).title,'窗前的时光');assert.equal(f.store.get('chapter',f.chapter.id).images[0].prompt,'原提示词');
});

test('generated chapter title and original heading merge together with images added on the other device',()=>{
  const original={id:'c',bookId:'b',number:1,title:'旧标题',text:'旧标题\n\n正文。',images:[]};
  const row=(kind,value)=>({kind,id:value.id,value,updated:'now'}),base=[row('book',{id:'b',title:'书'}),row('chapter',original)];
  const desktop=[base[0],row('chapter',{...original,images:[{id:'image',filename:'1234.png'}]})];
  const phone=[base[0],row('chapter',titledChapter(original,'雨停以后','job','now'))];
  const merged=mergeLibrary({base,desktop,phone});const chapter=merged.rows.find(r=>r.kind==='chapter').value;
  assert.equal(merged.conflicts,0);assert.equal(chapter.title,'雨停以后');assert.equal(chapter.bodyTitle,'旧标题');assert.equal(chapter.text,original.text);assert.equal(chapter.images.length,1);
});
