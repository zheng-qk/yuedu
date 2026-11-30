import test from 'node:test';
import assert from 'node:assert/strict';
import {NovelNarrator,narrationText,narrationChunks} from '../public/narration.js';

function harness(){
  const calls=[],timers=new Map(),listeners=new Map(),values=new Map();let serial=0;
  const storage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  const synth={paused:false,voices:[],cancelled:0,getVoices(){return this.voices;},speak(u){calls.push(u);},cancel(){this.cancelled++;},pause(){throw Error('Android native pause must not be used');},resume(){this.paused=false;},addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)};
  class Utterance {constructor(text){this.text=text;}}
  const options={synth,Utterance,storage,setTimer:fn=>{timers.set(++serial,fn);return serial;},clearTimer:id=>timers.delete(id)};
  return {n:new NovelNarrator(options),options,synth,calls,timers,listeners};
}
const chapter={chapterId:'chapter-1',title:'雨后 · 第一章',text:'丫丫推开窗，雨已经停了。邦邦把热茶放在桌边。两人约好午后去散步。'};

test('narration removes Markdown/image markup and bounds long Chinese segments without losing prose or emoji',()=>{
  const source='```markdown\n# 第一章\n**丫丫**说：“雨停了！”\n\n![图片说明不得朗读](https://example.com/image.png)\n---\n> 邦邦端来[热茶](https://example.com)。\n```';
  assert.equal(narrationText(source),'第一章\n丫丫说：“雨停了！”\n\n邦邦端来热茶。');
  const long='甲'.repeat(165)+'，'+('乙'.repeat(12)+'🌙').repeat(14)+'。\n他们一起回家。';
  const chunks=narrationChunks(long);
  assert.ok(chunks.every(x=>Array.from(x).length<=80));
  assert.equal(chunks.join(''),long.replaceAll('\n',''));
  assert.ok(!chunks.some(x=>/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(x)));
  assert.deepEqual(narrationChunks('![配图](image.png)\n---'),[]);
});

test('long chapters stream one short utterance at a time and finish exactly once',()=>{
  const {n,calls,timers}=harness();n.start(chapter);
  assert.equal(calls.length,1);assert.equal(n.status,'starting');assert.equal(calls[0].lang,'zh-CN');
  const expected=narrationChunks(chapter.text);
  for(let i=0;i<expected.length;i++){
    const u=calls[i];assert.equal(u.text,expected[i]);u.onstart();assert.equal(n.status,'playing');u.onend();
    assert.equal(calls.length,Math.min(i+2,expected.length));
  }
  assert.equal(n.status,'done');assert.equal(n.index,expected.length);assert.equal(timers.size,0);
  calls.at(-1).onend();calls.at(-1).onerror({error:'interrupted'});
  assert.equal(n.status,'done');assert.equal(n.index,expected.length);
  n.play();assert.equal(calls.at(-1).text,expected[0]);assert.equal(n.index,0);n.dispose();
});

test('Android-safe pause resumes the current sentence position and ignores callbacks from cancelled speech',()=>{
  const {n,calls}=harness();n.start(chapter);const first=calls[0];first.onstart();first.onboundary({charIndex:6});
  n.pause();assert.equal(n.status,'paused');first.onend();first.onerror({error:'canceled'});
  assert.equal(n.index,0);assert.equal(calls.length,1);
  n.play();const resumed=calls[1];assert.equal(resumed.text,first.text.slice(6));
  resumed.onstart();resumed.onboundary({charIndex:2});n.pause();n.play();
  assert.equal(calls[2].text,first.text.slice(8));
  n.stop();calls[2].onstart();calls[2].onend();assert.equal(n.status,'idle');assert.equal(n.chapterId,null);assert.equal(calls.length,3);
});

test('voices can load asynchronously, settings persist, and changing speed keeps the current position',()=>{
  const {n,options,synth,calls,listeners}=harness();n.start(chapter);calls[0].onstart();calls[0].onboundary({charIndex:3});
  synth.voices=[{voiceURI:'en',name:'English',lang:'en-US'},{voiceURI:'cn',name:'中文',lang:'zh-CN'},{voiceURI:'tw',name:'中文台湾',lang:'zh-TW'}];
  listeners.get('voiceschanged')();assert.equal(calls.length,1);assert.equal(n.snapshot.voices.length,2);
  n.setOptions({rate:1.5,voiceId:'tw'});
  assert.equal(calls[1].rate,1.5);assert.equal(calls[1].voice.voiceURI,'tw');assert.equal(calls[1].text,calls[0].text.slice(3));
  n.pause();n.setOptions({rate:2});assert.equal(calls.length,2);n.dispose();
  const restored=new NovelNarrator(options);assert.equal(restored.rate,2);assert.equal(restored.voiceId,'tw');assert.equal(calls.length,2);restored.dispose();
});

test('interruption, voice errors and silent engines remain recoverable without advancing the chapter',()=>{
  const {n,calls,timers}=harness();n.start(chapter);calls[0].onerror({error:'language-unavailable'});
  assert.equal(n.status,'error');assert.match(n.error,/中文语音/);assert.equal(n.index,0);
  n.play();calls[1].onerror({error:'interrupted'});assert.equal(n.status,'paused');assert.equal(n.index,0);
  n.play();const timeout=[...timers.values()][0];timeout();
  assert.equal(n.status,'error');assert.match(n.error,/没有响应/);assert.equal(timers.size,0);
  n.play();calls.at(-1).onstart();calls.at(-1).onend();assert.equal(n.index,1);n.dispose();
});

test('rerendering the same chapter preserves playback, while navigation stops it without stale speech',()=>{
  const {n,calls}=harness();n.start(chapter);const old=calls[0];n.syncChapter(chapter.chapterId);assert.equal(calls.length,1);
  n.syncChapter('chapter-2');assert.equal(n.status,'idle');old.onend();assert.equal(calls.length,1);
  n.start({...chapter,chapterId:'chapter-2',text:'第二章新正文。'});old.onstart();old.onerror({error:'interrupted'});assert.equal(n.status,'starting');
  n.syncChapter(null);assert.equal(n.status,'idle');assert.equal(n.chapterId,null);
});

test('unsupported browsers and empty bodies fail explicitly before speech',()=>{
  const absent=new NovelNarrator({synth:null,Utterance:null});assert.equal(absent.supported,false);assert.throws(()=>absent.start(chapter),/Chrome/);absent.dispose();
  const {n,calls}=harness();assert.throws(()=>n.start({...chapter,text:''}),/没有可朗读/);assert.equal(calls.length,0);n.dispose();
});
