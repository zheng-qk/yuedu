package cn.zhangjian.studio;
import android.app.Instrumentation;import android.os.*;import java.io.*;import java.nio.charset.StandardCharsets;import java.nio.file.Files;import org.json.*;import static cn.zhangjian.studio.Json.*;
/** Two instrumentation processes, separated by am force-stop on the dedicated emulator. */
public final class DeviceProcessChecks extends Instrumentation {
  Bundle args;int checks;
  public void onCreate(Bundle values){args=values;start();}
  void check(boolean value,String label){if(!value)throw new AssertionError(label);checks++;}
  public void onStart(){Bundle out=new Bundle();int code=0;try{
    if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator only");
    Studio studio=Studio.get(getTargetContext());studio.sync.setForeground(false);File backup=new File(getTargetContext().getFilesDir(),"process-check-backup.json");
    if(args.getString("phase","").equals("prepare")){
      Files.write(backup.toPath(),studio.db.exportAll().toString().getBytes(StandardCharsets.UTF_8));
      studio.db.put("job",obj("id","process-test","type","write","status","running","partial","已经写到这里的正文，不应丢失。","created",now(),"params",obj("model","gemini","instruction","测试要求")));
      studio.db.put("ledger",obj("id","process-test-ledger","jobId","process-test","model","gemini","executor","phone","status","running","created",now(),"usage",obj("prompt_tokens",100)));
      check(studio.db.get("job","process-test").optString("partial").length()>0,"partial persisted before stopping process");
    }else{
      JSONObject job=studio.db.get("job","process-test");check(job.optString("status").equals("interrupted"),"new process identifies unfinished prior stream");
      check(job.optString("partial").equals("已经写到这里的正文，不应丢失。"),"saved prose survives real process termination");
      check(object(job,"params").optString("instruction").equals("测试要求"),"original instruction also survives");
      check(studio.db.get("ledger","process-test-ledger").optString("status").equals("interrupted"),"unfinished billing is not represented as a successful request");
      check(job.has("processExit"),"restart records platform exit diagnostics where available");
      JSONArray rows=new JSONArray(new String(Files.readAllBytes(backup.toPath()),StandardCharsets.UTF_8));studio.db.tx(()->{studio.db.getWritableDatabase().delete("objects",null,null);for(JSONObject row:list(rows))studio.db.putRow(row);});
    }
    out.putInt("passed",checks);out.putInt("modelRequests",0);out.putString("result","PASS: persisted stream recovery across a real process stop");
  }catch(Throwable error){code=1;out.putString("result","FAIL: "+clean(error));}finish(code,out);}
}
