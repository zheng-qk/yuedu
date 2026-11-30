package cn.zhangjian.studio;

import java.io.IOException;
import java.util.Map;
import java.util.concurrent.*;
import java.util.function.LongSupplier;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Device authorization survives Android process death; all private progress stays in the encrypted vault. */
final class DeviceAuth {
  static final String KEY="codex-device-auth";
  interface Transport {JSONObject post(String url,String body,Map<String,String> headers,Net.Cancel cancel)throws Exception;}
  final Vault vault;final Object tokenLock;final Transport transport;final LongSupplier clock;
  final ScheduledExecutorService worker=Executors.newSingleThreadScheduledExecutor(r->{Thread t=new Thread(r,"gpt-authorization");t.setDaemon(true);return t;});
  JSONObject session;Net.Cancel cancel;ScheduledFuture<?> scheduled;boolean inFlight,closed;

  DeviceAuth(Vault v,Object lock){this(v,lock,Net::authJson,System::currentTimeMillis);}
  DeviceAuth(Vault v,Object lock,Transport network,LongSupplier time){
    vault=v;tokenLock=lock;transport=network;clock=time;session=object(vault.read(),KEY);
    if(session.optString("status").equals("starting"))fail("获取验证码时 App 被中断，请重新开始授权。");
    else if(pending()&&session.optLong("expiresAt")<=clock.getAsLong())fail("验证码已过期，请重新发起 GPT 授权。");
  }
  synchronized boolean pending(){return session.optString("status").equals("waiting")||session.optString("status").equals("exchanging");}
  synchronized JSONObject publicState(){
    String status=session.optString("status","idle"),message=session.optString("message");
    return obj("status",status,"message",message,"code",pending()?session.optString("userCode"):"","url",Cloud.AUTH+"/codex/device","expiresAt",session.optLong("expiresAt"),"lastChecked",session.optLong("lastChecked"));
  }
  private synchronized void persist(JSONObject value){vault.put(KEY,value);session=copy(value);}
  private synchronized boolean current(String id){return !closed&&session.optString("id").equals(id);}
  private synchronized void cancelWork(){if(cancel!=null)cancel.cancel();if(scheduled!=null)scheduled.cancel(false);scheduled=null;}
  private synchronized void fail(String message){
    JSONObject failed=obj("id",session.optString("id"),"status","error","message",message);
    try{persist(failed);}catch(Exception storage){session=merge(failed,obj("message","无法保存授权结果，请检查手机可用存储后重试。"));}
  }
  JSONObject start()throws Exception {
    String id;Net.Cancel request;
    synchronized(this){
      if(pending()&&session.optLong("expiresAt")>clock.getAsLong()){resume();return publicState();}
      if(inFlight)throw new IOException("正在确认上一项授权，请稍候。");
      cancelWork();id=id();request=new Net.Cancel();cancel=request;inFlight=true;
      try{persist(obj("id",id,"status","starting","message","正在获取 GPT 验证码…"));}catch(Exception e){inFlight=false;throw e;}
    }
    try{
      JSONObject device=transport.post(Cloud.AUTH+"/api/accounts/deviceauth/usercode",obj("client_id",Cloud.CLIENT).toString(),Net.headers("Content-Type","application/json"),request);
      String code=required(device,"user_code",100),deviceId=required(device,"device_auth_id",1000);
      long interval=Math.max(2000,Math.min(30000,device.optLong("interval",5)*1000)),now=clock.getAsLong();
      synchronized(this){if(current(id)){persist(obj("id",id,"status","waiting","deviceId",deviceId,"userCode",code,"interval",interval,"nextPollAt",now+interval,"expiresAt",now+15*60*1000,"message","在官方页面输入验证码并授权，然后返回悦读；进度已加密保存。"));}}
    }catch(Exception e){synchronized(this){if(current(id))fail("获取 GPT 验证码失败，请检查 App 网络后重试。");}throw new IOException("获取 GPT 验证码失败，请检查 App 网络后重试。");}
    finally{synchronized(this){inFlight=false;if(current(id)&&pending())schedule();}}
    return publicState();
  }
  synchronized void resume(){
    if(closed||!pending())return;
    if(session.optLong("expiresAt")<=clock.getAsLong()){cancelWork();fail("验证码已过期，请重新发起 GPT 授权。");return;}
    if(!inFlight)schedule();
  }
  private synchronized void schedule(){
    if(closed||!pending()||inFlight)return;
    if(scheduled!=null)scheduled.cancel(false);
    long delay=Math.max(0,session.optLong("nextPollAt")-clock.getAsLong());
    scheduled=worker.schedule(this::step,delay,TimeUnit.MILLISECONDS);
  }
  private void step(){
    JSONObject state;String id;Net.Cancel request;
    synchronized(this){
      scheduled=null;if(closed||inFlight||!pending())return;
      if(session.optLong("expiresAt")<=clock.getAsLong()){fail("验证码已过期，请重新发起 GPT 授权。");return;}
      state=copy(session);id=state.optString("id");request=new Net.Cancel();cancel=request;inFlight=true;
    }
    try{
      if(state.optString("status").equals("waiting")){
        JSONObject grant=transport.post(Cloud.AUTH+"/api/accounts/deviceauth/token",obj("device_auth_id",state.optString("deviceId"),"user_code",state.optString("userCode")).toString(),Net.headers("Content-Type","application/json"),request);
        String code=required(grant,"authorization_code",10000),verifier=required(grant,"code_verifier",10000);
        synchronized(this){if(current(id))persist(merge(session,obj("status","exchanging","authorizationCode",code,"verifier",verifier,"lastChecked",clock.getAsLong(),"nextPollAt",0,"message","网页授权已确认，正在领取并保存登录凭据…")));}
      }else{
        JSONObject tokens=transport.post(Cloud.AUTH+"/oauth/token",Cloud.form("grant_type","authorization_code","client_id",Cloud.CLIENT,"code",state.optString("authorizationCode"),"code_verifier",state.optString("verifier"),"redirect_uri",Cloud.AUTH+"/deviceauth/callback"),Net.headers("Content-Type","application/x-www-form-urlencoded"),request);
        JSONObject credentials;try{credentials=Cloud.parseTokens(tokens,"");}catch(Exception invalid){throw new IllegalArgumentException("授权凭据不完整或无法校验");}
        synchronized(this){if(current(id)){synchronized(tokenLock){JSONObject done=obj("id",id,"status","done","message","GPT 已授权，登录凭据已保存在本机，后续自动续期。");vault.putAll(obj("codex",credentials,KEY,done));session=done;}}}
      }
    }catch(Net.HttpError e){
      synchronized(this){if(current(id)){
        boolean polling=state.optString("status").equals("waiting");String error=e.getMessage();
        if(polling&&(e.status==403||e.status==404||error.contains("authorization_pending")))retry("等待网页授权；完成后返回悦读确认。",false);
        else if(error.contains("slow_down")){long delay=Math.min(30000,session.optLong("interval",5000)+5000);persist(merge(session,obj("interval",delay)));retry("授权服务请求稍频繁，正在等待后重试。",false);}
        else if(e.status==408||e.status==429||e.status>=500)retry("授权服务暂时不可用，进度已保留，将自动重试。",true);
        else fail("GPT 授权确认失败（HTTP "+e.status+"），请重新授权。网页成功提示还不代表凭据已经保存。");
      }}
    }catch(IOException e){synchronized(this){if(current(id))retry("网络暂时不可用，授权进度已保留，将自动重试；也可返回后点「确认授权结果」。",true);}}
    catch(Exception e){synchronized(this){if(current(id))fail("授权结果无法校验或保存，请重新授权；不会把未完成的登录显示为成功。");}}
    finally{synchronized(this){inFlight=false;if(current(id)&&pending())schedule();}}
  }
  private synchronized void retry(String message,boolean transientFailure){
    long interval=session.optLong("interval",5000),delay=transientFailure?Math.min(30000,Math.max(5000,session.optLong("retryDelay",2500)*2)):interval;
    persist(merge(session,obj("message",message,"lastChecked",clock.getAsLong(),"nextPollAt",clock.getAsLong()+delay,"retryDelay",transientFailure?delay:0)));
  }
  synchronized void logout(){cancelWork();synchronized(tokenLock){JSONObject idle=obj("status","idle");vault.putAll(obj("codex",obj(),KEY,idle));session=idle;}}
  synchronized void close(){closed=true;cancelWork();worker.shutdownNow();}
}
