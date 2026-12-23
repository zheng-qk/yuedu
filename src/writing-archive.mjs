import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {isGemini,isGeminiRecord} from './gemini.mjs';
import {writerBody,fingerprint,buildTurn,createReplay,isWriterRecord} from './requests.mjs';
import {NEXT_OPTIONS_INSTRUCTION,splitChapterOutput} from '../public/chapter-options.js';
import {effectiveChapter,mainlineFingerprint} from './chapter-mainline.mjs';
import {castFingerprint} from './characters.mjs';

export const MAX_REQUEST_BLOB=32*1024*1024;
const MAX_REQUEST_BODY=64*1024*1024;
const PART_SIZE=256*1024;
export const archiveHash=bytes=>createHash('sha256').update(bytes).digest('hex');
export const validArchiveHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const partKey=(hash,index)=>hash+':'+index;

export function hasRequestBlob(store,hash,size){
  return validArchiveHash(hash)&&Number.isSafeInteger(size)&&size>0&&size<=MAX_REQUEST_BLOB
    &&store.get('request-part',partKey(hash,0))?.size===size;
}

export function putRequestBlob(store,hash,bytes){
  if(!bytes.length||bytes.length>MAX_REQUEST_BLOB||!validArchiveHash(hash)||archiveHash(bytes)!==hash)throw Error('续写请求校验失败');
  if(hasRequestBlob(store,hash,bytes.length))return;
  store.tx(()=>{
    for(let offset=0,index=0;offset<bytes.length;offset+=PART_SIZE,index++){
      store.put('request-part',{id:partKey(hash,index),size:bytes.length,data:bytes.subarray(offset,offset+PART_SIZE).toString('base64')});
    }
  });
}

export function readRequestBlob(store,hash,size){
  if(!hasRequestBlob(store,hash,size))throw Error('还没有收到完整续写请求');
  const parts=[];
  for(let offset=0,index=0;offset<size;offset+=PART_SIZE,index++){
    const part=store.get('request-part',partKey(hash,index));
    const data=Buffer.from(part?.data||'','base64');
    if(data.length!==Math.min(PART_SIZE,size-offset))throw Error('续写请求分片不完整');
    parts.push(data);
  }
  const bytes=Buffer.concat(parts,size);
  if(archiveHash(bytes)!==hash)throw Error('续写请求校验失败');
  return bytes;
}

export function captureWritingRequest(store,job,number,body,{input=job.params.instruction||'',recovered=false,mainline='',cast=''}={}){
  const saved=store.get('write-request',job.id);
  if(saved)return saved;
  const record={id:job.id,bookId:job.bookId,number,input,model:job.params.model,created:job.created};
  if(!body)return store.put('write-request',record);
  const json=Buffer.from(JSON.stringify(body));
  if(json.length>MAX_REQUEST_BODY)throw Error('续写请求超过存档上限');
  const bytes=gzipSync(json),sha256=archiveHash(bytes);
  putRequestBlob(store,sha256,bytes);
  return store.put('write-request',{...record,sha256,size:bytes.length,...(recovered?{recovered:true}:{}),...(mainline?{mainline}:{}),...(cast?{cast}:{})});
}

export function readWritingRequest(store,record){
  return JSON.parse(gunzipSync(readRequestBlob(store,record.sha256,record.size),{maxOutputLength:MAX_REQUEST_BODY}).toString('utf8'));
}

function originalBody(job,chapter,replays){
  if(!isGeminiRecord(job.params?.model)||!job.params?.instruction||!chapter?.text)return null;
  const marker='本章要求：'+job.params.instruction+'\n\n'+NEXT_OPTIONS_INSTRUCTION;
  for(const replay of replays){
    if(replay.bookId!==job.bookId||replay.model!==job.params.model)continue;
    const messages=replay.messages||[];
    for(let i=0;i+1<messages.length;i++){
      const user=messages[i],answer=messages[i+1];
      if(user.role!=='user'||answer.role!=='model'||!user.parts?.some(p=>p.text?.includes('请写第 '+chapter.number+' 章')&&p.text.endsWith(marker)))continue;
      const text=answer.parts?.filter(p=>!p.thought).map(p=>p.text||'').join('');
      if(!text||splitChapterOutput(text).text.trim()!==chapter.text.trim())continue;
      const maxTokens=Math.min(65536,Math.max(1024,Number(job.params.maxTokens)||32768));
      const body=writerBody(replay,{mode:'write',chapterOptions:true,messages:messages.slice(0,i+1)},maxTokens);
      if(!job.requestFingerprint||fingerprint(body)===job.requestFingerprint)return body;
    }
  }
  return null;
}

export function recoverWritingRequests(store){
  const allChapters=store.all('chapter'),chapters=new Map(allChapters.filter(c=>c.jobId).map(c=>[c.jobId,c]));
  const books=new Set(store.all('book').map(b=>b.id));
  const replays=store.all('replay');
  for(const job of store.all('job')){
    if(job.type!=='write'||!books.has(job.bookId)||!isWriterRecord(job.params?.model)||!job.params?.instruction||!['done','failed','cancelled','interrupted'].includes(job.status)||store.get('write-request',job.id))continue;
    const chapter=chapters.get(job.id);
    const body=originalBody(job,chapter,replays);
    const number=chapter?.number||allChapters.filter(c=>c.bookId===job.bookId&&c.created<=job.created).length+1;
    captureWritingRequest(store,job,number,body,{recovered:true});
  }
}

export function rewriteBody(store,book,chapter,chapters,planning,memory,model){
  const source=chapter.jobId&&store.get('write-request',chapter.jobId);
  const prefix=chapters.filter(c=>c.number<chapter.number),mainline=mainlineFingerprint(prefix);
  if(source?.sha256&&isGeminiRecord(source.model)&&isGemini(model)&&source.number===chapter.number&&(source.mainline||'')===mainline&&(source.cast||'')===castFingerprint(book)){
    return {body:readWritingRequest(store,source),input:source.input,original:true,mainline};
  }
  const oldJob=chapter.jobId&&store.get('job',chapter.jobId);
  const input=source?.input||oldJob?.params?.instruction||'按已确认设定和前文续写这一章。';
  const replay=createReplay({...book,contextStartChapterIds:[]},memory,model);
  const turn=buildTurn(replay,book,prefix.map(effectiveChapter),memory,input,{mode:'write',planning:planning.filter(p=>p.created<=chapter.created)});
  return {body:writerBody(replay,turn,isGemini(model)?32768:16384),input,original:false,mainline};
}

export function isWritingRefusal(text){
  const lead=text.trimStart().slice(0,500);
  return /^(?:[#*\s]*)(?:(?:很?抱歉|对不起)[，,。！!\s]*我?|我)(?:不能|无法)(?:协助|帮你|满足|生成|写作|提供|继续(?:写|生成|创作|这段))/.test(lead)
    ||/^[#*\s]*(?:很?抱歉|对不起)[^\n]{0,160}(?:内容安全|内容政策)/.test(lead);
}
