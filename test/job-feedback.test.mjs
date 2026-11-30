import test from 'node:test';
import assert from 'node:assert/strict';
import {jobMessage,writerFailures,hasWritingDraft,draftButton,imageFailures,imageNoticeKey,createImageNoticeDismissals,retryButton} from '../public/job-feedback.js';

const tos='服务返回 HTTP 403: {"error":{"type":"permission_error","message":"The request is prohibited due to a violation of provider Terms Of Service.","error_type":"permission_denied"}}';
test('interrupted writing exposes a read-only draft without suggesting a billable retry',()=>{
  const job={id:'partial',bookId:'b',type:'write',status:'failed',preview:'保存的半截正文',error:'connection reset'};
  assert.ok(hasWritingDraft(job));assert.match(writerFailures([job]),/阅读中断稿|已收到的正文已保留/);
  assert.match(draftButton(job),/data-action="read-draft"/);assert.doesNotMatch(draftButton(job),/retry|submit/);
  assert.ok(hasWritingDraft({...job,preview:'',partial:'完整保存的中断稿'}));
  for(const status of ['queued','running','done'])assert.equal(hasWritingDraft({...job,status}),false);
  assert.equal(hasWritingDraft({...job,preview:' '}),false);
});
test('writer terms rejection is not misreported as expired image authentication',()=>{
  for(const job of [{type:'write',model:'claude'},{type:'write',params:{model:'claude'}}]){
    const message=jobMessage({...job,error:tos});
    assert.match(message,/OpenRouter/);assert.match(message,/供应商使用条款限制/);assert.match(message,/未返回具体限制原因/);
    assert.doesNotMatch(message,/生图|登录失效|余额不足|账号被封/);
  }
});
test('HTTP errors identify their source and distinguish authentication, access and payment',()=>{
  assert.match(jobMessage({type:'images',error:'HTTP 401'}),/订阅登录/);
  assert.match(jobMessage({type:'write',model:'ds',error:'HTTP 401'}),/DeepSeek.*API 密钥/);
  assert.match(jobMessage({type:'write',model:'cpa',error:'HTTP 403'}),/本机 CPA.*访问权限/);
  assert.doesNotMatch(jobMessage({type:'write',model:'claude',error:'HTTP 403'}),/订阅|身份验证失败/);
  assert.match(jobMessage({type:'write',model:'claude',error:'HTTP 402'}),/余额或额度不足/);
  assert.match(jobMessage({type:'plan',model:'ds',error:'HTTP 503'}),/DeepSeek.*暂时不可用/);
  assert.doesNotMatch(jobMessage({type:'write',model:'claude',error:'moderation_blocked'}),/图片|换.*场景/);
});
test('writer failure remains visible with chapter number and restores input without automatic retry',()=>{
  const old={id:'old',type:'write',bookId:'b',chapterNumber:9,model:'claude',status:'failed',created:'2026-10-24T05:27:00Z',error:tos};
  const recent={...old,id:'latest',created:'2026-10-24T05:28:00Z'};
  const html=writerFailures([old,recent],{bookTitles:{b:'<故事>'}});
  assert.equal((html.match(/role="alert"/g)||[]).length,1);assert.match(html,/第 9 章写作未完成/);
  assert.match(html,/data-action="restore-writing" data-id="latest"/);assert.match(html,/不会自动重新发送/);
  assert.ok(html.includes('&lt;故事&gt;'));assert.doesNotMatch(html,/data-action="retry-images"/);
  assert.equal(writerFailures([recent],{bookId:'another'}),'');
});
test('newer running or successful writer task clears its previous failure notice',()=>{
  const old={id:'old',type:'write',bookId:'b',status:'failed',created:'2026-10-24T05:27:00Z',error:tos};
  for(const status of ['queued','running','done'])assert.equal(writerFailures([old,{...old,id:'new',status,created:'2026-10-24T05:29:00Z'}]),'');
});

test('closing an image notice persists across reload without changing the task or hiding its retry action',()=>{
  const values=new Map(),storage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  const job=Object.freeze({id:'images',type:'images',bookId:'b',chapterId:'c',status:'failed',attemptCount:1,imageCount:1,imageTotal:2,retryable:true,error:'HTTP 503'});
  const notices=createImageNoticeDismissals(storage);assert.match(imageFailures([job]),/关闭配图未完成提醒/);
  notices.dismiss(imageNoticeKey(job));assert.equal(imageFailures([job],{isDismissed:notices.isDismissed}),'');
  const reopened=createImageNoticeDismissals(storage);assert.equal(imageFailures([job],{chapterId:'c',isDismissed:reopened.isDismissed}),'');
  assert.equal(job.status,'failed');assert.equal(job.imageCount,1);assert.match(retryButton(job),/换个场景重试/);
  assert.match(imageFailures([{...job,attemptCount:2}],{isDismissed:reopened.isDismissed}),/章节配图未完成/);
  assert.match(imageFailures([{...job,id:'other-request'}],{isDismissed:reopened.isDismissed}),/章节配图未完成/);
});

test('dismissed newest image notice does not uncover an older failed attempt for that chapter',()=>{
  const notices=createImageNoticeDismissals(),job={id:'latest',type:'images',chapterId:'c',status:'failed'};
  notices.dismiss(imageNoticeKey(job));assert.equal(imageFailures([job,{...job,id:'older'}],{isDismissed:notices.isDismissed}),'');
  assert.ok(notices.isDismissed({...job,attemptCount:1,status:'interrupted'}));
  const unavailable=createImageNoticeDismissals({getItem:()=>'{broken',setItem:()=>{throw Error('Storage unavailable');}});unavailable.dismiss(imageNoticeKey(job));assert.ok(unavailable.isDismissed(job));
  assert.equal(createImageNoticeDismissals({getItem:()=>'{}'}).isDismissed(job),false);
});
