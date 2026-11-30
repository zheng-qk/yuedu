package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.os.Build;
import android.os.Bundle;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Base64;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.BooleanSupplier;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Isolated encrypted fixture, fake OAuth transport, and separate instrumentation processes. No live login. */
public final class DeviceAuthChecks extends Instrumentation {
  static final String CODE="TEST-CODE-4815",DEVICE="fixture-device-id",GRANT="fixture-grant",VERIFIER="fixture-verifier",REFRESH="fixture-refresh";
  Bundle arguments;DeviceAuth auth;Vault vault;File file;int checks;
  AtomicLong now=new AtomicLong(System.currentTimeMillis());
  public void onCreate(Bundle args){arguments=args;start();}
  void check(boolean condition,String label){if(!condition)throw new AssertionError(label);checks++;}
  void until(BooleanSupplier predicate)throws Exception {long end=System.currentTimeMillis()+10000;while(!predicate.getAsBoolean()){if(System.currentTimeMillis()>end)throw new AssertionError("Timed out: "+auth.publicState().optString("status"));Thread.sleep(20);}}
  String status(){return auth.publicState().optString("status");}
  JSONObject pending(String stage){JSONObject s=obj("id","fixture-session","status",stage,"userCode",CODE,"deviceId",DEVICE,"interval",2000,"nextPollAt",0,"expiresAt",now.get()+900000);if(stage.equals("exchanging"))s=merge(s,obj("authorizationCode",GRANT,"verifier",VERIFIER));return s;}
  void reset(JSONObject session,DeviceAuth.Transport transport){if(auth!=null)auth.close();vault.putAll(obj("codex",obj(),DeviceAuth.KEY,session,"google",obj("key","fixture-google-only")));auth=new DeviceAuth(vault,new Object(),transport,now::get);}
  DeviceAuth.Transport never(){return (url,body,headers,cancel)->{throw new AssertionError("Unexpected OAuth request");};}
  JSONObject tokens(){String payload=obj("https://api.openai.com/auth",obj("chatgpt_account_id","emulator-auth-account")).toString();return obj("access_token","eyJhbGciOiJub25lIn0."+Base64.getUrlEncoder().withoutPadding().encodeToString(payload.getBytes(StandardCharsets.UTF_8))+".fixture","refresh_token",REFRESH,"expires_in",3600);}
  void prepare()throws Exception {
    AtomicInteger starts=new AtomicInteger();reset(obj(),(url,body,headers,cancel)->{if(url.endsWith("/usercode")){starts.incrementAndGet();return obj("device_auth_id",DEVICE,"user_code",CODE,"interval","2");}throw new Net.HttpError(403,"deviceauth_authorization_pending");});
    JSONObject initial=auth.start();check(initial.optString("status").equals("waiting")&&initial.optString("code").equals(CODE),"start returns the official device code");
    check(object(vault.read(),DeviceAuth.KEY).optString("deviceId").equals(DEVICE),"device session persisted before browser can open");
    check(auth.start().optString("code").equals(CODE)&&starts.get()==1,"repeated start reuses pending authorization rather than invalidating its code");
    String encrypted=new String(Files.readAllBytes(file.toPath()),StandardCharsets.UTF_8);
    check(!encrypted.contains(CODE)&&!encrypted.contains(DEVICE)&&!encrypted.contains("fixture-google-only"),"device secrets are encrypted by Android Keystore");
    check(!initial.has("deviceId")&&!initial.has("authorizationCode")&&!initial.has("verifier"),"public state exposes no private exchange secrets");
  }
  void resumed()throws Exception {
    AtomicInteger exchanges=new AtomicInteger();AtomicBoolean checkpoint=new AtomicBoolean();
    auth=new DeviceAuth(vault,new Object(),(url,body,headers,cancel)->{
      if(url.endsWith("/deviceauth/token")){JSONObject p=parse(body);if(!p.optString("device_auth_id").equals(DEVICE)||!p.optString("user_code").equals(CODE))throw new AssertionError("Lost pending session");return obj("authorization_code",GRANT,"code_verifier",VERIFIER);}
      if(!url.endsWith("/oauth/token"))throw new AssertionError("Requested a new code after process restart");
      JSONObject saved=object(vault.read(),DeviceAuth.KEY);checkpoint.set(saved.optString("status").equals("exchanging")&&saved.optString("verifier").equals(VERIFIER));
      if(!body.contains("redirect_uri=https%3A%2F%2Fauth.openai.com%2Fdeviceauth%2Fcallback")||!body.contains("code_verifier="+VERIFIER))throw new AssertionError("Device grant exchange format changed");
      exchanges.incrementAndGet();return tokens();
    },now::get);
    check(status().equals("waiting")&&auth.publicState().optString("code").equals(CODE),"new Android process recovers pending code instead of returning to idle");
    auth.resume();until(()->status().equals("done"));
    check(checkpoint.get(),"grant and verifier were encrypted before exchanging the one-time code");
    check(object(vault.read(),"codex").optString("refresh").equals(REFRESH)&&object(vault.read(),DeviceAuth.KEY).optString("status").equals("done"),"credentials and completion committed atomically");
    check(!auth.publicState().toString().contains(GRANT)&&!auth.publicState().toString().contains(REFRESH)&&!object(vault.read(),DeviceAuth.KEY).has("verifier"),"completed flow clears pending secrets and keeps tokens out of UI");
    auth.close();auth=new DeviceAuth(new Vault(file),new Object(),never(),now::get);auth.resume();
    check(status().equals("done")&&exchanges.get()==1,"successful authorization survives reopening without exchanging twice");
    check(object(vault.read(),"google").optString("key").equals("fixture-google-only"),"saving GPT login preserves unrelated Google configuration");

    reset(pending("waiting"),(url,body,headers,cancel)->{throw new Net.HttpError(403,"deviceauth_authorization_pending");});auth.resume();until(()->auth.publicState().optLong("lastChecked")>0);
    check(status().equals("waiting")&&object(vault.read(),DeviceAuth.KEY).optLong("nextPollAt")>=now.get()+2000,"pending authorization respects the poll interval");

    reset(pending("waiting"),(url,body,headers,cancel)->{throw new IOException("fixture network unavailable");});auth.resume();until(()->auth.publicState().optString("message").contains("网络暂时"));
    check(status().equals("waiting")&&auth.publicState().optString("code").equals(CODE),"network loss retains the existing pending session");
    auth.close();now.addAndGet(60000);auth=new DeviceAuth(new Vault(file),new Object(),(url,body,headers,cancel)->url.endsWith("/deviceauth/token")?obj("authorization_code",GRANT,"code_verifier",VERIFIER):tokens(),now::get);auth.resume();until(()->status().equals("done"));
    check(object(vault.read(),"codex").optString("refresh").equals(REFRESH),"network retry resumes across an engine restart and completes");

    reset(pending("exchanging"),(url,body,headers,cancel)->{throw new IOException("fixture exchange interrupted");});auth.resume();until(()->auth.publicState().optString("message").contains("网络暂时"));
    check(object(vault.read(),DeviceAuth.KEY).optString("authorizationCode").equals(GRANT),"interrupted token exchange retains its saved grant");
    auth.close();now.addAndGet(60000);AtomicInteger resumedExchanges=new AtomicInteger();auth=new DeviceAuth(new Vault(file),new Object(),(url,body,headers,cancel)->{if(!url.endsWith("/oauth/token"))throw new AssertionError("Repeated device-code request");resumedExchanges.incrementAndGet();return tokens();},now::get);auth.resume();until(()->status().equals("done"));
    check(resumedExchanges.get()==1,"saved exchange resumes directly without needing another browser authorization");

    reset(pending("exchanging"),(url,body,headers,cancel)->{JSONObject t=tokens();t.remove("refresh_token");return t;});auth.resume();until(()->status().equals("error"));
    check(object(vault.read(),"codex").optString("refresh").isEmpty(),"incomplete tokens never become a successful login");
    auth.close();auth=new DeviceAuth(new Vault(file),new Object(),never(),now::get);
    check(status().equals("error")&&!auth.publicState().optString("message").isEmpty(),"failure details survive process reconstruction instead of silently returning to idle");

    reset(pending("exchanging"),(url,body,headers,cancel)->{throw new Net.HttpError(400,"invalid_grant "+GRANT+" "+VERIFIER);});auth.resume();until(()->status().equals("error"));
    check(auth.publicState().optString("message").contains("HTTP 400")&&!auth.publicState().toString().contains(VERIFIER),"terminal errors remain visible without disclosing grants");

    reset(merge(pending("waiting"),obj("expiresAt",now.get()-1)),never());
    check(status().equals("error")&&auth.publicState().optString("message").contains("过期"),"expired authorization explicitly requests a new code");

    CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);AtomicInteger requests=new AtomicInteger();
    reset(pending("exchanging"),(url,body,headers,cancel)->{requests.incrementAndGet();entered.countDown();release.await(5,TimeUnit.SECONDS);return tokens();});auth.resume();
    if(!entered.await(5,TimeUnit.SECONDS))throw new AssertionError("Exchange never started");for(int i=0;i<5;i++)auth.resume();auth.logout();release.countDown();auth.worker.submit(()->{}).get(5,TimeUnit.SECONDS);
    check(requests.get()==1,"resume/check requests do not create concurrent token exchanges");
    check(object(vault.read(),"codex").optString("refresh").isEmpty()&&status().equals("idle"),"late exchange cannot restore credentials after logout");
    check(object(vault.read(),"google").optString("key").equals("fixture-google-only"),"logout clears only GPT authorization");
  }
  public void onStart(){Bundle result=new Bundle();int code=0;try{
    if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator-only checks");
    file=new File(getTargetContext().getFilesDir(),"device-auth-test.enc");vault=new Vault(file);
    if(arguments!=null&&arguments.getString("phase","").equals("prepare"))prepare();else resumed();
    result.putInt("passed",checks);result.putInt("liveAuthRequests",0);result.putString("result","PASS: encrypted device authorization lifecycle");
  }catch(Throwable error){code=1;result.putString("result","FAIL: "+clean(error));result.putString("exception",error.getClass().getName());}
  finally{if(auth!=null)auth.close();}
  finish(code,result);}
}
