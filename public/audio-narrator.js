import {NARRATION_RATES} from './narration.js';
const SETTINGS_KEY='novel-audio-settings';
const POSITION_KEY='novel-audio-position';
export const audioTime=value=>{const n=Math.max(0,Math.floor(Number(value)||0));return Math.floor(n/60)+':'+String(n%60).padStart(2,'0');};

// A single media file keeps playing without foreground JS or utterance callbacks.
export class AudioNarrator {
  constructor({audio,api,storage=null,onChange=()=>{},mediaSession=globalThis.navigator?.mediaSession,Metadata=globalThis.MediaMetadata,setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}={}){
    this.audio=audio;this.api=api;this.storage=storage;this.onChange=onChange;this.mediaSession=mediaSession;this.Metadata=Metadata;this.setTimer=setTimer;this.clearTimer=clearTimer;
    this.supported=!!audio?.play;this.status='idle';this.chapterId=null;this.title='';this.error='';this.voices=[];this.time=0;this.duration=0;this.cached=false;this.url='';this.ticket=0;this.timer=null;this.chapter=null;this.savedAt=0;
    let saved={};try{saved=JSON.parse(storage?.getItem(SETTINGS_KEY)||'{}')||{};}catch{}
    this.rate=NARRATION_RATES.includes(saved.rate)?saved.rate:1;this.voiceId=typeof saved.voiceId==='string'?saved.voiceId:'';
    this.listeners={
      loadedmetadata:()=>{if(!this.url)return;this.duration=Number.isFinite(audio.duration)?audio.duration:this.duration;if(this.resumeAt>0&&this.resumeAt<this.duration-2)audio.currentTime=this.resumeAt;this.resumeAt=0;this.emit();},
      playing:()=>{if(!this.url)return;this.status='playing';this.error='';this.emit();},
      pause:()=>{if(!this.url||['idle','done','error','preparing'].includes(this.status))return;this.status=audio.ended?'done':'paused';this.capture(true);this.emit();},
      ended:()=>{if(!this.url)return;this.status='done';this.time=this.duration;this.capture(true);this.emit();},
      timeupdate:()=>{if(!this.url)return;this.capture();this.emit();},
      waiting:()=>{if(this.url&&this.status==='playing'){this.status='buffering';this.emit();}},
      error:()=>{if(!this.url)return;this.status='error';this.error='音频加载失败，请确认电脑服务与 Tailscale 在线，再点击重试。';this.capture(true);this.emit();}
    };
    if(audio){audio.preload='auto';audio.setAttribute('playsinline','');for(const [event,handler] of Object.entries(this.listeners))audio.addEventListener(event,handler);}
  }
  get snapshot(){return {supported:this.supported,status:this.status,chapterId:this.chapterId,title:this.title,rate:this.rate,voiceId:this.voiceId,error:this.error,voices:this.voices,time:this.time,duration:this.duration,url:this.url,cached:this.cached};}
  emit(){this.updateSession();this.onChange(this.snapshot);}
  settings(){try{this.storage?.setItem(SETTINGS_KEY,JSON.stringify({rate:this.rate,voiceId:this.voiceId}));}catch{}}
  capture(force=false){
    if(!this.url)return;this.time=Number(this.audio.currentTime)||0;
    if(force||Date.now()-this.savedAt>3000){this.savedAt=Date.now();try{this.storage?.setItem(POSITION_KEY,JSON.stringify({url:this.url,time:this.status==='done'?0:this.time}));}catch{}}
  }
  clearPoll(){if(this.timer!==null)this.clearTimer(this.timer);this.timer=null;}
  async start(chapter){
    if(!this.supported)throw Error('当前浏览器不支持音频播放，请使用 Edge 或 Chrome。');
    this.stop();this.chapter=chapter;this.chapterId=chapter.chapterId;this.title=chapter.title;this.status='preparing';this.emit();const ticket=++this.ticket;
    try{
      const catalog=await this.api('/api/narration');if(ticket!==this.ticket)return;
      this.voices=catalog.voices;this.voiceId=this.voices.some(v=>v.id===this.voiceId)?this.voiceId:catalog.defaultVoice;this.settings();this.emit();
      const task=await this.api('/api/narration',{chapterId:this.chapterId,voiceId:this.voiceId});if(ticket!==this.ticket)return;
      this.preparingSince=Date.now();await this.acceptTask(task,ticket);
    }catch(error){if(ticket===this.ticket){this.status='error';this.error=error.message;this.emit();}}
  }
  async acceptTask(task,ticket){
    if(ticket!==this.ticket)return;
    if(task.status==='failed')throw Error(task.error||'音频生成失败，请重试。');
    if(task.status==='ready'){
      if(!/^\/audio\/[a-f0-9]{64}\.wav$/.test(task.url))throw Error('音频地址无效，请重试。');
      this.url=task.url;this.duration=task.duration;this.cached=!!task.cached;this.status='ready';this.resumeAt=0;
      try{const saved=JSON.parse(this.storage?.getItem(POSITION_KEY)||'{}');if(saved.url===this.url&&saved.time>0)this.resumeAt=saved.time;}catch{}
      this.audio.src=this.url;this.audio.playbackRate=this.rate;this.audio.load();this.installSession();this.emit();await this.play();return;
    }
    if(!['queued','generating'].includes(task.status))throw Error('语音任务状态异常，请重试。');
    if(Date.now()-this.preparingSince>600000)throw Error('音频准备时间过长，请稍后重试。');
    this.clearPoll();this.timer=this.setTimer(async()=>{
      this.timer=null;if(ticket!==this.ticket)return;
      try{await this.acceptTask(await this.api('/api/narration/'+task.id),ticket);}catch(error){if(ticket===this.ticket){this.status='error';this.error=error.message;this.emit();}}
    },1000);
  }
  async play(){
    if(!this.chapterId)return;
    if(this.status==='preparing')return;
    if(!this.url){await this.start(this.chapter);return;}
    const ticket=this.ticket;
    if(this.status==='done')this.audio.currentTime=0;
    if(this.status==='error'){this.resumeAt=this.time;this.audio.load();}
    this.status='starting';this.error='';this.audio.playbackRate=this.rate;this.emit();
    try{await this.audio.play();}
    catch(error){if(ticket!==this.ticket)return;this.status=error.name==='NotAllowedError'?'ready':'error';this.error=error.name==='NotAllowedError'?'音频已准备好，请点“播放”后再锁屏。':'无法播放音频，请确认电脑服务与 Tailscale 在线后重试。';this.emit();}
  }
  pause(){if(!this.url)return;this.audio.pause();this.status='paused';this.capture(true);this.emit();}
  toggle(){if(['playing','starting','buffering'].includes(this.status))this.pause();else return this.play();}
  seek(time){if(!this.url||!Number.isFinite(this.duration)||this.duration<=0)return;this.audio.currentTime=Math.max(0,Math.min(this.duration,Number(time)||0));this.capture(true);this.emit();}
  stop(){
    this.capture(true);this.ticket++;this.clearPoll();this.url='';this.status='idle';this.chapterId=null;this.chapter=null;this.time=0;this.duration=0;this.error='';this.resumeAt=0;
    if(this.audio){this.audio.pause();this.audio.removeAttribute('src');this.audio.load();}this.clearSession();this.emit();
  }
  syncChapter(chapterId){if(this.chapterId&&chapterId!==this.chapterId)this.stop();}
  setOptions({rate=this.rate,voiceId=this.voiceId}){
    if(!NARRATION_RATES.includes(Number(rate)))return;const voiceChanged=String(voiceId)!==this.voiceId;
    this.rate=Number(rate);this.voiceId=String(voiceId||'');this.settings();if(this.audio)this.audio.playbackRate=this.rate;
    if(voiceChanged&&this.chapter)return this.start(this.chapter);this.emit();
  }
  installSession(){
    if(!this.mediaSession)return;
    try{if(this.Metadata)this.mediaSession.metadata=new this.Metadata({title:this.title,artist:'悦读 · 正文朗读',album:'小说'});}catch{}
    const actions={play:()=>this.play(),pause:()=>this.pause(),stop:()=>this.stop(),seekbackward:details=>this.seek(this.audio.currentTime-(details.seekOffset||15)),seekforward:details=>this.seek(this.audio.currentTime+(details.seekOffset||15)),seekto:details=>this.seek(details.seekTime)};
    for(const [name,handler] of Object.entries(actions))try{this.mediaSession.setActionHandler(name,handler);}catch{}
  }
  updateSession(){
    if(!this.mediaSession)return;
    try{this.mediaSession.playbackState=['playing','buffering','starting'].includes(this.status)?'playing':this.chapterId?'paused':'none';
      if(this.url&&this.duration>0&&Number.isFinite(this.duration))this.mediaSession.setPositionState?.({duration:this.duration,playbackRate:this.rate,position:Math.min(this.time,this.duration)});
    }catch{}
  }
  clearSession(){if(!this.mediaSession)return;try{this.mediaSession.metadata=null;this.mediaSession.setPositionState?.();}catch{}for(const name of ['play','pause','stop','seekbackward','seekforward','seekto'])try{this.mediaSession.setActionHandler(name,null);}catch{}}
  dispose(){this.stop();for(const [event,handler] of Object.entries(this.listeners))this.audio?.removeEventListener(event,handler);}
}

export function audioPlayer(){return `<div class="narration-heading"><div><span class="narration-eyebrow">正文朗读 · 锁屏可听</span><strong data-narration-title></strong></div><button class="small subtle" type="button" data-action="narration-stop" aria-label="停止朗读">✕</button></div>
  <div class="narration-controls"><button class="primary" type="button" data-action="narration-toggle">播放</button><label>语速<select id="narration-rate" aria-label="朗读语速">${NARRATION_RATES.map(rate=>`<option value="${rate}">${rate}×</option>`).join('')}</select></label><label class="narration-voice">声音<select id="narration-voice" aria-label="朗读声音"><option value="">本机中文语音</option></select></label></div>
  <div class="narration-progress"><input type="range" id="narration-seek" aria-label="朗读进度" min="0" max="1" step="1" value="0"><span data-narration-progress>0:00 / 0:00</span></div>
  <div class="narration-status-row"><span class="narration-status" role="status" data-narration-status></span><a class="small-text" data-narration-download hidden download>下载音频 ↗</a></div><p class="narration-error" role="alert" hidden></p>
  <p class="narration-note">整章音频 · 开始播放后可锁屏 · 电脑与 Tailscale 保持在线</p>`;}
