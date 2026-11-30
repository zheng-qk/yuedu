// Keep an uncertain POST's idempotency key across reconnects and page reloads.
export function createApi(storage,fetcher=globalThis.fetch,{onAccepted=()=>{}}={}){
  let pending={};try{pending=JSON.parse(storage.getItem('pending-requests')||'{}');if(!pending||Array.isArray(pending)||typeof pending!=='object')pending={};for(const entry of Object.values(pending))entry.uncertain=true;}catch{pending={};}
  const persist=()=>{try{storage.setItem('pending-requests',JSON.stringify(pending));}catch{}};
  const keyFor=(url,data)=>url+'\n'+JSON.stringify(Object.fromEntries(Object.entries(data).filter(([k])=>k!=='requestId').sort(([a],[b])=>a.localeCompare(b))));
  const failure=(message,code='network')=>Object.assign(Error(message),{code});
  async function api(url,data){
    const key=data?.requestId?keyFor(url,data):null;
    if(key){data={...data,requestId:pending[key]?.data.requestId||data.requestId};pending[key]={url,data,uncertain:false};persist();}
    let response,body;
    try{
      response=await fetcher(url,{...(data!==undefined?{method:'POST',headers:{'Content-Type':'application/json','X-Novel-Client':'studio'},body:JSON.stringify(data)}:{}),signal:AbortSignal.timeout(20000)});
      body=await response.json();
    }catch{
      if(key){pending[key]={url,data,uncertain:true};persist();}
      throw failure(key?'连接中断，提交结果尚未确认。可重试确认，同一请求不会重复创建任务。':data!==undefined?'连接中断，操作结果尚未确认。请重新连接后检查。':'无法连接电脑服务，请检查电脑与 Tailscale 连接。');
    }
    if(!response.ok&&response.status>=500){if(key){pending[key]={url,data,uncertain:true};persist();}throw failure(`电脑服务暂时未正常响应（HTTP ${response.status}），请重新连接或重试确认。`);}
    if(key){delete pending[key];persist();}
    if(!response.ok)throw failure(body.error||`请求失败（HTTP ${response.status}）`,'request');
    if(data!==undefined)onAccepted(body,data);
    return body;
  }
  api.pending=()=>Object.values(pending).filter(p=>p.uncertain);
  api.retryPending=()=>{const entry=api.pending()[0];return entry?api(entry.url,entry.data):Promise.resolve(null);};
  api.reconcile=state=>{let changed=false;for(const [key,entry] of Object.entries(pending)){
    const id=entry.data.requestId;
    const job=(state.jobs||[]).find(j=>j.requestId===id||j.retryRequestIds?.includes(id));
    if(job||(state.books||[]).some(b=>b.requestId===id||b.fork?.requestId===id)){if(job)onAccepted(job,entry.data);delete pending[key];changed=true;}
  }if(changed)persist();};
  return api;
}

// Clear only the confirmed submission, never text edited while the request was in flight.
export function clearAcceptedWritingDraft(drafts,job,submitted={}){
  const bookId=job?.bookId||submitted.bookId,type=job?.type||submitted.type;
  const instruction=job?.params?.instruction??submitted.instruction??job?.input;
  if(type!=='write'||!bookId||typeof instruction!=='string'||drafts[bookId]!==instruction)return false;
  delete drafts[bookId];return true;
}
