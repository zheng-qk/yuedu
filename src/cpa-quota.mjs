// Read only the two shared Antigravity Claude/GPT quota windows. Never relay
// arbitrary management calls, credentials, account tokens or upstream bodies.
const QUOTA_URL='https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary';
const WINDOWS=['5h','weekly'];
export function managementBase(base){
  const url=new URL(base);
  if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash)throw Error('CPA 地址必须是本机回环地址');
  return url.origin+'/v8/management';
}
export function claudeQuota(payload){
  const group=payload?.groups?.find(g=>g.buckets?.some(b=>b.bucketId==='3p-5h'||b.bucketId==='3p-weekly'))
    ||payload?.groups?.find(g=>/claude/i.test(g.displayName||''));
  if(!Array.isArray(group?.buckets)||!group.buckets.length)throw Error('上游未返回 Claude 额度');
  return WINDOWS.map(window=>{
    const bucket=group.buckets.find(b=>b.window===window||b.bucketId==='3p-'+window);
    const value=bucket?.remainingFraction;
    return {window,remaining:typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1?value:null,
      resetAt:typeof bucket?.resetTime==='string'&&Number.isFinite(Date.parse(bucket.resetTime))?new Date(bucket.resetTime).toISOString():null};
  });
}
class QuotaError extends Error {}
export class CpaQuota {
  constructor({key,baseUrl,fetcher=fetch,clock=Date.now,ttlMs=60000}={}){
    this.key=key;this.base=managementBase(baseUrl||'http://127.0.0.1:8317/v1');this.fetcher=fetcher;this.clock=clock;this.ttlMs=ttlMs;
    this.accounts=[];this.lastAttempt=null;this.checkedAt=null;this.error=null;this.pending=null;
  }
  peek(){
    const time=this.clock();
    return {configured:!!this.key,checkedAt:this.checkedAt,attemptedAt:this.lastAttempt==null?null:new Date(this.lastAttempt).toISOString(),
      error:this.error,loading:!!this.pending,accounts:this.accounts.map(({authIndex,...a})=>({...a,stale:!!a.error||!!this.error||!a.checkedAt||time-Date.parse(a.checkedAt)>=this.ttlMs}))};
  }
  async request(route,body){
    let response;
    try{response=await this.fetcher(this.base+route,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${this.key}`,'Content-Type':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(15000)});}
    catch{throw new QuotaError('无法读取本机 CPA 额度，请确认 CPA 正在运行');}
    if(!response.ok)throw new QuotaError(`CPA 额度接口 HTTP ${response.status}`);
    try{return await response.json();}catch{throw new QuotaError('CPA 额度接口返回格式异常');}
  }
  async readAccount(account,index){
    const old=this.accounts.find(a=>a.authIndex===account.auth_index);
    const identity={authIndex:account.auth_index,label:'账号 '+(index+1)};
    try{
      if(!account.auth_index||!account.project_id)throw new QuotaError('CPA 账户缺少额度查询所需的项目编号');
      const reply=await this.request('/requests/api-call',{auth_index:account.auth_index,method:'POST',url:QUOTA_URL,
        header:{Authorization:'Bearer $TOKEN$','Content-Type':'application/json','User-Agent':'antigravity/hub/2.23.0 darwin/arm64'},
        data:JSON.stringify({project:account.project_id})});
      if(reply.status_code!==200)throw new QuotaError(`上游额度接口 HTTP ${Number(reply.status_code)||'未知'}`);
      let windows;
      try{windows=claudeQuota(typeof reply.body==='string'?JSON.parse(reply.body):reply.body);}
      catch{throw new QuotaError('上游未返回可识别的 Claude 额度');}
      return {...identity,windows,checkedAt:new Date(this.clock()).toISOString(),error:null};
    }catch(error){
      return {...identity,windows:old?.windows||[],checkedAt:old?.checkedAt||null,error:error instanceof QuotaError?error.message:'额度读取失败'};
    }
  }
  async refresh(force=false){
    if(!this.key)return this.peek();
    if(this.pending)return this.pending;
    // Both success and failure are cached; manual refresh is rate limited too.
    if(this.lastAttempt!=null&&this.clock()-this.lastAttempt<(force?5000:this.ttlMs))return this.peek();
    this.lastAttempt=this.clock();
    this.pending=(async()=>{
      try{
        const result=await this.request('/credentials');
        if(!Array.isArray(result.files))throw new QuotaError('CPA 账户列表返回格式异常');
        const accounts=result.files.filter(a=>(a.provider||a.type)?.toLowerCase()==='antigravity'&&!a.disabled&&!a.unavailable)
          .sort((a,b)=>String(a.auth_index).localeCompare(String(b.auth_index)));
        if(!accounts.length){this.accounts=[];throw new QuotaError('CPA 暂无可用的 Antigravity 账户');}
        this.accounts=await Promise.all(accounts.map((a,i)=>this.readAccount(a,i)));
        this.error=this.accounts.every(a=>a.error)?'额度刷新失败；已有读数仅供参考':null;
        if(this.accounts.some(a=>!a.error))this.checkedAt=new Date(this.clock()).toISOString();
      }catch(error){this.error=error instanceof QuotaError?error.message:'额度读取失败';}
      finally{this.pending=null;}
      return this.peek();
    })();
    return this.pending;
  }
}
