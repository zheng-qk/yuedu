import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store,initialize} from '../src/store.mjs';
test('SQLite backup restores complete objects while WAL is active',async()=>{
  const folder=mkdtempSync(path.join(tmpdir(),'novel-backup-test-'));
  const s=new Store(path.join(folder,'active.sqlite'));initialize(s);s.put('chapter',{id:'chapter',text:'完整正文与丫丫'});
  const filename=await s.backup(folder),restored=new Store(filename);
  assert.equal(restored.get('chapter','chapter').text,'完整正文与丫丫');assert.equal(restored.get('memory','current').version,0);
  restored.close();s.close();
  assert.ok(path.resolve(folder).startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(folder).startsWith('novel-backup-test-'));
  rmSync(folder,{recursive:true});
});
