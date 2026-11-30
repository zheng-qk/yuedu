import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store,initialize} from '../src/store.mjs';
import {Studio} from '../src/service.mjs';
import {MobileGateway} from '../src/mobile-gateway.mjs';
import {DRACONIA,addCharacterReference,withDraconia} from '../src/characters.mjs';
import {addImageScenes} from '../src/image-scenes.mjs';
import {characterReferences,referencesFor} from '../src/reference-images.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFSsAAAAASUVORK5CYII=','base64');

test('the saved cast scopes planning, continuation, memory patches and rewrite',async t=>{
  const store=new Store(':memory:'),bodies=[];initialize(store);t.after(()=>store.close());
  const old=store.get('memory','current');store.put('memory',{...old,cards:withDraconia(old.cards.map(c=>({...c,traits:'ONLY_LEGACY_CARD'})))});
  const studio=new Studio(store,{}, {writer:async(model,body)=>{
    bodies.push(body);const text='小城来信\n\n在街边收到一封信。';return {text,stop:'stop',assistant:{role:'model',parts:[{text}]}};
  }});studio.stopped=true;
  const book=studio.createBook({cast:[DRACONIA.name]});
  const run=async(type,p)=>{const j=studio.enqueue(type,{bookId:book.id,model:'gemini',...p});studio.stopped=false;await studio.pump();studio.stopped=true;const done=store.get('job',j.id);assert.equal(done.status,'done');return done;};
  await run('plan',{message:'构思一封来信'});
  assert.throws(()=>studio.setCast(book.id,['丫丫']),/第一轮/);
  studio.setStage(book.id,'writing');
  const memory=store.get('memory','current');store.put('memory',{...memory,version:memory.version+1,cards:memory.cards.map(c=>c.name===DRACONIA.name?{...c,traits:c.traits+' 她仍然守时。'}:c)});
  const written=await run('write',{instruction:'收到来信'});
  await run('rewrite',{chapterId:written.result.chapterId,model:'gemini-carbon'});
  for(const body of bodies){assert.match(JSON.stringify(body),/德拉科妮娅马尔福/);assert.doesNotMatch(JSON.stringify(body),/ONLY_LEGACY_CARD|"邦邦"|"丫丫"/);}
  assert.match(JSON.stringify(bodies[1]),/她仍然守时/);
  assert.deepEqual(bodies[2],bodies[1]);
});

test('uploaded references join sync by bytes and only the cast in the scene receives them',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'novel-cast-'));fs.mkdirSync(path.join(directory,'images'));
  const store=new Store(path.join(directory,'novel.sqlite'));initialize(store);
  const gateway=new MobileGateway({directory});t.after(()=>{gateway.db.close();store.close();fs.rmSync(directory,{recursive:true,force:true});});
  const old=store.get('memory','current');store.put('memory',{...old,cards:withDraconia(old.cards)});
  const base=gateway.raw(),filename=addCharacterReference(store,directory,DRACONIA.name,png),pcName=addCharacterReference(store,directory,'丫丫',png);
  assert.throws(()=>addCharacterReference(store,directory,'邦邦',Buffer.from('invalid')),/JPG/);
  const pc=store.get('memory','current'),phone=structuredClone(base);
  phone.find(r=>r.kind==='memory').value.characterRefs={[filename]:DRACONIA.name};
  store.put('memory',{...pc,characterRefs:{[pcName]:'丫丫'}});
  const combined=gateway.merge({deviceId:'test-phone',rows:phone,baseRows:base});
  assert.deepEqual(combined.images.map(x=>x.name).sort(),[filename,pcName].sort());
  assert.deepEqual(fs.readFileSync(path.join(directory,'images',filename)),png);
  const candidates=characterReferences(store.get('memory','current'),[],directory),book={cast:[DRACONIA.name,'丫丫']};
  const result=addImageScenes({total:1,scenes:[],autoReferences:true},[{title:'来信',prompt:'她在庭院读信',characters:[DRACONIA.name]}],referencesFor(candidates,book),[DRACONIA]);
  assert.deepEqual(result.scenes[0].referenceNames,[filename]);
  assert.match(result.scenes[0].prompt,/德拉科妮娅马尔福的外貌参考图/);
  assert.doesNotMatch(result.scenes[0].prompt,/丫丫/);
  assert.ok(!referencesFor(candidates,{cast:[]}).length);
});
