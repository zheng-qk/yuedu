import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {NarrationAudio,byteRange,waveInfo,serveAudio} from '../src/narration-audio.mjs';
import {Writable} from 'node:stream';

function wave(){const b=Buffer.alloc(64044);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(64000,40);return b;}
const voices=async()=>[{id:'Huihui',name:'慧慧',lang:'zh-CN'}];
const chapter={id:'1',title:'雨后',text:'# 雨后\n\n丫丫推开窗。**邦邦**端来热茶。![配图不要读](image.png)'};
async function finish(service,id){for(let n=0;n<200;n++){const value=await service.status(id);if(!['queued','generating'].includes(value.status))return value;await new Promise(r=>setTimeout(r,5));}throw Error('test synthesis timed out');}

test('chapter audio deduplicates concurrent requests, strips non-body text, and survives restart without synthesizing again',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'novel-audio-'));t.after(()=>rm(directory,{recursive:true,force:true}));const calls=[];
  const service=new NarrationAudio({directory,listVoices:voices,synthesize:async request=>{calls.push(request);await writeFile(request.output,wave());}});t.after(()=>service.close());
  const tasks=await Promise.all(Array.from({length:8},()=>service.prepare(chapter)));
  assert.equal(new Set(tasks.map(x=>x.id)).size,1);const ready=await finish(service,tasks[0].id);
  assert.equal(ready.status,'ready',ready.error);assert.equal(ready.duration,2);assert.equal(calls.length,1);assert.equal(calls[0].text,'丫丫推开窗。邦邦端来热茶。');
  const restarted=new NarrationAudio({directory,listVoices:voices,synthesize:()=>{throw Error('cached audio must not call synthesizer');}});t.after(()=>restarted.close());
  const cached=await restarted.prepare(chapter);assert.equal(cached.cached,true);assert.equal(cached.url,ready.url);
  assert.equal((await restarted.status(ready.id)).status,'ready');
  await assert.rejects(()=>restarted.audioPath('../credentials'),/不存在/);
});

test('local speech queue is bounded, isolates failures, rejects partial files, and allows an explicit retry',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'novel-audio-'));t.after(()=>rm(directory,{recursive:true,force:true}));let release,attempt=0;
  const firstGate=new Promise(resolve=>{release=resolve;});
  const service=new NarrationAudio({directory,listVoices:voices,maxPending:2,synthesize:async ({output})=>{attempt++;if(attempt===1){await firstGate;await writeFile(output,Buffer.from('broken'));}else await writeFile(output,wave());}});t.after(()=>service.close());
  const one=await service.prepare(chapter),two=await service.prepare({...chapter,text:'第二章正文。'});
  await assert.rejects(()=>service.prepare({...chapter,text:'第三章正文。'}),/较多/);
  assert.equal((await service.status(two.id)).status,'queued');release();
  assert.equal((await finish(service,one.id)).status,'failed');const second=await finish(service,two.id);assert.equal(second.status,'ready',second.error);
  const retry=await service.prepare(chapter);assert.equal(retry.id,one.id);assert.equal((await finish(service,retry.id)).status,'ready');assert.equal(attempt,3);
  const revised=await service.prepare({...chapter,text:'修改后的正文。'});assert.notEqual(revised.id,one.id);assert.equal((await finish(service,revised.id)).status,'ready');
  await assert.rejects(()=>service.prepare(chapter,'unknown'),/声音/);await assert.rejects(()=>service.prepare({...chapter,text:''}),/没有可朗读/);
});

test('WAV parsing and HTTP range delivery support seeking, suffix requests, HEAD and invalid ranges',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'novel-audio-'));t.after(()=>rm(directory,{recursive:true,force:true}));const filename=path.join(directory,'sample.wav'),content=wave();await writeFile(filename,content);
  assert.deepEqual(await waveInfo(filename),{bytes:content.length,duration:2});
  assert.deepEqual(byteRange('bytes=-10',100),{start:90,end:99});assert.deepEqual(byteRange('bytes=50-',100),{start:50,end:99});
  for(const range of ['bytes=100-','bytes=8-3','bytes=-0','bytes=0-2,4-5','bytes=','bytes=999999999999999999999-'])assert.equal(byteRange(range,100),false);
  async function request(method,range){const chunks=[];const res=new Writable({write(c,e,cb){chunks.push(c);cb();}});res.writeHead=(status,headers)=>{res.status=status;res.headers=headers;};await serveAudio({method,headers:range?{range}:{}},res,filename);return {status:res.status,headers:res.headers,body:Buffer.concat(chunks)};}
  const slice=await request('GET','bytes=100-299');assert.equal(slice.status,206);assert.equal(slice.headers['Content-Range'],`bytes 100-299/${content.length}`);assert.deepEqual(slice.body,content.subarray(100,300));
  const head=await request('HEAD');assert.equal(head.status,200);assert.equal(head.body.length,0);assert.equal(Number(head.headers['Content-Length']),content.length);
  const bad=await request('GET','bytes=999999-');assert.equal(bad.status,416);assert.equal(bad.body.length,0);
  const truncated=path.join(directory,'truncated.wav');await writeFile(truncated,content.subarray(0,80));await assert.rejects(()=>waveInfo(truncated),/不完整/);
});
