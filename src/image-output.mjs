import {referenceExtension} from './characters.mjs';

export const IMAGE_RETRIES=3;
export const MAX_IMAGE_RESPONSE=80*1024*1024;
export class ImageResponseError extends Error {}

export function parseImageResponse(body,{status,contentType,requestId}={}){
  const mime=contentType?.split(';')[0]?.trim().toLowerCase();
  const metadata=[`HTTP ${status}`,/^[\w.+-]+\/[\w.+-]+$/.test(mime)?mime:'类型未知',`${body.length} 字节`];
  if(/^[\w-]{6,128}$/.test(requestId||''))metadata.push(`请求 ID ${requestId}`);
  const detail=`（${metadata.join(' · ')}）`;
  const text=body.toString('utf8').replace(/^\uFEFF/,'').trim();
  if(!text)throw new ImageResponseError('订阅生图接口返回空响应'+detail);
  if(text.startsWith('<'))throw Error('订阅生图接口返回网页'+detail);
  if(text.startsWith('{')){
    try{return JSON.parse(text);}catch{throw new ImageResponseError('订阅生图接口响应不是有效的 JSON'+detail);}
  }
  if(mime==='text/event-stream'||/^(?:data:|event:|:)/.test(text)){
    for(const block of text.split(/(?:\r?\n){2}/)){
      const data=block.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
      if(!data||data==='[DONE]')continue;
      let event;
      try{event=JSON.parse(data);}catch{throw new ImageResponseError('订阅生图返回了无效的流式事件'+detail);}
      if(event?.type==='error'||event?.error)return {error:event.error||{code:event.code||'stream_error'}};
      if(event?.type==='image_generation.completed'||event?.type==='image_edit.completed'){
        return {data:[{b64_json:event.b64_json}],usage:event.usage,size:event.size,quality:event.quality};
      }
    }
    throw new ImageResponseError('订阅生图流已结束，未收到最终图片'+detail);
  }
  throw new ImageResponseError('订阅生图接口返回无法识别的响应'+detail);
}

export function retryableImage(error){
  const message=String(error.message||'');
  if(/moderation_blocked|safety_violations|rejected by the safety system|内容审核/i.test(message))return false;
  const status=Number(message.match(/\bHTTP (\d{3})\b/)?.[1]);
  return error instanceof ImageResponseError||[408,425,429].includes(status)||status>=500&&status<=599||
    /fetch failed|timed out|timeout|network|socket|terminated/i.test(message);
}

export function decodeImageResult(result){
  if(result?.error)throw Error('订阅生图返回错误：'+JSON.stringify(result.error).slice(0,600));
  const encoded=result?.data?.[0]?.b64_json;
  if(typeof encoded!=='string'||!encoded||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)||encoded.length%4===1)throw new ImageResponseError('订阅生图未返回有效的图片数据');
  const bytes=Buffer.from(encoded,'base64');
  let ext;
  try{ext=referenceExtension(bytes);}catch{throw new ImageResponseError('订阅生图返回了无法识别的图片格式');}
  const complete=ext==='png'?bytes.length>=45&&bytes.toString('ascii',bytes.length-8,bytes.length-4)==='IEND':ext==='jpg'?bytes.at(-2)===255&&bytes.at(-1)===217:bytes.readUInt32LE(4)+8===bytes.length;
  if(!complete)throw new ImageResponseError('订阅生图返回的图片不完整');
  return {bytes,ext};
}
