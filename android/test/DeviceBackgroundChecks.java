package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.content.Intent;
import android.os.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.lang.reflect.Field;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.BooleanSupplier;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Emulator-only: real foreground service + SQLite + timed TCP/SSE fixture; never calls a model. */
public final class DeviceBackgroundChecks extends Instrumentation {
  Studio studio;MainActivity activity;JSONArray previous;int checks;boolean truncate;AtomicInteger requests=new AtomicInteger();
  boolean loopback;
  public void onCreate(Bundle args){loopback="true".equals(args.getString("loopback"));start();}
  void check(boolean value,String label){if(!value)throw new AssertionError(label);checks++;}
  void until(BooleanSupplier test)throws Exception {long end=System.currentTimeMillis()+40000;while(!test.getAsBoolean()){if(System.currentTimeMillis()>end)throw new AssertionError("Timed out waiting for background work");Thread.sleep(100);}}
  void shell(String command)throws Exception {try(ParcelFileDescriptor pipe=getUiAutomation().executeShellCommand(command);InputStream in=new ParcelFileDescriptor.AutoCloseInputStream(pipe)){Net.read(in,65536);}}
  JSONObject job(String id){return studio.db.get("job",id);}
  int length(String id){return job(id).optString("partial").length();}
  public void onStart(){Bundle result=new Bundle();int code=0;try{
    if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator only");
    getTargetContext().getSharedPreferences("computer-sync",0).edit().putBoolean("enabled",false).putString("mode","phone").commit();
    Cloud provider=new Cloud(getTargetContext(),(url,body,headers,cancel,event)->{
      requests.incrementAndGet();try(Socket socket=new Socket()){socket.connect(new InetSocketAddress(loopback?"127.0.0.1":"10.0.2.2",3225),5000);socket.setSoTimeout(10000);socket.getOutputStream().write(("GET /stream"+(truncate?"?truncate=1":"")+" HTTP/1.0\r\nHost: fixture\r\n\r\n").getBytes(StandardCharsets.UTF_8));BufferedReader reader=new BufferedReader(new InputStreamReader(socket.getInputStream(),StandardCharsets.UTF_8));String line;while((line=reader.readLine())!=null&&!line.isEmpty()){}Net.parseSse(reader,data->{cancel.check();event.accept(parse(data));});}
    });
    studio=new Studio(getTargetContext(),provider);Field singleton=Studio.class.getDeclaredField("singleton");singleton.setAccessible(true);singleton.set(null,studio);previous=studio.db.exportAll();studio.db.importAll(arr());studio.initialize();
    studio.db.put("book",obj("id","background-book","title","锁屏测试","premise","测试","style","自然","stage","writing","epoch","background-epoch"));
    shell("dumpsys deviceidle whitelist +cn.zhangjian.studio");
    check(Background.status(getTargetContext()).optBoolean("batteryExempt"),"test package is exempted for deep-idle networking");
    activity=(MainActivity)startActivitySync(new Intent(getTargetContext(),MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    JSONObject submitted=studio.enqueue("write",obj("bookId","background-book","model","gemini","instruction","模拟流式正文","illustrate",false,"requestId","background-stream"));String id=submitted.optString("id");
    until(()->length(id)>40);check(TaskService.instance!=null&&TaskService.instance.wake.isHeld(),"stream owns foreground service and CPU lock before backgrounding");
    runOnMainSync(()->activity.finish());until(()->!studio.sync.foreground);int before=length(id);Thread.sleep(1500);
    check(length(id)>before,"stream continues and commits text after Activity/WebView destruction");
    shell("input keyevent KEYCODE_SLEEP");shell("dumpsys battery unplug");shell("dumpsys deviceidle enable all");shell("dumpsys deviceidle force-idle");
    check(!getTargetContext().getSystemService(PowerManager.class).isInteractive(),"screen is actually off during streaming");
    until(()->getTargetContext().getSystemService(PowerManager.class).isDeviceIdleMode());check(true,"deep idle is active during streaming");
    before=length(id);Thread.sleep(2000);check(length(id)>before&&job(id).optString("status").equals("running"),"deep-idle stream keeps receiving and saving without WebView polling");
    TaskService service=TaskService.instance;runOnMainSync(()->{service.renewedAt=SystemClock.elapsedRealtime()-11*60*1000L;service.renewWake();});
    check(service.wake.isHeld()&&SystemClock.elapsedRealtime()-service.renewedAt<5000,"long-task wake lease renews before expiry");
    until(()->!Studio.pending(job(id)));check(job(id).optString("status").equals("done"),"stream completes while screen remains off");
    check(studio.chapters("background-book").size()==1&&studio.chapters("background-book").get(0).optString("text").contains("第 90 段"),"complete chapter is durably committed without opening activity");
    check(requests.get()==1,"background and lock screen did not resubmit the request");
    until(()->TaskService.instance==null);check(!service.wake.isHeld(),"foreground service and wake lock stop after work completes");
    shell("dumpsys deviceidle unforce");shell("dumpsys battery reset");shell("input keyevent KEYCODE_WAKEUP");shell("wm dismiss-keyguard");
    activity=(MainActivity)startActivitySync(new Intent(getTargetContext(),MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    truncate=true;String failed=studio.enqueue("write",obj("bookId","background-book","model","gemini","instruction","模拟切断","illustrate",false,"requestId","truncated-stream")).optString("id");
    until(()->!Studio.pending(job(failed)));check(job(failed).optString("status").equals("failed")&&length(failed)>40,"truncated response preserves all received draft text");
    check(studio.chapters("background-book").size()==1,"incomplete stream is not falsely saved as a completed chapter");
    check(job(failed).has("interruptionContext")&&job(failed).has("lastProgressAt"),"failure retains content-free lifecycle diagnostics and last save time");
    Thread.sleep(1200);check(requests.get()==2,"truncated request is never silently replayed");
    String partial=job(failed).optString("partial");studio.patch(failed,obj("status","running"));Studio recovered=new Studio(getTargetContext(),provider);
    check(recovered.db.get("job",failed).optString("status").equals("interrupted")&&recovered.db.get("job",failed).optString("partial").equals(partial),"process reconstruction retains partial text and marks interruption");
    check(!recovered.hasLocalWork()&&requests.get()==2,"reconstructed interrupted work is not queued for another billable request");recovered.db.close();
    result.putInt("passed",checks);result.putInt("fixtureRequests",requests.get());result.putInt("modelRequests",0);result.putString("result","PASS: stream survives background, destroyed activity, screen off and deep idle; truncated draft retained");
  }catch(Throwable e){code=1;result.putString("result","FAIL: "+clean(e));result.putInt("passedBeforeFailure",checks);result.putInt("fixtureRequests",requests.get());if(studio!=null){JSONArray jobs=arr();for(JSONObject j:studio.db.all("job"))jobs.put(obj("status",j.optString("status"),"error",j.optString("error"),"partialLength",j.optString("partial").length()));result.putString("jobs",jobs.toString());}}
  finally{try{shell("dumpsys deviceidle unforce");shell("dumpsys battery reset");shell("input keyevent KEYCODE_WAKEUP");}catch(Exception ignored){}if(studio!=null){studio.sync.setForeground(false);if(!studio.hasLocalWork()&&previous!=null)studio.db.tx(()->{studio.db.getWritableDatabase().delete("objects",null,null);for(JSONObject row:list(previous))studio.db.putRow(row);});}}
  finish(code,result);}
}
