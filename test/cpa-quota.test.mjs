import test from 'node:test';
import assert from 'node:assert/strict';
import {CpaQuota,claudeQuota,managementBase} from '../src/cpa-quota.mjs';
import {quotaPanel,quotaSummary} from '../public/cpa-quota.js';

const summary=(five=.9635952,weekly=.9817452)=>({groups:[
  {displayName:'Gemini Models',buckets:[{window:'5h',remainingFraction:.5}]},
  {displayName:'Claude and GPT models',buckets:[
    {bucketId:'3p-weekly',window:'weekly',remainingFraction:weekly,resetTime:'2026-10-30T11:56:29Z'},
    {bucketId:'3p-5h',window:'5h',remainingFraction:five,resetTime:'2026-10-23T23:17:07Z'},
  ]},
]});
const account=(id,extra={})=>({auth_index:id,provider:'antigravity',project_id:'private-project',email:'private@example.com',name:'private.json',...extra});
function fixture({accounts=[account('one')]}={}){
  let time=Date.parse('2026-10-23T18:00:00Z');const calls=[];let fail=false,failedAccount=null,gate=null;
  const quota=new CpaQuota({key:'private-key',clock:()=>time,fetcher:async(url,options)=>{
    calls.push({url,options});if(gate)await gate;if(fail)throw Error('never expose private-key or private@example.com');
    assert.equal(options.headers.Authorization,'Bearer private-key');assert.equal(options.redirect,'error');
    if(url.endsWith('/credentials'))return Response.json({files:accounts});
    const body=JSON.parse(options.body);assert.equal(body.method,'POST');assert.equal(body.url,'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary');
    assert.equal(body.header.Authorization,'Bearer $TOKEN$');assert.deepEqual(JSON.parse(body.data),{project:'private-project'});
    return Response.json(body.auth_index===failedAccount?{status_code:401,body:'sensitive upstream failure'}:{status_code:200,body:JSON.stringify(summary())});
  }});
  return {quota,calls,advance:ms=>time+=ms,fail:()=>fail=true,failAccount:id=>failedAccount=id,gate:value=>gate=value};
}

test('Claude quota selects shared third-party pool, distinguishes zero, missing and invalid values',()=>{
  assert.equal(claudeQuota(summary())[0].remaining,.9635952);
  assert.deepEqual(claudeQuota(summary(0,1)).map(w=>w.remaining),[0,1]);
  for(const value of [undefined,null,'0.5',NaN,-.1,1.1])assert.equal(claudeQuota({groups:[{displayName:'Claude',buckets:[{window:'5h',remainingFraction:value}]}]})[0].remaining,null);
  const missing=claudeQuota({groups:[{displayName:'Claude',buckets:[{window:'5h',remainingFraction:.4,resetTime:'not a date'}]}]});
  assert.equal(missing[0].resetAt,null);assert.equal(missing[1].remaining,null);assert.throws(()=>claudeQuota({groups:[{displayName:'Gemini',buckets:[]}]}));
});

test('quota endpoint stays loopback; refresh fetches only enabled Antigravity quota and strips secrets',async()=>{
  for(const base of ['https://example.com/v1','http://127.0.0.1@evil.test/v1','file:///tmp/data','http://127.0.0.1:8317/v1?key=x'])assert.throws(()=>managementBase(base));
  assert.equal(managementBase('http://127.0.0.1:8317/v1'),'http://127.0.0.1:8317/v8/management');
  const f=fixture({accounts:[account('one'),account('off',{disabled:true}),account('codex',{provider:'codex'})]});
  const result=await f.quota.refresh();assert.equal(f.calls.length,2);assert.equal(result.accounts.length,1);assert.equal(result.accounts[0].stale,false);
  for(const privateText of ['private-key','private-project','private@example.com','private.json','auth_index'])assert.ok(!JSON.stringify(result).includes(privateText));
  assert.equal(f.calls.filter(c=>c.url.endsWith('/requests/api-call')).length,1);
  assert.ok(!f.calls.some(c=>c.url.includes('/messages')||c.url.includes('/chat/completions')));
});

test('quota coalesces concurrent refreshes, caches reads and limits manual refresh',async()=>{
  const f=fixture();let release;f.gate(new Promise(resolve=>release=resolve));
  const a=f.quota.refresh(),b=f.quota.refresh(true);assert.equal(f.calls.length,1);release();await Promise.all([a,b]);assert.equal(f.calls.length,2);
  await f.quota.refresh();await f.quota.refresh(true);assert.equal(f.calls.length,2);
  f.advance(5001);await f.quota.refresh(true);assert.equal(f.calls.length,4);
  f.advance(60001);assert.equal(f.quota.peek().accounts[0].stale,true);await f.quota.refresh();assert.equal(f.calls.length,6);
});

test('failed quota refresh retains dated prior values, redacts errors and caches failure',async()=>{
  const f=fixture();const initial=await f.quota.refresh();f.advance(61000);f.fail();const failed=await f.quota.refresh();
  assert.deepEqual(failed.accounts[0].windows,initial.accounts[0].windows);assert.equal(failed.accounts[0].checkedAt,initial.accounts[0].checkedAt);assert.equal(failed.accounts[0].stale,true);
  assert.match(failed.error,/无法读取/);assert.ok(!JSON.stringify(failed).includes('private'));
  const calls=f.calls.length;await f.quota.refresh();assert.equal(f.calls.length,calls);
});

test('multiple accounts remain separate; a failed account cannot masquerade as fresh quota',async()=>{
  const f=fixture({accounts:[account('two'),account('one')]});await f.quota.refresh();f.advance(61000);f.failAccount('two');const result=await f.quota.refresh();
  assert.equal(result.accounts.length,2);assert.equal(result.accounts[0].stale,false);assert.equal(result.accounts[1].stale,true);assert.match(result.accounts[1].error,/401/);
  const html=quotaPanel(result);assert.match(html,/账号 1/);assert.match(html,/账号 2/);assert.match(html,/旧读数/);assert.match(quotaSummary(result),/96.36%/);
  assert.ok(!html.includes('sensitive upstream failure'));assert.ok(!html.includes('196.35'));
});

test('quota UI renders zero, unavailable windows and escaped errors without technical footnotes',async()=>{
  const quota={configured:true,accounts:[{label:'账号 1',windows:claudeQuota(summary(0,null)),checkedAt:'2026-10-23T18:00:00Z',stale:false,error:'<script>secret</script>'}]};
  const html=quotaPanel(quota);assert.match(html,/剩余 0.00%/);assert.match(html,/未返回余额/);assert.match(html,/value="0"/);assert.ok(!html.includes('<script>'));assert.doesNotMatch(html,/quota-note|GPT-OSS 共享/);
  assert.match(quotaSummary(quota),/5 小时 0.00% · 周 未知/);
  const missing=new CpaQuota({fetcher:()=>{throw Error('must not fetch without key');}});assert.equal((await missing.refresh()).configured,false);
});
