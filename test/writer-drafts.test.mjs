import test from 'node:test';
import assert from 'node:assert/strict';
import {createApi,clearAcceptedWritingDraft} from '../public/api-client.js';
import {Store,initialize} from '../src/store.mjs';
import {Studio} from '../src/service.mjs';
const request={type:'write',bookId:'book',instruction:'写下一章',requestId:'once'};
function disk(){const values=new Map();return {getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};}

test('accepted writing clears only its own submitted text and preserves newer edits and other books',async()=>{
  const drafts={book:request.instruction,other:'另一部小说的新草稿'};
  let resolve;const response=new Promise(r=>{resolve=r;});
  const api=createApi(disk(),async()=>new Response(await response),{onAccepted:(job,p)=>clearAcceptedWritingDraft(drafts,job,p)});
  const pending=api('/api/jobs',request);drafts.book='等待提交结果时写下的新想法';
  resolve(JSON.stringify({id:'job',type:'write',bookId:'book',params:request}));await pending;
  assert.equal(drafts.book,'等待提交结果时写下的新想法');assert.equal(drafts.other,'另一部小说的新草稿');
  drafts.book=request.instruction;await api('/api/jobs',request);assert.equal(drafts.book,undefined);assert.equal(drafts.other,'另一部小说的新草稿');
  drafts.book='旧版保留的已提交要求';assert.equal(clearAcceptedWritingDraft(drafts,{type:'write',bookId:'book',input:drafts.book}),true);
});

test('failed/unknown submissions keep draft; polling or retry clears it only after server acceptance is confirmed',async()=>{
  const storage=disk(),drafts={book:request.instruction};let count=0;
  let api=createApi(storage,async()=>{count++;throw TypeError('connection lost');},{onAccepted:(job,p)=>clearAcceptedWritingDraft(drafts,job,p)});
  await assert.rejects(api('/api/jobs',request));assert.equal(drafts.book,request.instruction);assert.equal(api.pending().length,1);
  api.reconcile({jobs:[]});assert.equal(drafts.book,request.instruction);
  api.reconcile({jobs:[{id:'job',type:'write',bookId:'book',requestId:'once',status:'running'}]});assert.equal(drafts.book,undefined);assert.equal(count,1);
  drafts.book=request.instruction;api=createApi(disk(),async()=>new Response(JSON.stringify({error:'已有写作任务'}),{status:400}),{onAccepted:(job,p)=>clearAcceptedWritingDraft(drafts,job,p)});
  await assert.rejects(api('/api/jobs',request));assert.equal(drafts.book,request.instruction);
});

test('new illustration jobs default to two; an explicit one-picture selection remains one',()=>{
  const store=new Store(':memory:');initialize(store);assert.equal(store.get('settings','app').imageCount,2);
  const studio=new Studio(store,{});studio.stopped=true;
  try{
    const book=studio.createBook({title:'默认两张'});studio.setStage(book.id,'writing');store.put('chapter',{id:'chapter',bookId:book.id,number:1,title:'第一章',text:'测试正文',images:[]});
    const image=studio.enqueue('images',{chapterId:'chapter',referenceIds:[]});assert.equal(image.params.count,2);
    const single=studio.enqueue('images',{chapterId:'chapter',referenceIds:[],count:1});assert.equal(single.params.count,1);
    const writing=studio.enqueue('write',{bookId:book.id,model:'ds',instruction:'第二章',illustrate:true,referenceIds:[]});assert.equal(writing.params.imageCount,2);
    store.put('settings',{...store.get('settings','app'),imageCount:1});const preferred=studio.enqueue('images',{chapterId:'chapter',referenceIds:[]});assert.equal(preferred.params.count,1);
  }finally{store.close();}
});
