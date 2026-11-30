import test from 'node:test';
import assert from 'node:assert/strict';
import {createApi} from '../public/api-client.js';
function storage(){const data=new Map();return {getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v)};}
const json=(body,status=200)=>new Response(JSON.stringify(body),{status});
test('lost submission response survives reload and reuses the same idempotency key',async()=>{
  const disk=storage(),calls=[];let fail=true;
  const fetcher=async(_url,options)=>{calls.push(JSON.parse(options.body));if(fail)throw TypeError('Failed to fetch');return json({id:'one-job'});};
  let api=createApi(disk,fetcher);
  await assert.rejects(api('/api/jobs',{type:'images',chapterId:'c',requestId:'original'}),e=>e.code==='network'&&/尚未确认/.test(e.message));
  assert.equal(api.pending().length,1);api=createApi(disk,fetcher);fail=false;
  await api('/api/jobs',{type:'images',chapterId:'c',requestId:'new-random-click'});
  assert.equal(calls[1].requestId,'original');assert.equal(api.pending().length,0);
});
test('state polling confirms an uncertain image retry without sending another POST',async()=>{
  let calls=0;const api=createApi(storage(),async()=>{calls++;throw TypeError('Failed to fetch');});
  await assert.rejects(api('/api/jobs/j/retry',{requestId:'retry-key'}));
  api.reconcile({jobs:[{id:'j',retryRequestIds:['retry-key']}],books:[]});assert.equal(api.pending().length,0);assert.equal(calls,1);
});
test('network, proxy HTML, JSON server errors and validation errors remain distinguishable',async()=>{
  for(const response of [new Response('proxy unavailable',{status:502}),json({error:'unavailable'},503)]){
    const api=createApi(storage(),async()=>response);await assert.rejects(api('/api/jobs',{type:'images',requestId:'key'}),e=>e.code==='network');assert.equal(api.pending().length,1);
  }
  const api=createApi(storage(),async()=>json({error:'章节不存在'},400));await assert.rejects(api('/api/jobs',{requestId:'bad'}),e=>e.code==='request'&&e.message==='章节不存在');assert.equal(api.pending().length,0);
});
