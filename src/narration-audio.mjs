import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,unlink,stat,open} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {narrationText} from '../public/narration.js';

const worker=fileURLToPath(new URL('../scripts/narrate.ps1',import.meta.url));
const powerShell=path.join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
const validId=id=>/^[a-f0-9]{64}$/.test(id);
function runWorker(args,{signal,timeout=180000}={}){
  return new Promise((resolve,reject)=>execFile(powerShell,['-NoProfile','-NonInteractive','-File',worker,...args],{
    windowsHide:true,encoding:'utf8',timeout,signal,maxBuffer:1024*1024,
    env:{...process.env,PSModulePath:path.join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/Modules')}
  },(error,stdout)=>error?reject(Error(error.killed?'本机语音合成超时，请重试。':'本机中文语音暂时不可用，请检查电脑的语音设置后重试。')):resolve(stdout.replace(/^\uFEFF/,''))));
}
export async function windowsVoices(){const value=JSON.parse(await runWorker(['-Action','voices'],{timeout:15000}));return (Array.isArray(value)?value:[value]).filter(v=>v&&/^zh-/i.test(v.lang));}
export async function windowsSynthesize({text,voice,output,signal}){
  const requestFile=output+'.request.json';
  try{await writeFile(requestFile,JSON.stringify({text,voice,output}));await runWorker(['-Action','synthesize','-RequestFile',requestFile],{signal});}
  finally{await unlink(requestFile).catch(()=>{});}
}
export async function waveInfo(filename){
  const fd=await open(filename,'r');
  try{
    const {size}=await fd.stat(),header=Buffer.alloc(12);await fd.read(header,0,12,0);
    if(size<44||header.toString('ascii',0,4)!=='RIFF'||header.toString('ascii',8,12)!=='WAVE')throw Error('语音文件不完整，请重试。');
    let position=12,byteRate=0,dataBytes=0;
    while(position+8<=size){
      const chunk=Buffer.alloc(8);await fd.read(chunk,0,8,position);const name=chunk.toString('ascii',0,4),length=chunk.readUInt32LE(4);position+=8;
      if(position+length>size)throw Error('语音文件不完整，请重试。');
      if(name==='fmt '&&length>=16){const fmt=Buffer.alloc(16);await fd.read(fmt,0,16,position);if(fmt.readUInt16LE(0)!==1)throw Error('语音格式不可用');byteRate=fmt.readUInt32LE(8);}
      if(name==='data')dataBytes=length;
      position+=length+(length%2);
    }
    if(!byteRate||!dataBytes)throw Error('语音文件为空，请重试。');
    return {bytes:size,duration:dataBytes/byteRate};
  }finally{await fd.close();}
}

export class NarrationAudio {
  constructor({directory,listVoices=windowsVoices,synthesize=windowsSynthesize,maxPending=8}={}){
    this.directory=directory;this.listVoices=listVoices;this.synthesize=synthesize;this.maxPending=maxPending;this.tasks=new Map();this.pending=[];this.active=null;this.closed=false;this.catalogPromise=null;
  }
  async catalog(){
    if(!this.catalogPromise)this.catalogPromise=this.listVoices().then(voices=>{if(!voices.length)throw Error('电脑尚未安装中文语音，请在 Windows 语音设置中添加中文。');return {voices,defaultVoice:voices.find(v=>v.lang==='zh-CN')?.id||voices[0].id};}).catch(error=>{this.catalogPromise=null;throw error;});
    return this.catalogPromise;
  }
  async cached(id){
    try{const result=JSON.parse(await readFile(path.join(this.directory,id+'.json'),'utf8'));const fileStat=await stat(path.join(this.directory,id+'.wav'));if(result.id===id&&result.status==='ready'&&result.bytes===fileStat.size&&result.duration>0)return {...result,cached:true};}catch{}
    return null;
  }
  async prepare(chapter,voiceId=''){
    if(this.closed)throw Error('服务正在重启，请稍后重试。');
    const lines=String(chapter.text||'').split('\n'),body=lines[0].replace(/^#+\s*/,'').trim()===String(chapter.title||'').trim()?lines.slice(1).join('\n'):chapter.text;
    const text=narrationText(body);if(!text)throw Error('本章没有可朗读的正文');if(text.length>200000)throw Error('章节过长，请拆分后朗读。');
    const catalog=await this.catalog(),voice=voiceId||catalog.defaultVoice;if(!catalog.voices.some(v=>v.id===voice))throw Error('所选声音已不可用，请重新选择。');
    const id=createHash('sha256').update(JSON.stringify(['windows-pcm16k-v1',voice,text])).digest('hex');
    const existing=this.tasks.get(id);if(existing&&['queued','generating'].includes(existing.status))return {...existing};
    const cached=await this.cached(id);if(cached)return cached;
    // Another request may have enqueued this key while the cache was being checked.
    const concurrent=this.tasks.get(id);if(concurrent&&(['queued','generating'].includes(concurrent.status)||(concurrent!==existing&&concurrent.status==='ready')))return {...concurrent};
    if(this.pending.length+(this.active?1:0)>=this.maxPending)throw Error('朗读准备任务较多，请稍后重试。');
    const task={id,status:'queued',voice,cached:false,created:new Date().toISOString()};this.tasks.set(id,task);this.pending.push({id,text,voice});this.pump();return {...task};
  }
  async status(id){if(!validId(id))throw Error('朗读任务不存在');const task=this.tasks.get(id);if(task)return {...task};return await this.cached(id)||{id,status:'failed',error:'语音准备已中断，请点击重试。'};}
  async pump(){
    if(this.closed||this.active||!this.pending.length)return;
    const item=this.pending.shift(),task=this.tasks.get(item.id),controller=new AbortController();this.active={...item,controller};task.status='generating';
    const temporary=path.join(this.directory,item.id+'.'+randomUUID()+'.tmp.wav');
    try{
      await mkdir(this.directory,{recursive:true});await this.synthesize({...item,output:temporary,signal:controller.signal});if(this.closed)throw Error('服务已重启');
      const info=await waveInfo(temporary);await rename(temporary,path.join(this.directory,item.id+'.wav'));
      const ready={...task,...info,status:'ready',url:'/audio/'+item.id+'.wav',completed:new Date().toISOString()};
      await writeFile(path.join(this.directory,item.id+'.json'),JSON.stringify(ready));Object.assign(task,ready);
    }catch(error){Object.assign(task,{status:'failed',error:error.code?'音频缓存写入失败，请检查电脑磁盘空间后重试。':error.message||'语音合成失败，请重试。'});}
    finally{await unlink(temporary).catch(()=>{});this.active=null;this.pump();}
  }
  async audioPath(id){if(!validId(id))throw Error('音频不存在');const result=await this.status(id);if(result.status!=='ready')throw Error('音频尚未准备好，请重试。');return path.join(this.directory,id+'.wav');}
  close(){this.closed=true;this.active?.controller.abort();for(const item of this.pending){Object.assign(this.tasks.get(item.id),{status:'failed',error:'服务已重启，请点击重试。'});}this.pending=[];}
}

export function byteRange(value,size){
  if(value===undefined)return null;
  const match=/^bytes=(\d*)-(\d*)$/.exec(value);if(!match||(!match[1]&&!match[2]))return false;
  const from=match[1]?Number(match[1]):Math.max(0,size-Number(match[2])),to=match[1]?(match[2]?Math.min(size-1,Number(match[2])):size-1):size-1;
  if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||from>=size||to<from)return false;
  return {start:from,end:to};
}
export async function serveAudio(req,res,filename,{download=false}={}){
  const {size}=await stat(filename),range=byteRange(req.headers.range,size);
  const headers={'Content-Type':'audio/wav','Accept-Ranges':'bytes','Cache-Control':'private, max-age=86400','Content-Length':String(range?range.end-range.start+1:size)};
  if(download)headers['Content-Disposition']='attachment; filename="novel-chapter.wav"';
  if(range===false){res.writeHead(416,{...headers,'Content-Range':`bytes */${size}`,'Content-Length':'0'});res.end();return;}
  if(range)headers['Content-Range']=`bytes ${range.start}-${range.end}/${size}`;
  res.writeHead(range?206:200,headers);if(req.method==='HEAD'){res.end();return;}
  try{await pipeline(createReadStream(filename,range||{}),res);}catch(error){if(!res.destroyed)throw error;}
}
