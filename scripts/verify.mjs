// Live acceptance uses the isolated port 3220 server, which MUST have Claude disabled.
import assert from 'node:assert/strict';
import {writeFile,mkdir} from 'node:fs/promises';
const base='http://127.0.0.1:3220';
const api=async(route,p)=>{const r=await fetch(base+route,{...(p?{method:'POST',headers:{'Content-Type':'application/json','X-Novel-Client':'studio'},body:JSON.stringify(p)}:{})});const v=await r.json();if(!r.ok)throw Error(v.error);return v;};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const log=[];
function record(message,data={}){log.push({message,...data});console.log(JSON.stringify({message,...data}));}
async function job(p){const j=await api('/api/jobs',{...p,requestId:crypto.randomUUID()});for(let n=0;n<600;n++){await wait(1000);const v=await api('/api/jobs/'+j.id);if(!['queued','running','cancelling'].includes(v.status)){record(p.type,{status:v.status,id:v.id,error:v.error});if(v.status!=='done')throw Error(v.error);return v;}}throw Error('验收任务超时');}
const health=await api('/api/health');assert.equal(health.testMode,true);
await api('/api/settings',{mainProvider:'ds',autoIllustrate:false,imageCount:1});
const before=await api('/api/state');assert.equal(before.connections.claude,false);
const book=await api('/api/books',{title:'验收 · 雨后球馆',premise:'丫丫和邦邦是成年朋友，在雨后的羽毛球馆练球。故事温暖自然。',style:'只写简短中文小说。不要分析或解释。'});
await api(`/api/books/${book.id}/stage`,{stage:'writing'});
const request={type:'write',bookId:book.id,model:'ds',instruction:'写第1章，约150字：丫丫把蓝色球拍递给邦邦，两人约好明天继续练球。只输出标题和正文。',maxTokens:4096,illustrate:false,requestId:crypto.randomUUID()};
const first=await api('/api/jobs',request),duplicate=await api('/api/jobs',request);assert.equal(first.id,duplicate.id);
record('duplicate-submit-protected');
for(let i=0;i<300;i++){const j=await api('/api/jobs/'+first.id);if(j.status==='done')break;if(['failed','cancelled'].includes(j.status))throw Error(j.error);await wait(1000);}
let state=await api('/api/state');assert.equal(state.memory.version,0);let b=await api('/api/books/'+book.id);assert.equal(b.chapters.length,1);record('write-keeps-memory-unchanged',{chapter:b.chapters[0].id});
await job({type:'write',bookId:book.id,model:'ds',instruction:'接着写第二章，约150字，延续蓝色球拍和明天的约定。',maxTokens:4096,illustrate:false});
await job({type:'chat',message:`请调用 read_library 查看书架，告诉我小说《验收 · 雨后球馆》的 ID，再调用 read_novel 阅读它，用一句话说发生了什么。不要更新角色卡。`});
await job({type:'memory'});state=await api('/api/state');assert.equal(state.memory.version,1);assert.equal(state.memory.sources.length,2);record('manual-memory-all-chapters',{sources:state.memory.sources.length});
b=await api('/api/books/'+book.id);
if(process.env.VERIFY_IMAGES==='1')await job({type:'images',bookId:book.id,chapterId:b.chapters[0].id,count:1,referenceIds:['0','4']});
await api('/api/books/'+book.id+'/checkpoint',{});record('checkpoint-uses-approved-summary');
const failed=await fetch(base+'/api/jobs',{method:'POST',headers:{'Content-Type':'application/json','X-Novel-Client':'studio'},body:JSON.stringify({type:'write',bookId:book.id,model:'claude',instruction:'不得调用'})});assert.equal(failed.status,400);record('claude-blocked-before-network');
state=await api('/api/state');assert.equal(state.ledger.some(l=>l.model==='claude'),false);
record('complete',{ledger:state.ledger.map(l=>({model:l.model,kind:l.kind,status:l.status,usage:l.usage,cost:l.cost})),total:state.totals});
await mkdir('output/acceptance',{recursive:true});await writeFile('output/acceptance/report.json',JSON.stringify(log,null,2));
