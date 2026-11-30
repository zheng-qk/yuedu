export const NARRATION_RATES=[0.75,1,1.25,1.5,2];
const SETTINGS_KEY='novel-narration-settings';

export function narrationText(markdown){
  return String(markdown||'').replace(/\r\n?/g,'\n')
    .replace(/!\[[^\]]*\]\((?:[^()\n]|\([^()]*\))*\)/g,'')
    .replace(/!\[[^\]]*\]\[[^\]]*\]/g,'')
    .replace(/^[ \t]*\[[^\]]+\]:[ \t]*\S+.*$/gm,'')
    .replace(/\[([^\]]+)\]\((?:[^()\n]|\([^()]*\))*\)/g,'$1')
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g,'$1')
    .replace(/^ {0,3}(?:```|~~~).*$/gm,'')
    .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm,'')
    .replace(/^\s{0,3}#{1,6}\s+/gm,'')
    .replace(/^[ \t]*>[ \t]?/gm,'')
    .replace(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+/gm,'')
    .replace(/<[^>\n]+>/g,'').replace(/https?:\/\/[^\s<>]+/g,'')
    .replace(/[*_`~]/g,'').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&')
    .replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/&quot;/gi,'"')
    .replace(/[\t ]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();
}

export function narrationChunks(markdown,maxLength=80){
  const limit=Math.max(20,Math.floor(maxLength)||80),chunks=[];
  for(const paragraph of narrationText(markdown).split(/\n+/)){
    for(const sentence of paragraph.match(/[^。！？!?；;]+[。！？!?；;]*[”’」』"']*/gu)||[]){
      let rest=Array.from(sentence.trim());
      while(rest.length>limit){
        let cut=limit;
        for(let i=limit-1;i>=Math.floor(limit/2);i--)if(/[，、,：:\s]/u.test(rest[i])){cut=i+1;break;}
        const chunk=rest.splice(0,cut).join('').trim();if(chunk)chunks.push(chunk);
      }
      const tail=rest.join('').trim();if(tail)chunks.push(tail);
    }
  }
  return chunks;
}

function speechError(code){
  if(code==='not-allowed')return '浏览器未允许播放，请点“重试朗读”。Android 建议使用 Chrome 打开。';
  if(['voice-unavailable','language-unavailable','synthesis-unavailable'].includes(code))return '设备没有可用的中文语音。请在系统“文字转语音”设置中安装或启用中文，再重试。';
  if(code==='network')return '系统语音连接失败，请换一个声音或恢复网络后重试。';
  if(code==='audio-busy')return '声音被其他应用占用，请稍后重试。';
  if(code==='audio-hardware')return '无法播放声音，请检查音量和音频输出设备。';
  if(code==='timeout')return '系统语音没有响应。请换一个声音，或在 Chrome / Edge 中重新打开后重试。';
  return '朗读未完成，请检查设备的中文语音设置后重试。';
}

export class NovelNarrator {
  constructor({synth=globalThis.speechSynthesis,Utterance=globalThis.SpeechSynthesisUtterance,storage=null,onChange=()=>{},setTimer=(fn,ms)=>globalThis.setTimeout(fn,ms),clearTimer=id=>globalThis.clearTimeout(id)}={}){
    this.synth=synth;this.Utterance=Utterance;this.storage=storage;this.onChange=onChange;this.setTimer=setTimer;this.clearTimer=clearTimer;
    this.supported=!!(synth?.speak&&synth?.cancel&&Utterance);this.status='idle';this.chapterId=null;this.title='';this.chunks=[];this.index=0;this.offset=0;this.ticket=0;this.timer=null;this.utterance=null;this.error='';this.voices=[];
    let saved={};try{saved=JSON.parse(storage?.getItem(SETTINGS_KEY)||'{}')||{};}catch{}
    this.rate=NARRATION_RATES.includes(saved.rate)?saved.rate:1;this.voiceId=typeof saved.voiceId==='string'?saved.voiceId:'';
    this.voiceListener=()=>{this.refreshVoices();this.emit();};this.refreshVoices();synth?.addEventListener?.('voiceschanged',this.voiceListener);
  }
  refreshVoices(){try{this.voices=[...(this.synth?.getVoices?.()||[])];}catch{this.voices=[];}}
  get snapshot(){
    return {supported:this.supported,status:this.status,chapterId:this.chapterId,title:this.title,index:this.index,count:this.chunks.length,rate:this.rate,voiceId:this.voiceId,error:this.error,
      voices:this.voices.filter(v=>/^(zh|cmn|yue)(-|_|$)/i.test(v.lang)).map(v=>({id:v.voiceURI,name:v.name,lang:v.lang}))};
  }
  emit(){this.onChange(this.snapshot);}
  save(){try{this.storage?.setItem(SETTINGS_KEY,JSON.stringify({rate:this.rate,voiceId:this.voiceId}));}catch{}}
  clearWatchdog(){if(this.timer!==null)this.clearTimer(this.timer);this.timer=null;}
  invalidate(){
    this.ticket++;this.clearWatchdog();this.utterance=null;
    // Android pause() cancels speech. Keep our own position and ignore late callbacks.
    try{this.synth?.cancel();}catch{}
  }
  watch(ticket,delay){this.clearWatchdog();this.timer=this.setTimer(()=>{if(ticket!==this.ticket)return;this.invalidate();this.status='error';this.error=speechError('timeout');this.emit();},delay);}
  start({chapterId,title,text}){
    if(!this.supported)throw Error('当前浏览器不支持朗读。Android 请用 Chrome 打开小说页面。');
    const chunks=narrationChunks(text);if(!chunks.length)throw Error('本章没有可朗读的正文');
    this.invalidate();this.chapterId=chapterId;this.title=title;this.chunks=chunks;this.index=0;this.offset=0;this.error='';this.speak();
  }
  speak(){
    if(this.index>=this.chunks.length){this.ticket++;this.status='done';this.error='';this.clearWatchdog();this.utterance=null;this.emit();return;}
    this.refreshVoices();const ticket=++this.ticket,base=this.offset;
    const utterance=new this.Utterance(this.chunks[this.index].slice(base));this.utterance=utterance;
    const chinese=this.voices.filter(v=>/^(zh|cmn|yue)(-|_|$)/i.test(v.lang));
    const voice=chinese.find(v=>v.voiceURI===this.voiceId)||chinese.find(v=>/^zh[-_]CN$/i.test(v.lang))||chinese[0];
    if(voice)utterance.voice=voice;utterance.lang=voice?.lang||'zh-CN';utterance.rate=this.rate;
    this.status='starting';this.error='';this.watch(ticket,15000);this.emit();
    utterance.onstart=()=>{if(ticket!==this.ticket)return;this.status='playing';this.watch(ticket,Math.max(30000,utterance.text.length*800/this.rate+10000));this.emit();};
    utterance.onboundary=e=>{if(ticket===this.ticket&&Number.isInteger(e.charIndex)&&e.charIndex>=0&&e.charIndex<utterance.text.length)this.offset=base+e.charIndex;};
    utterance.onend=()=>{if(ticket!==this.ticket)return;this.clearWatchdog();this.index++;this.offset=0;this.speak();};
    utterance.onerror=e=>{
      if(ticket!==this.ticket)return;this.invalidate();
      this.status=['interrupted','canceled'].includes(e.error)?'paused':'error';
      this.error=this.status==='paused'?'朗读被系统中断，点“继续朗读”即可接着听。':speechError(e.error);this.emit();
    };
    try{if(this.synth.paused)this.synth.resume();this.synth.speak(utterance);}catch{utterance.onerror({error:'synthesis-failed'});}
  }
  pause(){if(!['starting','playing'].includes(this.status))return;this.invalidate();this.status='paused';this.error='';this.emit();}
  play(){if(!this.chapterId||['starting','playing'].includes(this.status))return;if(this.status==='done'){this.index=0;this.offset=0;}this.invalidate();this.speak();}
  toggle(){if(['starting','playing'].includes(this.status))this.pause();else this.play();}
  stop(){this.invalidate();this.status='idle';this.chapterId=null;this.title='';this.chunks=[];this.index=0;this.offset=0;this.error='';this.emit();}
  syncChapter(chapterId){if(this.chapterId&&chapterId!==this.chapterId)this.stop();}
  setOptions({rate=this.rate,voiceId=this.voiceId}){
    if(!NARRATION_RATES.includes(Number(rate)))return;
    this.rate=Number(rate);this.voiceId=String(voiceId||'');this.save();
    if(['starting','playing'].includes(this.status)){this.invalidate();this.speak();}else this.emit();
  }
  dispose(){this.stop();this.synth?.removeEventListener?.('voiceschanged',this.voiceListener);}
}

export function narrationPlayer(){
  return `<div class="narration-heading"><div><span class="narration-eyebrow">正文朗读</span><strong data-narration-title></strong></div><button class="small subtle" type="button" data-action="narration-stop" aria-label="停止朗读">✕</button></div>
    <div class="narration-controls"><button class="primary" type="button" data-action="narration-toggle">暂停</button>
    <label>语速<select id="narration-rate" aria-label="朗读语速">${NARRATION_RATES.map(rate=>`<option value="${rate}">${rate}×</option>`).join('')}</select></label>
    <label class="narration-voice">声音<select id="narration-voice" aria-label="朗读声音"><option value="">系统中文语音</option></select></label></div>
    <div class="narration-progress"><progress value="0" max="1" aria-label="正文朗读进度"></progress><span data-narration-progress></span></div>
    <div class="narration-status" role="status" data-narration-status></div><p class="narration-error" role="alert" hidden></p>
    <p class="narration-note">系统语音 · 暂停后从当前短句继续 · 锁屏或后台可能暂停</p>`;
}
