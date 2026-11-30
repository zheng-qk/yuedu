import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {defaultReferences,selectReferences} from '../src/reference-images.mjs';
import {subscriptionImageBody} from '../src/providers.mjs';
import {Store,initialize} from '../src/store.mjs';
import {Studio,references} from '../src/service.mjs';

const files=['extra.jpg','yaya1.jpg','yaya2.jpg','yaya3.jpg','yaya4.jpg','bangbang-portrait.jpg'].map((name,i)=>({id:String(i),name}));
test('five original character references are preferred, explicit deselection is preserved',()=>{
  assert.deepEqual(defaultReferences(files).map(r=>r.name),['bangbang-portrait.jpg','yaya1.jpg','yaya2.jpg','yaya3.jpg','yaya4.jpg']);
  assert.equal(selectReferences(files).length,5);
  assert.deepEqual(selectReferences(files,[]),[]);
  assert.deepEqual(selectReferences(files,['2','5']).map(r=>r.name),['yaya2.jpg','bangbang-portrait.jpg']);
  for(const ids of [files.map(r=>r.id),['missing'],['1','1'],'all'])assert.throws(()=>selectReferences(files,ids));
});

test('subscription edit request carries all five original files in matching order without truncation',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'novel-refs-'));
  try{
    const refs=[];
    for(let i=1;i<=5;i++){const name=path.join(dir,i+'.jpg');await writeFile(name,Buffer.from('original-'+i));refs.push({path:name,mime:'image/jpeg'});}
    const body=await subscriptionImageBody('scene',refs);
    assert.equal(body.images.length,5);assert.equal(body.model,'gpt-image-2');assert.equal(body.prompt,'scene');
    assert.deepEqual(body.images.map(i=>Buffer.from(i.image_url.split(',')[1],'base64').toString()),[1,2,3,4,5].map(i=>'original-'+i));
    assert.equal((await subscriptionImageBody('scene',[])).images,undefined);
    await assert.rejects(subscriptionImageBody('scene',[...refs,refs[0]]),/最多选择 5/);
  }finally{
    if(path.dirname(dir)!==path.resolve(os.tmpdir())||!path.basename(dir).startsWith('novel-refs-'))throw Error('Unexpected temporary directory');
    await rm(dir,{recursive:true,force:true});
  }
});

test('chapter illustrations receive all defaults and record actual references without extra writer calls',async()=>{
  const store=new Store(':memory:');initialize(store);const calls=[],managerPrompts=[];
  const studio=new Studio(store,{}, {writer:async()=>{throw Error('Must not call writer');},subscriptionImage:async(prompt,refs)=>{
    calls.push({prompt,refs});return {filename:'offline-fixture.png',model:'subscription',usage:null};
  }});studio.stopped=true;
  studio.manager=async(_j,prompt)=>{managerPrompts.push(prompt);return JSON.stringify({chapterTitle:"日常的温度",scenes:[{title:'窗边',prompt:'丫丫和邦邦在窗边喝茶。'}]});};
  const book=studio.createBook({title:'参考图验收'}),chapter=studio.importChapter(book.id,{title:'第一章',text:'丫丫与邦邦坐在窗边。'});
  const job=studio.enqueue('images',{bookId:book.id,chapterId:chapter.id,count:1});studio.stopped=false;await studio.pump();studio.stopped=true;
  const done=store.get('job',job.id),expected=defaultReferences(references()).map(r=>r.name);
  assert.equal(done.status,'done');assert.equal(calls.length,1);assert.deepEqual(calls[0].refs.map(r=>r.name),expected);
  assert.deepEqual(store.get('chapter',chapter.id).images[0].references,expected);
  assert.equal(store.get('chapter',chapter.id).images[0].prompt,calls[0].prompt);assert.equal(done.partial,calls[0].prompt);
  assert.match(calls[0].prompt,/多张参考图代表同一个人/);assert.match(calls[0].prompt,/丫丫的外貌参考图/);
  assert.ok(calls[0].refs.every(ref=>ref.characters.length===1));
  assert.match(managerPrompts[0],/真人写实摄影风格/);assert.match(managerPrompts[0],/实际入画且有本书角色卡/);
  assert.match(calls[0].prompt,/真人写实摄影风格/);assert.match(calls[0].prompt,/不要漫画、动漫/);
  assert.match(calls[0].prompt,/必须认真逐张参考所附原始图片/);assert.match(calls[0].prompt,/保留对应人物的脸型/);
  assert.equal(store.all('ledger').length,1);assert.equal(store.all('ledger')[0].model,'subscription');store.close();
});
