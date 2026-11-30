import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,initialize} from '../src/store.mjs';
import {Studio} from '../src/service.mjs';
import {jobLane,queuedJobs,queueView} from '../src/job-queue.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function gate(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
function fixture(t,options={}){
  const store=new Store(':memory:');initialize(store);
  const studio=new Studio(store,{}, {writer:async()=>{throw Error('No live models in queue tests');},...options});
  studio.stopped=true;studio.manager=async()=>{throw Error('No live manager in queue tests');};
  t.after(async()=>{await studio.stop();store.close();});
  return {store,studio};
}
function add(store,id,type,sequence=1){
  const job={id,type,status:'queued',created:'2026-10-24T00:00:00.000Z',queueSequence:sequence,params:{},progress:'等待执行'};
  store.put('job',job);return job;
}
function held(signal,barrier){
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(Error('cancelled'));
    if(signal.aborted)return abort();
    signal.addEventListener('abort',abort,{once:true});
    barrier.promise.then(value=>{signal.removeEventListener('abort',abort);resolve(value);});
  });
}

test('DS translation completes while GPT images, local GPU and a writer are still running',async t=>{
  const calls=[],barriers=[gate(),gate(),gate()];
  const {store,studio}=fixture(t,{writer:async(model)=>{calls.push(model);return {text:'sitting by a window',stop:'stop',usage:{prompt_tokens:50,completion_tokens:5},elapsedMs:1};}});
  for(const [index,type] of ['images','localImage','plan'].entries()){
    studio[type+'Job']=(_j,signal)=>held(signal,barriers[index]);add(store,type,type,index+1);
  }
  const translation=studio.enqueue('translatePrompt',{prompt:'坐在窗边',requestId:'translation-once'});
  studio.stopped=false;const pumping=studio.pump();await tick();
  assert.equal(store.get('job',translation.id).status,'done');assert.deepEqual(calls,['ds']);
  for(const type of ['images','localImage','plan'])assert.equal(store.get('job',type).status,'running');
  assert.equal(studio.running.size,3);
  assert.equal(studio.enqueue('translatePrompt',{requestId:'translation-once'}).id,translation.id);assert.deepEqual(calls,['ds']);
  barriers.forEach(b=>b.resolve());await pumping;
});

test('one slot per lane preserves submission order when timestamps tie and progress changes',async t=>{
  const {store,studio}=fixture(t),calls=[],barriers=[gate(),gate(),gate()];
  for(const [index,id] of ['z-first','a-second','m-third'].entries())add(store,id,'localImage',index+1);
  studio.patchJob('z-first',{progress:'updated last'});
  studio.localImageJob=async(j,signal)=>{calls.push(j.id);await held(signal,barriers[j.queueSequence-1]);};
  studio.stopped=false;const pumping=studio.pump();await studio.pump();
  assert.deepEqual(calls,['z-first']);assert.equal(queueView(store.get('job','m-third'),store.all('job')).queue.ahead,2);
  barriers[0].resolve();await tick();assert.deepEqual(calls,['z-first','a-second']);
  barriers[1].resolve();await tick();assert.deepEqual(calls,['z-first','a-second','m-third']);
  barriers[2].resolve();await pumping;await tick();
  assert.ok(store.all('job').every(j=>j.status==='done'));
});

test('cancelling a job affects only that lane and never executes a cancelled queued job',async t=>{
  const {store,studio}=fixture(t),local=gate(),manager=gate(),calls=[];
  add(store,'local','localImage');add(store,'queued-local','localImage',2);add(store,'manager','images',3);
  studio.localImageJob=(j,signal)=>{calls.push(j.id);return held(signal,local);};
  studio.imagesJob=(j,signal)=>{calls.push(j.id);return held(signal,manager);};
  studio.stopped=false;const pumping=studio.pump();
  studio.cancel('queued-local');studio.cancel('local');await tick();
  assert.equal(store.get('job','local').status,'cancelled');assert.equal(store.get('job','queued-local').status,'cancelled');
  assert.equal(store.get('job','manager').status,'running');assert.equal(studio.running.get('manager').controller.signal.aborted,false);
  assert.deepEqual(calls,['local','manager']);manager.resolve();await pumping;
});

test('a failed task releases its slot without stopping or duplicating other tasks',async t=>{
  const {store,studio}=fixture(t),other=gate(),calls=[];
  add(store,'bad','chat');add(store,'next','chat',2);add(store,'local','localImage',3);
  studio.chatJob=async j=>{calls.push(j.id);if(j.id==='bad')throw Error('fixture failure');return 'ok';};
  studio.localImageJob=(_j,signal)=>held(signal,other);
  studio.stopped=false;const pumping=studio.pump();await tick();
  assert.equal(store.get('job','bad').status,'failed');assert.equal(store.get('job','next').status,'done');
  assert.deepEqual(calls,['bad','next']);assert.equal(store.get('job','local').status,'running');
  other.resolve();await pumping;
});

test('same-book authoring remains locked and automatic images are enqueued exactly once',async t=>{
  const writing=gate(),images=gate(),calls=[];
  const {store,studio}=fixture(t,{writer:async(model)=>{
    assert.equal(model,'ds');await writing.promise;
    return {text:'第一章\n清晨的窗边。',assistant:{role:'assistant',content:'第一章\n清晨的窗边。'},usage:{prompt_tokens:5,completion_tokens:5},elapsedMs:1};
  }});
  const book=studio.createBook({title:'队列测试'});studio.setStage(book.id,'writing');
  studio.imagesJob=async(j,signal)=>{calls.push(j.id);return held(signal,images);};
  const job=studio.enqueue('write',{bookId:book.id,model:'ds',instruction:'写第一章',illustrate:true,referenceIds:[]});
  studio.stopped=false;const pumping=studio.pump();
  assert.throws(()=>studio.enqueue('write',{bookId:book.id,model:'ds',instruction:'不能重入'}),/已有写作任务/);
  await Promise.all([studio.pump(),studio.pump()]);writing.resolve();await pumping;await tick();
  assert.equal(store.get('job',job.id).status,'done');assert.equal(studio.chapters(book.id).length,1);
  assert.equal(calls.length,1);assert.equal(store.all('job').filter(j=>j.type==='images').length,1);
  await studio.pump();assert.equal(calls.length,1);images.resolve();await tick();
});

test('shutdown aborts all active lanes, awaits cleanup and leaves queued jobs for restart',async t=>{
  const {store,studio}=fixture(t),cleaned=[];
  for(const [index,type] of ['plan','chat','localImage','translatePrompt'].entries()){
    add(store,type,type,index+1);add(store,type+'-waiting',type,index+10);
    studio[type+'Job']=async(j,signal)=>{try{await held(signal,gate());}finally{cleaned.push(j.id);}};
  }
  studio.stopped=false;const pumping=studio.pump();assert.equal(studio.running.size,4);
  await studio.stop();await pumping;assert.equal(cleaned.length,4);assert.equal(studio.running.size,0);
  assert.equal(store.all('job').filter(j=>j.status==='cancelled').length,4);assert.equal(store.all('job').filter(j=>j.status==='queued').length,4);
});

test('restart only resumes queued work and marks previously running tasks interrupted',async t=>{
  const {store,studio}=fixture(t),calls=[];
  store.put('job',{...add(store,'old-running','chat'),status:'running'});
  store.put('job',{...add(store,'old-cancelling','localImage'),status:'cancelling'});
  add(store,'waiting','translatePrompt',2);
  studio.translatePromptJob=async j=>{calls.push(j.id);return 'ok';};
  studio.start();await tick();
  for(const id of ['old-running','old-cancelling'])assert.equal(store.get('job',id).status,'interrupted');
  assert.deepEqual(calls,['waiting']);assert.equal(store.get('job','waiting').status,'done');
});

test('queue positions count only tasks sharing the resource and support old jobs',()=>{
  const jobs=[
    {id:'gpu',type:'localImage',status:'running'},
    {id:'images',type:'images',status:'cancelling'},
    {id:'translate',type:'translatePrompt',status:'queued',created:'2026-10-24T00:00:01Z'},
    {id:'memory',type:'memory',status:'queued',created:'2026-10-24T00:00:02Z'},
    {id:'old-chat',type:'chat',status:'queued',created:'2026-10-24T00:00:00Z'},
  ];
  assert.equal(jobLane('write'),jobLane('plan'));assert.equal(jobLane('memory'),jobLane('images'));
  assert.deepEqual(queuedJobs(jobs).map(j=>j.id),['old-chat','translate','memory']);
  assert.equal(queueView(jobs[2],jobs).queue.ahead,0);assert.match(queueView(jobs[2],jobs).progress,/即将开始/);
  assert.equal(queueView(jobs[3],jobs).queue.ahead,2);assert.match(queueView(jobs[3],jobs).progress,/前面 2 个任务/);
  assert.equal(queueView(jobs[4],jobs).queue.ahead,1);assert.equal(queueView({...jobs[2],status:'done'},jobs).queue,undefined);
});
