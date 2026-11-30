import test from 'node:test';import assert from 'node:assert/strict';import {Readable} from 'node:stream';
import {readJsonBody} from '../src/http-json.mjs';
test('JSON decoding preserves Chinese and emoji at every possible network split',async()=>{
  const value={text:'雨后的来信：你好，世界🌙。\n下一章见。',nested:{title:'悦读'}};const bytes=Buffer.from(JSON.stringify(value));
  for(let at=1;at<bytes.length;at++)assert.deepEqual(await readJsonBody(Readable.from([bytes.subarray(0,at),bytes.subarray(at)])),value);
  assert.deepEqual(await readJsonBody(Readable.from([...bytes].map(b=>Buffer.from([b])))),value);
});
test('large JSON is decoded once with exact byte limits and invalid UTF-8 is rejected',async()=>{
  const value={text:'中文🌙'.repeat(16000)},bytes=Buffer.from(JSON.stringify(value)),chunks=[];for(let at=0;at<bytes.length;at+=16384)chunks.push(bytes.subarray(at,at+16384));
  assert.deepEqual(await readJsonBody(Readable.from(chunks),bytes.length),value);
  await assert.rejects(()=>readJsonBody(Readable.from(chunks),bytes.length-1),/请求过大/);
  await assert.rejects(()=>readJsonBody(Readable.from([Buffer.from('{"text":"'),Buffer.from([0xff]),Buffer.from('"}')])),/UTF-8/);
});
