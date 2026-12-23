import {NARRATION_RATES} from './narration.js';
export const audioTime = value => {const n = Math.max(0, Math.floor(Number(value) || 0)); return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');};
export class AudioNarrator {
  constructor({api, onChange = () => {}}) {
    this.api = api; this.onChange = onChange; this.state = {supported:true, status:'idle', title:'', chapterId:null, rate:1, voiceId:'', voices:[], time:0, duration:0, url:'', error:''}; this.reading = false;
    this.timer = setTimeout(() => this.poll(), 0);
    document.addEventListener('visibilitychange', () => {
      clearTimeout(this.timer);
      if (!document.hidden) this.poll();
    });
  }
  get snapshot() {return this.state;}
  get chapterId() {return this.state.chapterId;}
  async poll() {
    if (document.hidden) return;
    if (this.reading) {this.again = true; return;}
    clearTimeout(this.timer);
    this.reading = true;
    let retry = false;
    try {this.state = await this.api('/api/narration'); this.onChange();}
    catch {retry = true;}
    finally {
      this.reading = false;
      // Native commands run on the main looper. Recheck after dispatch even if
      // the first snapshot still said idle. Paused playback can resume externally.
      const delay = this.again ? 0 : this.followUp ? 500 : retry ? 5000 : this.state.initializing ? 2000 :
        ['idle','done','error'].includes(this.state.status) ? 0 : 1000;
      if (!document.hidden && (this.again || delay)) this.timer = setTimeout(() => this.poll(), delay);
      this.again = this.followUp = false;
    }
  }
  async command(action, data = {}) {try {await this.api('/api/narration', {action, ...data}); this.followUp = true; await this.poll();} catch (e) {this.state.error = e.message; this.state.status = 'error'; this.onChange();}}
  start(chapter) {return this.command('start', chapter);}
  toggle() {return this.command('toggle');}
  stop() {return this.command('stop');}
  setOptions(options) {return this.command('options', options);}
  seek(time) {return this.command('seek', {time});}
  capture() {}
  syncChapter() {}
}
export function audioPlayer() {return `<div class="narration-heading"><div><span class="narration-eyebrow">本机中文朗读 · 锁屏可听</span><strong data-narration-title></strong></div><button class="small subtle" data-action="narration-stop">✕</button></div><div class="narration-controls"><button class="primary" data-action="narration-toggle">播放</button><label>语速<select id="narration-rate">${NARRATION_RATES.map(rate => `<option value="${rate}">${rate}×</option>`).join('')}</select></label><label class="narration-voice">声音<select id="narration-voice"><option value="">本机中文声音</option></select></label></div><div class="narration-progress"><input type="range" id="narration-seek" min="0" max="1" step="1"><span data-narration-progress>0:00 / 0:00</span></div><div class="narration-status-row"><span role="status" data-narration-status></span><a data-narration-download hidden></a></div><p class="narration-error" role="alert" hidden></p><p class="narration-note">使用系统离线中文声音；语音保存在本机，播放无需电脑</p>`;}
