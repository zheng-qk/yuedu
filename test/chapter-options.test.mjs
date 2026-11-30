import test from 'node:test';
import assert from 'node:assert/strict';
import {NEXT_OPTIONS_INSTRUCTION,splitChapterOutput,visibleChapterText,nextOptionsPanel,optionText} from '../public/chapter-options.js';
import {createReplay,buildTurn,writerBody} from '../src/requests.mjs';
import {Studio} from '../src/service.mjs';
import {Store,initialize} from '../src/store.mjs';
import {mergeLibrary} from '../src/mobile-merge.mjs';

const options=[{title:'雨后的来信',text:'让一封旧友的来信打破平静。两人边做晚饭边商量回信，从不同意见中了解彼此，最终决定一起赴约。'},{title:'周末的小旅行',text:'从一次临时起意的出门写起。途中因小雨改变行程，两人在陌生街区发现小店，把原先的计划变成自在的一天。'}];
const prose='雨停以后\n\n两人一起收好伞，向家的方向走去。';
const footer='\n\n<next_chapter_options>\n'+JSON.stringify({options})+'\n</next_chapter_options>';

test('separates two plot options from prose without interpreting inline quoted markers',()=>{
  assert.deepEqual(splitChapterOutput(prose+footer),{text:prose,nextOptions:options});
  assert.deepEqual(splitChapterOutput(prose),{text:prose,nextOptions:[]});
  const quoted='他说：“<next_chapter_options> 只是文字。”';assert.equal(splitChapterOutput(quoted).text,quoted);
  for(const tail of ['\n<next_chapter_options>\n{broken','\n<next_chapter_options>\n{"options":[]}\n</next_chapter_options>'])assert.deepEqual(splitChapterOutput(prose+tail),{text:prose,nextOptions:[]});
});
test('streaming hides format markers and candidate plots even when the marker arrives in separate chunks',()=>{
  const open='<next_chapter_options>';for(let n=1;n<=open.length;n++)assert.equal(visibleChapterText(prose+'\n\n'+open.slice(0,n)),prose+'\n\n');
  assert.equal(visibleChapterText(prose+footer),prose+'\n\n');assert.equal(visibleChapterText(prose),prose);
  let shown='';for(let n=1;n<=(prose+footer).length;n++){const next=visibleChapterText((prose+footer).slice(0,n));assert.ok(next.startsWith(shown),'visible stream must only append, including the footer boundary');shown=next;}
});
test('new output contract reaches all writing models and leaves planning and signed history unchanged',()=>{
  const book={id:'b',epoch:'one',title:'书'},memory={version:0,cards:[],summaries:[]};
  for(const model of ['gemini','ds','cpa']){
    const replay=createReplay(book,memory,model),before=structuredClone(replay),turn=buildTurn(replay,book,[],memory,'继续');
    assert.ok(JSON.stringify(writerBody(replay,turn)).includes('<next_chapter_options>'));assert.deepEqual(replay,before);
    const plan=buildTurn(replay,book,[],memory,'聊一下',{mode:'plan'});assert.ok(!JSON.stringify(writerBody(replay,plan)).includes('<next_chapter_options>'));
  }
});
test('one writer request persists prose, suggestions and original signed reply separately',async t=>{
  const store=new Store(':memory:');initialize(store);let calls=0;
  const raw=prose+footer,assistant={role:'model',parts:[{text:raw,thoughtSignature:'unchanged-signature'}]};
  const studio=new Studio(store,{}, {writer:async(_model,body)=>{calls++;assert.ok(body.systemInstruction.parts[0].text.includes(NEXT_OPTIONS_INSTRUCTION));return {text:raw,assistant,stop:'STOP',usage:{prompt_tokens:100,completion_tokens:80}};}});studio.stopped=true;
  t.after(async()=>{await studio.stop();store.close();});const book=studio.createBook({title:'测试'});studio.setStage(book.id,'writing');
  const job=studio.enqueue('write',{bookId:book.id,model:'gemini',instruction:'继续',illustrate:false});studio.stopped=false;await studio.pump();studio.stopped=true;
  assert.equal(store.get('job',job.id).status,'done');assert.equal(calls,1);const chapter=studio.chapters(book.id)[0];
  assert.equal(chapter.text,prose);assert.deepEqual(chapter.nextOptions,options);assert.equal(store.get('job',job.id).partial,raw);
  assert.deepEqual(store.all('replay')[0].messages.at(-1),assistant);assert.equal(store.all('ledger').length,1);
  const rows=[{kind:'book',id:book.id,value:book},{kind:'chapter',id:chapter.id,value:chapter}];
  const merged=mergeLibrary({desktop:rows,phone:[],base:[],deviceId:'test'}).rows.find(r=>r.kind==='chapter').value;
  assert.deepEqual(merged.nextOptions,options);assert.equal(merged.text,prose);
  const other=createReplay(book,store.get('memory','current'),'ds'),turn=buildTurn(other,book,[chapter],store.get('memory','current'),'继续');
  assert.ok(!JSON.stringify(turn.messages).includes(options[0].text));
});
test('suggestions panel exposes two safe copy buttons and preserves the copied full text',()=>{
  assert.equal(nextOptionsPanel({id:'old'}),'');const malicious={title:'<img src=x onerror=alert(1)>',text:'<script>bad</script>\n第二行'};
  const html=nextOptionsPanel({id:'chapter',number:8,nextOptions:[malicious,options[1]]});
  assert.equal((html.match(/data-action="copy-next-option"/g)||[]).length,2);assert.ok(!html.includes('<script>'));assert.ok(html.includes('&lt;script&gt;'));
  assert.equal(optionText(malicious),malicious.title+'\n'+malicious.text);
});
