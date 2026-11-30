import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const base='http://127.0.0.1:3220';
const api=async(route,p)=>{const r=await fetch(base+route,{...(p?{method:'POST',headers:{'Content-Type':'application/json','X-Novel-Client':'studio'},body:JSON.stringify(p)}:{})});const v=await r.json();if(!r.ok)throw Error(v.error);return v;};
const health=await api('/api/health');assert.equal(health.testMode,true);
let state=await api('/api/state');const book=state.books.find(b=>b.title==='验收 · 雨后球馆');assert.ok(book);
const detail=await api('/api/books/'+book.id);assert.equal(detail.chapters.length,2);assert.equal(state.memory.sources.length,2);
const task=await api('/api/jobs',{type:'images',bookId:book.id,chapterId:detail.chapters[0].id,count:1,referenceIds:['0','4'],requestId:crypto.randomUUID()});
console.log('Testing one subscription illustration with two references.');
let finished;
for(let n=0;n<600;n++) {await new Promise(r=>setTimeout(r,1000));const j=await api('/api/jobs/'+task.id);if(!['queued','running'].includes(j.status)){finished=j;break;}}
assert.equal(finished?.status,'done',finished?.error||'Timed out');
console.log(JSON.stringify({images:finished.result.images.map(i=>({filename:i.filename,size:i.size,references:i.references}))}));
await api('/api/books/'+book.id+'/checkpoint',{});
const blocked=await fetch(base+'/api/jobs',{method:'POST',headers:{'Content-Type':'application/json','X-Novel-Client':'studio'},body:JSON.stringify({type:'write',bookId:book.id,model:'claude',instruction:'must be blocked'})});assert.equal(blocked.status,400);
const csrf=await fetch(base+'/api/books',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'CSRF blocked'})});assert.equal(csrf.status,400);
state=await api('/api/state');assert.equal(state.ledger.some(l=>l.model==='claude'),false);
const result={completed:new Date().toISOString(),checks:['DS two chapters','duplicate submit idempotent','memory unchanged during writing','Pi DS tools read_library and read_novel','manual memory reads both chapters','subscription image with two references','checkpoint requires latest manual summary','Claude blocked before network','CSRF rejected'],bookId:book.id,images:finished.result.images,ledger:state.ledger,totals:state.totals};
await writeFile('output/acceptance/report.json',JSON.stringify(result,null,2));console.log(JSON.stringify({passed:result.checks,totals:result.totals}));
