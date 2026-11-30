import path from 'node:path';
import {existsSync,statSync} from 'node:fs';
import {readFile,rm} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {config,ROOT,DATA} from './config.mjs';

export const LOCAL_CHECKPOINTS=Object.freeze([1200,1600].map(steps=>Object.freeze({
  id:String(steps),label:`丫丫 ${steps}`,filename:`ponyRealism_v22_yaya_${steps}_w1.safetensors`,trainingSteps:steps,bakedLoraStrength:1,
})));
export const LOCAL_DEFAULTS={
  prompt:'photo, adult woman, head and shoulders portrait, looking at viewer, brown ponytail, white shirt, soft window light',
  negative:'score_6, score_5, score_4, anime, illustration, cartoon, 3d render, blurry, low quality, deformed, watermark, text, logo',
  trigger:'丫丫',qualityTags:true,width:1024,height:1024,steps:25,cfg:5,seed:'',sampler:'euler-a',offload:'model',
};
const resolutions=[[1024,1024],[832,1216],[768,1344],[1216,832],[1344,768]];
const samplers=[{id:'euler-a',label:'Euler a · 默认'},{id:'euler',label:'Euler'},{id:'dpmpp-2m-karras',label:'DPM++ 2M Karras'}];
const offloads=[{id:'model',label:'标准省显存 · 默认'},{id:'sequential',label:'更省显存 · 较慢'}];
const triggers=['丫丫','魏雅欣','Yaya','Wei Yaxin',''];
export function localImageCatalog(root=config.localImageDir){
  const checkpoints=LOCAL_CHECKPOINTS.map(c=>({...c,available:statSync(path.join(root,'models','merged',c.filename),{throwIfNoEntry:false})?.isFile()||false}));
  const ready=checkpoints.every(c=>c.available)&&['.venv-infer/Scripts/python.exe','models/sdxl_config/model_index.json'].every(f=>existsSync(path.join(root,f)));
  return {ready,model:'Pony Realism v2.2 · 丫丫 1200 / 1600',checkpoints,resolutions,samplers,offloads,triggers,defaults:{...LOCAL_DEFAULTS}};
}
function number(value,min,max,label,integer=false){
  if(!['number','string'].includes(typeof value)||String(value).trim()===''||!Number.isFinite(Number(value))||Number(value)<min||Number(value)>max||(integer&&!Number.isInteger(Number(value))))throw Error(`${label}需在 ${min}–${max} 之间${integer?'，且为整数':''}`);
  return Number(value);
}
export function normalizeLocalImage(input,catalog=localImageCatalog()){
  if(!catalog.ready)throw Error('本地生图环境未就绪，请检查 1200、1600 两个合并模型与 Python 环境');
  const p={...catalog.defaults,...input};
  if(typeof p.prompt!=='string'||!p.prompt.trim()||p.prompt.length>2000)throw Error('请填写提示词，最多 2000 字符');
  if(typeof p.negative!=='string'||p.negative.length>2000)throw Error('负面提示词最多 2000 字符');
  if(!triggers.includes(p.trigger))throw Error('未知角色触发词');
  if(!samplers.some(s=>s.id===p.sampler)||!offloads.some(s=>s.id===p.offload))throw Error('未知采样器或显存模式');
  const width=number(p.width,768,1344,'宽度',true),height=number(p.height,768,1344,'高度',true);
  if(!resolutions.some(([w,h])=>w===width&&h===height))throw Error('请选择支持的图片尺寸');
  const title=String(p.title||'丫丫 · 本地画作').trim();if(title.length>100)throw Error('画面名称最多 100 字符');
  // Model choice and baked strength are fixed server-side, including for older saved drafts.
  return {title,prompt:p.prompt.trim(),negative:p.negative.trim(),trigger:p.trigger,qualityTags:true,
    width,height,steps:number(p.steps,5,60,'步数',true),cfg:number(p.cfg,1,12,'CFG'),
    seed:p.seed===''||p.seed===null?randomBytes(4).readUInt32LE():number(p.seed,0,4294967295,'种子',true),sampler:p.sampler,offload:p.offload};
}

// JSON on stdin, fixed script, and allowlisted model names: prompt text never becomes shell code.
export async function localImage(input,{checkpoint,signal,onProgress=()=>{},root=config.localImageDir,dataDir=DATA,spawnProcess=spawn}={}){
  const p=normalizeLocalImage(input,localImageCatalog(root));
  const variant=LOCAL_CHECKPOINTS.find(c=>c.id===checkpoint);
  if(!variant)throw Error('未知合并模型');
  signal?.throwIfAborted();
  const filename=randomUUID()+'.png',output=path.join(dataDir,'images',filename),metadataFile=output.replace(/\.png$/,'.json');
  const started=Date.now();
  try{
    await new Promise((resolve,reject)=>{
      const child=spawnProcess(path.join(root,'.venv-infer','Scripts','python.exe'),['-X','utf8','-u',path.join(ROOT,'scripts','generate-local-image.py'),'--model-root',root,'--checkpoint',variant.id,'--output',output,'--parent-pid',String(process.pid)],{
        cwd:ROOT,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',PYTHONDONTWRITEBYTECODE:'1'},
      });
      let buffer='',stderr='',failure='',timedOut=false,settled=false;
      const kill=()=>{if(!child.pid)return;if(process.platform==='win32'){
        // The venv launcher can have a Python child; stop only this process tree.
        const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.on('error',()=>child.kill());
      }else child.kill('SIGKILL');};
      const timeout=setTimeout(()=>{timedOut=true;kill();},15*60*1000);
      const finish=(error)=>{if(settled)return;settled=true;clearTimeout(timeout);signal?.removeEventListener('abort',kill);error?reject(error):resolve();};
      signal?.addEventListener('abort',kill,{once:true});
      child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
      child.stdout.on('data',chunk=>{buffer+=chunk;const lines=buffer.split('\n');buffer=lines.pop().slice(-16000);for(const line of lines){if(!line.startsWith('NOVEL_IMAGE_EVENT '))continue;try{const event=JSON.parse(line.slice(18));if(event.error)failure=event.error;if(event.progress)onProgress(event.progress);}catch{}}});
      child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-6000);});
      child.on('error',error=>finish(Error(`无法启动本地生图：${error.message}`)));
      child.on('close',code=>finish(signal?.aborted?Error('本地生图已停止'):timedOut?Error('本地生图超过 15 分钟，已停止，可减少步数后重试'):code!==0?Error(failure||`本地生图失败（${code}）：${stderr.slice(-1400)}`):null));
      child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(p));
      if(signal?.aborted)kill();
    });
    signal?.throwIfAborted();
    const meta=JSON.parse(await readFile(metadataFile,'utf8'));
    if(!existsSync(output))throw Error('本地模型没有保存图片');
    if(meta.checkpoint?.id!==variant.id||meta.extra_lora_loaded!==false)throw Error('合并模型的输出记录不匹配');
    return {filename,model:'local',actualModel:`Pony Realism v2.2 · ${variant.label}`,checkpoint:{...variant,...meta.checkpoint},extraLoraLoaded:false,parameters:p,prompt:meta.prompt,negative:meta.negative_prompt,
      size:[p.width,p.height],elapsedMs:Date.now()-started,stats:{gpu:meta.gpu,peakAllocatedGiB:meta.peak_allocated_gib,inferenceSeconds:meta.elapsed_seconds}};
  }catch(error){await Promise.all([output,metadataFile,output+'.tmp'].map(f=>rm(f,{force:true}).catch(()=>{})));throw error;}
}
