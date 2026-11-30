import {readFile, writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {config,DATA} from './config.mjs';
import {id} from './store.mjs';
import {CPA_MODEL,isClaude,assertWriterModel} from './requests.mjs';
import {MAX_REFERENCES} from './reference-images.mjs';
import {geminiEndpoint,geminiUsage,recordGeminiWeb,isGemini} from './gemini.mjs';
import {decodeImageResult,parseImageResponse,MAX_IMAGE_RESPONSE} from './image-output.mjs';

export function cpaEndpoint(base=config.cpaBaseUrl,resource='messages'){
  const url=new URL(base);
  if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash)throw Error('CPA 地址必须是本机回环地址');
  url.pathname=url.pathname.replace(/\/$/,'')+'/'+resource;return url.href;
}

// Check the configured Opus route through the read-only local model directory.
export function cpaOpusAvailability({key,fetcher=fetch}={}){
  let available=false,expires=0,pending;
  return async()=>{
    if(!key||config.noClaude||config.testMode)return false;
    if(Date.now()<expires)return available;
    pending??=Promise.resolve().then(async()=>{
      const response=await fetcher(cpaEndpoint(config.cpaBaseUrl,'models'),{
        headers:{Authorization:`Bearer ${key}`},signal:AbortSignal.timeout(750),redirect:'error'
      });
      if(!response.ok)return false;
      const {data}=await response.json();
      return Array.isArray(data)&&data.some(model=>model?.id===CPA_MODEL&&model.owned_by==='antigravity');
    }).catch(()=>false).then(result=>{
      available=result;
      expires=Date.now()+(result?30000:5000);
      return result;
    }).finally(()=>{pending=undefined;});
    return pending;
  };
}

export async function* sse(response) {
  if(!response.ok) {
    const body=(await response.text()).slice(0,1600);
    throw Error(`服务返回 HTTP ${response.status}: ${body}`);
  }
  if(!response.body) throw Error('服务未返回响应正文');
  const decoder=new TextDecoder();let buffer='';
  for await(const chunk of response.body) {
    buffer+=decoder.decode(chunk,{stream:true});
    let m;
    while((m=/\r?\n\r?\n/.exec(buffer))) {
      const block=buffer.slice(0,m.index);buffer=buffer.slice(m.index+m[0].length);
      const data=block.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trimStart()).join('\n');
      if(data && data!=='[DONE]') yield JSON.parse(data);
    }
  }
}
export async function writer(model,body,{secrets,signal,onDelta=()=>{},onUsage=()=>{},fetcher=fetch}={}) {
  assertWriterModel(model);
  if(isClaude(model) && (config.noClaude||config.testMode)) throw Error('测试模式禁止调用 Claude（含 CPA）');
  const google=isGemini(model);
  if(google&&config.testMode)throw Error('测试模式禁止调用 Gemini');
  const key=model==='ds'?secrets.deepseek:model==='cpa'?secrets.cpa:secrets.gemini;
  if(!key) throw Error(`${model==='ds'?'DeepSeek':model==='cpa'?'本机 CPA':'Google Gemini'} 密钥未配置`);
  const url=model==='ds'?'https://api.deepseek.com/chat/completions':model==='cpa'?cpaEndpoint():geminiEndpoint(config.geminiProject,model);
  const headers=google?{'x-goog-api-key':key,'Content-Type':'application/json'}:{'Authorization':`Bearer ${key}`,'Content-Type':'application/json'};
  if(isClaude(model))headers['anthropic-version']='2023-06-01';
  let text='',thinking='',usage=null,requestId=null,stop=null,complete=false,blocks=[],geminiRawUsage={};
  const web=google&&body.tools?.some(t=>t.googleSearch)?{searched:false,read:false}:null;
  const started=Date.now();let firstToken=null;
  try {
    const response=await fetcher(url,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.any([signal||new AbortController().signal,AbortSignal.timeout(15*60*1000)])});
    for await(const e of sse(response)) {
      if(e.error || e.type==='error') throw Error(e.error?.message || JSON.stringify(e.error));
      if(e.id) requestId=e.id;
      if(google) {
        requestId=e.responseId||requestId;
        if(e.usageMetadata){
          geminiRawUsage={...geminiRawUsage,...e.usageMetadata};
          const snapshot=geminiUsage(geminiRawUsage);
          if(snapshot){usage=snapshot;onUsage(usage);}
        }
        if(e.promptFeedback?.blockReason)throw Error(`Gemini 拒绝了本次请求：${e.promptFeedback.blockReason}`);
        const candidate=e.candidates?.find(c=>c.index===undefined||c.index===0);
        if(web)recordGeminiWeb(web,candidate);
        for(const part of candidate?.content?.parts||[]){
          // Preserve every native part, including signature-only chunks. Never merge
          // signed and unsigned parts or forward private parts to another provider.
          blocks.push(structuredClone(part));
          if(part.text&&!part.thought){text+=part.text;firstToken??=Date.now();onDelta(part.text,text);}
        }
        if(candidate?.finishReason){
          const reason=candidate.finishReason;
          if(!['STOP','MAX_TOKENS'].includes(reason))throw Error(`Gemini 未完成正文（${reason}）；部分结果与用量已保留。`);
          stop=reason==='MAX_TOKENS'?'max_tokens':'stop';complete=true;
        }
      } else if(model==='ds') {
        const d=e.choices?.[0]?.delta || {};
        if(d.content) {text+=d.content;firstToken??=Date.now();onDelta(d.content,text);}
        if(d.reasoning_content) thinking+=d.reasoning_content;
        if(e.usage) {usage=e.usage;onUsage(usage);}
        if(e.choices?.[0]?.finish_reason) {stop=e.choices[0].finish_reason;complete=true;}
      } else {
        if(e.type==='message_start') {requestId=e.message?.id||requestId;usage=e.message?.usage||{};}
        if(e.type==='content_block_start') blocks[e.index]=structuredClone(e.content_block);
        if(e.type==='content_block_delta') {
          const b=blocks[e.index];if(!b)throw Error('Claude 流式内容块缺失');
          if(e.delta.type==='text_delta'){b.text=(b.text||'')+e.delta.text;text+=e.delta.text;firstToken??=Date.now();onDelta(e.delta.text,text);}
          if(e.delta.type==='thinking_delta') b.thinking=(b.thinking||'')+e.delta.thinking;
          if(e.delta.type==='signature_delta') b.signature=(b.signature||'')+e.delta.signature;
        }
        if(e.type==='message_delta'){usage={...usage,...e.usage};stop=e.delta?.stop_reason||stop;onUsage(usage);}
        if(e.type==='message_stop') complete=true;
        if(e.usage?.cost!=null) {usage={...usage,cost:e.usage.cost};onUsage(usage);}
      }
    }
    if(!complete) throw Error('连接提前结束；已保留部分正文，请检查任务后再重试。');
    if(!text.trim()) throw Error('模型未生成正文，可能已用尽思考额度。');
    return {text,usage,requestId,stop,elapsedMs:Date.now()-started,firstTokenMs:firstToken?firstToken-started:null,...(web?{web}:{}),
      assistant:google?{role:'model',parts:blocks}:model==='ds'?{role:'assistant',content:text}:{role:'assistant',content:blocks}};
  }catch(cause){
    // AbortSignal.timeout() throws a DOMException with a read-only message.
    const error=new Error(String(cause?.message||cause).split(key).join('[已隐藏密钥]'));
    error.name=cause?.name||'Error';
    if(cause?.code||cause?.cause?.code)error.code=cause.code||cause.cause.code;
    if(model==='cpa'&&error.message==='fetch failed')error.message='无法连接本机 CPA，请确认 CLIProxyAPI 正在运行';
    error.partial=text;error.usage=usage;error.requestId=requestId;throw error;
  }
}
let sdkPromise;
export function piSDK() {return sdkPromise??=import(pathToFileURL(path.join(config.piDir,'dist/index.js')).href);}
export async function subscriptionImageBody(prompt,refs){
  if(refs.length>MAX_REFERENCES)throw Error('每张画面最多选择 5 张参考图');
  const images=[];
  for(const ref of refs)images.push({image_url:`data:${ref.mime};base64,${(await readFile(ref.path)).toString('base64')}`});
  return {model:'gpt-image-2',prompt,background:'opaque',...(images.length?{images}:{})};
}
export async function subscriptionImage(prompt,refs,{signal}={}) {
  const {AuthStorage}=await import(pathToFileURL(path.join(config.piDir,'dist/core/auth-storage.js')).href);
  const auth=AuthStorage.create(config.piAuth);
  const getAuth=async(force=false)=>{
    let credential=await auth.read('openai-codex');
    if(!credential||credential.type!=='oauth')throw Error('Pi 尚未登录 ChatGPT 订阅，请先运行 pi 并登录 openai-codex。');
    if(force || credential.expires<Date.now()+60000) {
      const {openaiCodexOAuth}=await import(pathToFileURL(path.join(config.piDir,'node_modules/@earendil-works/pi-ai/dist/auth/oauth/openai-codex.js')).href);
      credential=await auth.modify('openai-codex',c=>openaiCodexOAuth.refresh(c,AbortSignal.timeout(30000)));
    }
    return credential;
  };
  const body=await subscriptionImageBody(prompt,refs),images=body.images||[];
  const url=`https://chatgpt.com/backend-api/codex/images/${images.length?'edits':'generations'}`;
  const send=async(c)=>fetch(url,{method:'POST',headers:{Authorization:`Bearer ${c.access}`,'ChatGPT-Account-ID':c.accountId,originator:'pi','Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body),signal:AbortSignal.any([signal||new AbortController().signal,AbortSignal.timeout(6*60*1000)])});
  let response=await send(await getAuth());
  if(response.status===401){await response.body?.cancel();response=await send(await getAuth(true));}
  if(!response.ok)throw Error(`订阅生图 HTTP ${response.status}: ${(await response.text()).slice(0,800)}`);
  let length=0;const chunks=[];
  for await(const chunk of response.body||[]){
    length+=chunk.byteLength;
    if(length>MAX_IMAGE_RESPONSE)throw Error('订阅生图接口响应超过大小限制');
    chunks.push(chunk);
  }
  const result=parseImageResponse(Buffer.concat(chunks,length),{
    status:response.status,contentType:response.headers.get('content-type'),requestId:response.headers.get('x-request-id')
  });
  const {bytes,ext}=decodeImageResult(result),filename=`${id()}.${ext}`;
  await writeFile(path.join(DATA,'images',filename),bytes,{flag:'wx'});
  return {filename,usage:result.usage||null,size:result.size||null,quality:result.quality||null,model:'subscription',actualModel:null};
}
