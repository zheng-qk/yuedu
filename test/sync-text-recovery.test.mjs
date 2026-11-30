import test from 'node:test';import assert from 'node:assert/strict';
import {recoverText,recoverRows,combineTransportText,conflictEvidence} from '../src/sync-text-recovery.mjs';
test('transport recovery restores only split Unicode characters, including emoji, from matching originals',()=>{
  const text='下一章，雨停了。🌙';
  for(const character of ['一','，','🌙'])for(let n=2;n<=Buffer.byteLength(character);n++)assert.equal(recoverText(text.replace(character,'\ufffd'.repeat(n)),[text]),text);
  assert.equal(combineTransportText('雨��了，灯亮了。','雨停了，灯���了。'),'雨停了，灯亮了。');
  assert.equal(recoverText('雨��了，灯亮了。',['雨停了，灯���了。','雨停了，灯亮了。']),'雨停了，灯亮了。');
});
test('recovery never overwrites real edits, single replacements, unrelated text or ambiguous history',()=>{
  for(const text of ['雨停了。','雨�了。','雨��了。后来回家了。','雨����了。'])assert.equal(recoverText(text,['雨停了。']),text);
  assert.equal(recoverText('雨��了。',['雨停了。','雨大了。']),'雨��了。');
  assert.equal(recoverText('雨��了。',['雨AA了。']),'雨��了。');
});
test('adjacent damaged characters recover only when the complete saved response matches',()=>{
  const original='第一段：安静的空气。\n第二段：她回来了。',damaged='第一段：安静������气。\n第二段：她回来���。';
  assert.equal(recoverText(damaged,[original]),original);
  assert.equal(combineTransportText(original,damaged),original);
  assert.equal(recoverText(damaged,['第一段：安静的空气。\n第二段：她不来了。']),damaged);
  assert.equal(recoverText('甲����乙',['甲文字乙']),'甲文字乙');
  assert.equal(recoverText('甲����乙',['甲A字乙']),'甲����乙');
  assert.equal(recoverText('甲����乙',['甲字乙']),'甲����乙');
  assert.equal(recoverText('甲����乙',['甲文字乙','甲中字乙']),'甲����乙');
});
test('row recovery matches stable record and nested image identities, retaining audit originals',()=>{
  const rows=[{kind:'chapter',id:'a',value:{id:'a',text:'雨��了。',images:[{id:'i',prompt:'月���落下。'}]}},{kind:'sync-conflict',id:'c',value:{phoneValue:'雨��了。'}}];
  const sources=[{kind:'chapter',id:'different',value:{text:'雨大了。'}},{kind:'chapter',id:'a',value:{text:'雨停了。',images:[{id:'other',prompt:'月球落下。'},{id:'i',prompt:'月光落下。'}]}}];
  const fixed=recoverRows(rows,sources);assert.equal(fixed[0].value.text,'雨停了。');assert.equal(fixed[0].value.images[0].prompt,'月光落下。');assert.equal(fixed[1].value.phoneValue,'雨��了。');assert.equal(rows[0].value.text,'雨��了。');
});
test('conflict audit values can corroborate a damaged string without replaying old edits',()=>{
  const rows=[{kind:'chapter',id:'c',value:{id:'c',text:'新写的正文',images:[{id:'i',prompt:'月���落下。'}]}}];
  const evidence=conflictEvidence([{kind:'sync-conflict',value:{recordKind:'chapter',recordId:'c',path:['images','@id:i','prompt'],desktopValue:'月光落下。',phoneValue:'月光落下。'}}]);
  const fixed=recoverRows(rows,evidence);assert.equal(fixed[0].value.images[0].prompt,'月光落下。');assert.equal(fixed[0].value.text,'新写的正文');
});
