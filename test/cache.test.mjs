import test from 'node:test';
import assert from 'node:assert/strict';
import {createReplay,buildTurn,writerBody,estimateCost} from '../src/requests.mjs';
import {NEXT_OPTIONS_INSTRUCTION} from '../public/chapter-options.js';
const book={id:'book',epoch:'epoch',title:'测试',premise:'背景',style:'自然'};
const memory={version:0,cards:[{name:'丫丫',traits:'谨慎'}],summaries:[{bookId:'other',summary:'OTHER_PRIVATE_FACT'}]};
test('Claude → DS → Claude keeps every original message and signed thinking block intact',()=>{
  let replay=createReplay(book,memory,'claude'),chapters=[];
  for(let n=1;n<=3;n++){
    const turn=buildTurn(replay,book,chapters,memory,`第${n}章`);
    const assistant={role:'assistant',content:[{type:'thinking',thinking:`private-${n}`,signature:`signed-${n}`},{type:'text',text:`小说${n}`} ]};
    chapters.push({id:`c${n}`,number:n,text:`小说${n}`,title:`章节${n}`});
    replay={...replay,messages:[...turn.messages,assistant],seen:chapters.map(c=>c.id)};
  }
  const before=JSON.stringify(replay.messages),system=replay.system;
  chapters.push({id:'c4',number:4,text:'DS生成第四章',title:'第四章'});
  const turn=buildTurn(replay,book,chapters,{...memory,version:1},'接着写第五章');
  const body=writerBody(replay,turn);
  assert.equal(body.model,'anthropic/claude-opus-5.5');
  assert.equal(JSON.stringify(body.messages.slice(0,-1)),before);
  assert.equal(body.system[0].text,system+'\n\n'+NEXT_OPTIONS_INSTRUCTION);assert.equal(replay.system,system);
  assert.ok(body.messages.at(-1).content[0].text.includes('DS生成第四章'));
  assert.ok(body.messages.at(-1).content[0].text.includes('设定补丁'));
  assert.deepEqual(body.provider,{only:['google-vertex/global'],allow_fallbacks:false});
  assert.deepEqual(body.cache_control,{type:'ephemeral',ttl:'1h'});
  assert.deepEqual(body.output_config,{effort:'low'});
  assert.equal(body.session_id,writerBody(replay,buildTurn(replay,book,chapters,memory,'另一请求')).session_id);
  assert.ok(!JSON.stringify(body).includes('OTHER_PRIVATE_FACT'));
  const ds=createReplay(book,memory,'ds');const dsBody=writerBody(ds,buildTurn(ds,book,chapters,memory,'继续'));
  assert.ok(!JSON.stringify(dsBody).includes('private-'));
  assert.equal(dsBody.reasoning_effort,'max');
});
test('checkpoint replaces earlier text with manually generated book summary',()=>{
  const b={...book,epoch:'new',contextStartChapterIds:['old']};
  const m={...memory,summaries:[{bookId:'book',summary:'已确认摘要'}]};
  const replay=createReplay(b,m,'ds');
  const body=writerBody(replay,buildTurn(replay,b,[{id:'old',text:'OLD_BODY'}],m,'续写'));
  assert.ok(JSON.stringify(body).includes('已确认摘要'));assert.ok(!JSON.stringify(body).includes('OLD_BODY'));
});
test('unknown cost is not a zero-dollar charge and cache writes use 1h rate',()=>{
  assert.equal(estimateCost('claude',null).usd,null);
  assert.equal(estimateCost('claude',{input_tokens:100,cache_creation_input_tokens:1000,cache_read_input_tokens:1000,output_tokens:100}).usd,.0106);
  assert.equal(estimateCost('subscription',{input_tokens:5}).basis,'subscription');
});
