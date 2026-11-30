import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/store.mjs';

test('request history pages include every record beyond the state preview with stable ties',()=>{
  const store=new Store(':memory:');
  try{
    for(let i=0;i<147;i++)store.put('ledger',{id:`request-${String(i).padStart(3,'0')}`,status:'done'});
    store.db.exec("UPDATE objects SET updated='2026-10-26T00:00:00.000Z' WHERE kind='ledger'");
    const pages=Array.from({length:5},(_,n)=>store.ledgerPage(n));
    assert.deepEqual(pages.map(p=>p.items.length),[30,30,30,30,27]);
    assert.ok(pages.every((p,i)=>p.total===147&&p.page===i));
    const ids=pages.flatMap(p=>p.items.map(r=>r.id));
    assert.equal(new Set(ids).size,147);
    assert.equal(ids[0],'request-146');assert.equal(ids.at(-1),'request-000');
    assert.deepEqual(store.ledgerPage(100),pages[4]);
    for(const bad of [-1,1.5,NaN,1000001])assert.throws(()=>store.ledgerPage(bad),/页码无效/);
  }finally{store.close();}
});

test('empty request history still has a valid first page',()=>{
  const store=new Store(':memory:');
  try{assert.deepEqual(store.ledgerPage(3),{page:0,total:0,items:[]});}finally{store.close();}
});
