import test from 'node:test';
import assert from 'node:assert/strict';
import {AudioNarrator,audioTime} from '../public/audio-narrator.js';
const url='/audio/'+'a'.repeat(64)+'.wav';
const catalog={voices:[{id:'cn',name:'中文',lang:'zh-CN'}],defaultVoice:'cn'};
const ready={id:'a'.repeat(64),status:'ready',url,duration:100,cached:true};
const chapter={chapterId:'c1',title:'第一章'};
function setup(api=async path=>path==='/api/narration'?catalog:ready){
  const values=new Map(),handlers={},timers=new Map();let sequence=0;
  const audio={currentTime:0,duration:100,paused:true,ended:false,plays:0,loads:0,events:{},setAttribute(){},removeAttribute(name){delete this[name];},load(){this.loads++;},pause(){this.paused=true;this.events.pause?.();},async play(){this.plays++;if(this.failure)throw this.failure;this.paused=false;this.events.playing?.();},addEventListener(name,fn){this.events[name]=fn;},removeEventListener(name){delete this.events[name];}};
  const mediaSession={metadata:null,setActionHandler:(name,fn)=>{handlers[name]=fn;},setPositionState(position){this.position=position;}};
  const storage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  const calls=[];const options={audio,storage,mediaSession,Metadata:class {constructor(value){Object.assign(this,value);}},api:async(path,body)=>{calls.push({path,body});return body?ready:api(path);},setTimer:fn=>{timers.set(++sequence,fn);return sequence;},clearTimer:id=>timers.delete(id)};
  const narrator=new AudioNarrator(options);return {n:narrator,audio,mediaSession,handlers,timers,values,calls,options};
}
test('one real audio source plays the chapter, with media-session controls, instant speed changes and time seeking',async()=>{
  const {n,audio,mediaSession,handlers,calls}=setup();await n.start(chapter);assert.equal(n.status,'playing');assert.equal(audio.src,url);assert.equal(audio.plays,1);assert.equal(mediaSession.metadata.title,chapter.title);
  const count=calls.length;n.setOptions({rate:1.5});assert.equal(audio.playbackRate,1.5);assert.equal(calls.length,count);assert.equal(audio.plays,1);
  audio.currentTime=40;audio.events.timeupdate();handlers.pause();assert.equal(n.status,'paused');await handlers.play();assert.equal(n.status,'playing');
  handlers.seekforward({seekOffset:15});assert.equal(audio.currentTime,55);handlers.seekbackward({});assert.equal(audio.currentTime,40);handlers.seekto({seekTime:70});assert.equal(audio.currentTime,70);
  assert.equal(mediaSession.position.position,70);assert.equal(mediaSession.position.playbackRate,1.5);assert.equal(audioTime(3670),'61:10');
  const remaining=calls.length;n.syncChapter(chapter.chapterId);assert.equal(calls.length,remaining);assert.equal(n.status,'playing');
  n.syncChapter('c2');assert.equal(n.status,'idle');assert.equal(audio.src,undefined);assert.equal(handlers.play,null);n.dispose();
});

test('autoplay blocking leaves prepared audio playable on a user click; media errors retry at the saved position',async()=>{
  const {n,audio}=setup();audio.failure=Object.assign(Error('gesture needed'),{name:'NotAllowedError'});await n.start(chapter);
  assert.equal(n.status,'ready');assert.match(n.error,/点“播放”/);audio.failure=null;await n.play();assert.equal(n.status,'playing');
  audio.currentTime=25;audio.events.error();assert.equal(n.status,'error');assert.equal(n.time,25);await n.play();audio.currentTime=0;audio.events.loadedmetadata();assert.equal(audio.currentTime,25);assert.equal(n.status,'playing');n.dispose();
});

test('stopping during generation ignores old responses; preparation failures expose retry without duplicate playback',async()=>{
  let resolve;const pending=new Promise(r=>{resolve=r;});const {n,audio,options}=setup(()=>pending);
  const first=n.start(chapter);n.stop();resolve(catalog);await first;assert.equal(n.status,'idle');assert.equal(audio.plays,0);
  let attempts=0;n.api=async(path,body)=>{if(!body)return catalog;if(attempts++===0)throw Error('connection unavailable');return ready;};
  await n.start(chapter);assert.equal(n.status,'error');assert.match(n.error,/connection/);await n.play();assert.equal(n.status,'playing');assert.equal(attempts,2);assert.equal(audio.plays,1);n.dispose();
});

test('preparation polls only until ready; waiting and ended states keep progress and last listening position',async()=>{
  const {n,audio,timers,options}=setup();let polls=0;
  n.api=async(path,body)=>body?{...ready,status:'generating'}:path==='/api/narration'?catalog:(polls++,ready);
  await n.start(chapter);assert.equal(n.status,'preparing');assert.equal(audio.plays,0);await [...timers.values()][0]();assert.equal(n.status,'playing');assert.equal(polls,1);
  audio.currentTime=32;audio.events.timeupdate();audio.events.waiting();assert.equal(n.status,'buffering');audio.events.playing();assert.equal(n.status,'playing');n.stop();
  const restored=new AudioNarrator(options);await restored.start(chapter);audio.events.loadedmetadata();assert.equal(audio.currentTime,32);
  audio.currentTime=100;audio.ended=true;audio.events.ended();assert.equal(restored.status,'done');await restored.play();assert.equal(audio.currentTime,0);restored.dispose();
});
