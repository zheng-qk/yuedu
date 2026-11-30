import test from 'node:test';import assert from 'node:assert/strict';
import {mergeLibrary,resolveConflict,sharedRows,digest,validateRows} from '../src/mobile-merge.mjs';
const row=(kind,value)=>({kind,id:value.id,value,updated:'2026-10-26T01:00:00Z'}),book={id:'b1',title:'Story',premise:'premise',style:'style',epoch:'epoch',stage:'writing',archived:false},memory={id:'current',version:1,cards:[{name:'丫丫',traits:'calm',notes:'fixed'},{name:'邦邦',traits:'kind',notes:''}],canon:{relationship:'together'},summaries:[],sources:[],conflicts:[]};
const chapter=(id,number,text)=>row('chapter',{id,bookId:'b1',number,title:'Chapter '+number,text,images:[]});
const base=[row('book',book),row('memory',memory),chapter('c1',1,'common')];
const get=(rows,kind,id)=>rows.find(r=>r.kind===kind&&r.id===id)?.value;
const options={deviceId:'p60',now:'2026-10-26T02:00:00Z'};
test('three-way sync combines independent fields and new records without overwriting',()=>{
  const desktop=structuredClone(base),phone=structuredClone(base);get(desktop,'book','b1').title='PC name';get(phone,'book','b1').style='Phone style';get(desktop,'memory','current').cards[0].traits='new traits';get(phone,'memory','current').canon.relationship='new baseline';phone.push(row('chat',{id:'chat1',text:'phone chat'}));
  const m=mergeLibrary({desktop,phone,base,...options});assert.equal(m.conflicts,0);assert.equal(get(m.rows,'book','b1').title,'PC name');assert.equal(get(m.rows,'book','b1').style,'Phone style');assert.equal(get(m.rows,'memory','current').cards[0].traits,'new traits');assert.equal(get(m.rows,'memory','current').canon.relationship,'new baseline');assert.equal(get(m.rows,'chat','chat1').text,'phone chat');
});
test('legacy manual mode preserves both values and rejects stale targets',()=>{
  const desktop=structuredClone(base),phone=structuredClone(base);get(desktop,'memory','current').cards[0].notes='desktop note';get(phone,'memory','current').cards[0].notes='phone note';const m=mergeLibrary({desktop,phone,base,...options,conflictPolicy:'manual'});assert.equal(m.conflicts,1);const conflict=m.rows.find(r=>r.kind==='sync-conflict');assert.equal(conflict.value.phoneValue,'phone note');assert.equal(conflict.value.desktopValue,'desktop note');const resolved=resolveConflict(m.rows,conflict.id,'phone');assert.equal(get(resolved,'memory','current').cards[0].notes,'phone note');assert.equal(get(resolved,'sync-conflict',conflict.id).status,'resolved');const changed=structuredClone(m.rows);get(changed,'memory','current').cards[0].notes='later edit';assert.throws(()=>resolveConflict(changed,conflict.id,'phone'),/又被修改/);
});
test('concurrent next chapters become separate complete story branches',()=>{
  const desktop=[...structuredClone(base),chapter('pc2',2,'PC story'),chapter('pc3',3,'PC future')],phone=[...structuredClone(base),chapter('ph2',2,'phone story'),chapter('ph3',3,'phone future')];const m=mergeLibrary({desktop,phone,base,...options});assert.equal(m.branches.length,1);const id=m.branches[0].branchId;assert.deepEqual(m.rows.filter(r=>r.kind==='chapter'&&r.value.bookId==='b1').map(r=>r.value.text).sort(),['PC future','PC story','common'].sort());assert.deepEqual(m.rows.filter(r=>r.kind==='chapter'&&r.value.bookId===id).sort((a,b)=>a.value.number-b.value.number).map(r=>r.value.text),['common','phone story','phone future']);assert.notEqual(get(m.rows,'book','b1').epoch,'epoch');
  const repeat=mergeLibrary({desktop:m.rows,phone,base,...options});assert.equal(repeat.branches.length,0);assert.equal(repeat.rows.filter(r=>r.kind==='book').length,2);assert.equal(get(repeat.rows,'chapter','ph2').bookId,id);
  phone.push(chapter('ph4',4,'phone later offline'));const lostResponse=mergeLibrary({desktop:m.rows,phone,base,...options});assert.equal(get(lostResponse.rows,'chapter','ph4').bookId,id);assert.equal(lostResponse.rows.filter(r=>r.kind==='book').length,2);
});
test('repeated sync converges and ignores credentials, jobs and provider sessions',()=>{
  const input=[...base,row('replay',{id:'private-context',messages:['secret signature']}),row('settings',{id:'app',mainProvider:'cpa'}),row('job',{id:'running',status:'running'})];const first=mergeLibrary({desktop:input,phone:base,base:[],...options});const second=mergeLibrary({desktop:first.rows,phone:first.rows,base:first.rows,...options});assert.equal(first.revision,second.revision);assert.equal(second.rows.length,3);assert.equal(digest(sharedRows(first.rows)),digest(sharedRows(second.rows)));
});
test('first empty phone takes existing memory; archive changes are merged, missing rows are retained',()=>{const phone=[row('memory',{...memory,version:0,cards:memory.cards.map(c=>({...c,traits:'',notes:''})),canon:{}})];const m=mergeLibrary({desktop:base,phone,...options});assert.equal(m.conflicts,0);assert.equal(get(m.rows,'memory','current').cards[0].notes,'fixed');assert.ok(get(m.rows,'chapter','c1'));const changed=structuredClone(base);get(changed,'book','b1').archived=true;assert.equal(get(mergeLibrary({desktop:base,phone:changed,base,...options}).rows,'book','b1').archived,true);});
test('sync rejects malformed records and image traversal before applying data',()=>{assert.throws(()=>validateRows([row('chapter',{id:'c1',number:1,text:'text',images:[{filename:'../key'}]})]),/文件名/);assert.throws(()=>validateRows([base[0],base[0]]),/重复/);});

test('overlapping edits choose current phone content, preserve an audit, and converge after lost responses',()=>{
  const desktop=structuredClone(base),phone=structuredClone(base);get(desktop,'chapter','c1').text='Desktop edit';get(phone,'chapter','c1').text='Latest phone edit';
  const result=mergeLibrary({desktop,phone,base,...options});assert.equal(result.conflicts,0);assert.equal(get(result.rows,'chapter','c1').text,'Latest phone edit');
  const audit=result.rows.find(r=>r.kind==='sync-conflict').value;assert.equal(audit.status,'resolved');assert.equal(audit.choice,'phone');assert.equal(audit.desktopValue,'Desktop edit');
  const retry=mergeLibrary({desktop:result.rows,phone,base,...options});assert.equal(retry.conflicts,0);assert.equal(retry.revision,result.revision);
});
test('stale legacy conflicts use the live phone value even when unchanged since the last baseline',()=>{
  const desktop=structuredClone(base),phone=structuredClone(base);get(desktop,'chapter','c1').text='Desktop modified again';
  const conflict=row('sync-conflict',{id:'old',recordKind:'chapter',recordId:'c1',path:['text'],status:'open',desktopValue:'old desktop',phoneValue:'stale phone'});
  const nested=row('sync-conflict',{id:'nested',recordKind:'sync-conflict',recordId:'old',path:['phoneValue'],status:'open',phoneValue:'also stale'});
  desktop.push(conflict,nested);phone.push(structuredClone(conflict));
  const result=mergeLibrary({desktop,phone,base,...options});assert.equal(get(result.rows,'chapter','c1').text,'common');assert.equal(result.conflicts,0);assert.equal(result.rows.filter(r=>r.kind==='sync-conflict').length,2);
  assert.equal(get(result.rows,'sync-conflict','old').phoneValue,'stale phone'); // Historical evidence stays immutable.
  const repeat=mergeLibrary({desktop:result.rows,phone:result.rows,base:result.rows,...options});assert.equal(repeat.revision,result.revision);
});
test('phone priority handles nested legacy fields and conflicting option arrays without duplicate options',()=>{
  const desktop=structuredClone(base),phone=structuredClone(base);get(desktop,'memory','current').cards[0].notes='new PC note';get(phone,'memory','current').cards[0].notes='current phone note';
  desktop.push(row('sync-conflict',{id:'notes',recordKind:'memory',recordId:'current',path:['cards','@name:丫丫','notes'],status:'open',phoneValue:'old note'}));
  get(desktop,'chapter','c1').nextOptions=[{title:'PC option',text:'PC plot'}];get(phone,'chapter','c1').nextOptions=[{title:'Phone option',text:'Phone plot'}];
  const result=mergeLibrary({desktop,phone,base,...options});assert.equal(get(result.rows,'memory','current').cards[0].notes,'current phone note');assert.deepEqual(get(result.rows,'chapter','c1').nextOptions,get(phone,'chapter','c1').nextOptions);assert.equal(result.conflicts,0);
});
test('phone priority repairs only verified encoding damage while retaining legitimate phone edits',()=>{
  const desktop=structuredClone(base),phone=structuredClone(base);get(desktop,'chapter','c1').text='雨停了。';get(phone,'chapter','c1').text='雨���了。';
  assert.equal(get(mergeLibrary({desktop,phone,base,...options}).rows,'chapter','c1').text,'雨停了。');
  get(phone,'chapter','c1').text='雨又下了。';assert.equal(get(mergeLibrary({desktop,phone,base,...options}).rows,'chapter','c1').text,'雨又下了。');
});
