package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.content.*;
import android.database.DatabaseErrorHandler;
import android.database.sqlite.SQLiteDatabase;
import android.graphics.*;
import android.graphics.drawable.*;
import android.os.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.TimeUnit;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Isolated, synthetic upgrade/recovery checks; no network and no model calls. */
public final class DeviceSyncRecoveryChecks extends Instrumentation {
  static final class IsolatedContext extends ContextWrapper {
    final File root;final String prefix;
    IsolatedContext(Context base){super(base);prefix="sync-recovery-check-"+id();root=base.getDir(prefix,0);}
    public Context getApplicationContext(){return this;}public File getFilesDir(){return root;}public File getDatabasePath(String name){return new File(root,name);}
    public SQLiteDatabase openOrCreateDatabase(String name,int mode,SQLiteDatabase.CursorFactory factory){return SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name),factory);}
    public SQLiteDatabase openOrCreateDatabase(String name,int mode,SQLiteDatabase.CursorFactory factory,DatabaseErrorHandler handler){return SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name).getPath(),factory,handler);}
    public SharedPreferences getSharedPreferences(String name,int mode){return super.getSharedPreferences(prefix+"-"+name,mode);}
    public ComponentName startService(Intent intent){return new ComponentName(this,TaskService.class);}public ComponentName startForegroundService(Intent intent){return new ComponentName(this,TaskService.class);}
  }
  Studio studio;Sync peer;int checks,merges,relays;JSONArray remote;boolean connected=true;
  public void onCreate(Bundle args){start();}
  void check(boolean ok,String label){if(!ok)throw new AssertionError(label);checks++;}
  JSONObject value(JSONArray rows,String kind,String id){for(JSONObject row:list(rows))if(row.optString("kind").equals(kind)&&row.optString("id").equals(id))return object(row,"value");throw new AssertionError("missing fixture "+id);}
  public void onStart(){Bundle result=new Bundle();int code=0;try{
    if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator only");
    IsolatedContext context=new IsolatedContext(getTargetContext());context.getSharedPreferences("computer-sync",0).edit().putBoolean("enabled",false).putString("mode","phone").commit();studio=new Studio(context);
    studio.db.put("book",obj("id","b","title","Synthetic"));
    String original="第一章\n\n雨停了。🌙",damaged="第一章\n\n雨���了。��";
    studio.db.put("chapter",obj("id","c","bookId","b","number",1,"title","手机改过的标题","text",damaged,"jobId","write-job","images",arr(obj("id","img","filename","a.png","prompt","月���落下。"))));
    studio.db.put("job",obj("id","write-job","type","write","status","done","partial",original,"result",obj("chapterId","c")));
    studio.db.put("job",obj("id","image-job","type","images","status","done","params",obj("chapterId","c"),"result",obj("images",arr(obj("id","img","prompt","月光落下。","scenePrompt","不得凭空新增这个字段")))));
    studio.db.put("planning",obj("id","p","bookId","b","assistant","下一章要去��边。","jobId","plan-job"));
    studio.db.put("job",obj("id","plan-job","status","done","partial","下一章要去海边。"));
    JSONArray before=studio.db.shared(),fixed=SyncTextRecovery.recover(studio.db,before);
    check(value(fixed,"chapter","c").optString("text").equals(original),"restores prose from exact saved generation");
    check(value(fixed,"chapter","c").optString("title").equals("手机改过的标题"),"retains deliberate phone edits");
    JSONObject img=array(value(fixed,"chapter","c"),"images").optJSONObject(0);check(img.optString("prompt").equals("月光落下。")&&!img.has("scenePrompt"),"restores image prompt without adding absent fields");
    check(value(fixed,"planning","p").optString("assistant").equals("下一章要去海边。"),"restores planning reply from its own job");
    check(value(before,"chapter","c").optString("text").equals(damaged)&&studio.db.get("chapter","c").optString("text").equals(damaged),"preparation does not mutate originals or database");
    check(studio.db.get("job","write-job").optString("partial").equals(original),"raw generation remains unchanged");
    studio.db.put("chapter",set(studio.db.get("chapter","c"),"images",arr()));
    remote=studio.db.shared();SyncBaseline.write(studio.db,obj("id","library","rows",remote,"revision","same-revision"));
    peer=new Sync(context,studio,"unused-offline-fixture",(path,body)->{
      if(path.equals("/sync/status"))return obj("protocol",1,"online",connected,"active",0,"revision","same-revision","conflictPolicy","phone","writers",obj("gemini",true,"cpa",true));
      if(path.equals("/sync/poll"))return obj("jobs",arr(),"receipts",arr());
      if(path.equals("/relay")){
        relays++;JSONObject payload=object(body,"payload");
        check(payload.optString("model").equals("cpa"),"native relay keeps the Opus selection");
        return obj("status",200,"body",obj("id","mock-opus-job","requestId",payload.optString("requestId"),"type",payload.optString("type"),"bookId",payload.optString("bookId"),"status","running","params",payload));
      }
      if(path.equals("/sync/merge")){merges++;check(value(array(body,"rows"),"chapter","c").optString("text").equals(original),"sends verified repaired phone content");if(merges==1)check(value(array(body,"baseRows"),"chapter","c").optString("text").equals(damaged),"keeps original common baseline unchanged");remote=copy(array(body,"rows"));}
      else if(!path.equals("/sync/snapshot"))throw new AssertionError("Unexpected operation "+path);
      return obj("rows",remote,"images",arr(),"revision","same-revision","branches",arr(),"conflicts",0,"conflictPolicy","phone");
    });
    peer.prefs.edit().putBoolean("enabled",true).commit();peer.setForeground(true);peer.worker.submit(()->{}).get(30,TimeUnit.SECONDS);peer.setForeground(false);
    check(merges==1&&!peer.running&&peer.error.isEmpty(),"upgrade forces one repair merge even with identical revision");
    check(peer.prefs.getInt("utf8Repair",0)==1&&studio.db.get("chapter","c").optString("text").equals(original),"commits recovered phone data and migration marker");
    File[] backups=new File(context.getFilesDir(),"sync-backups").listFiles();check(backups!=null&&backups.length==1,"preserves pre-recovery phone snapshot");
    JSONObject backup=parse(new String(Files.readAllBytes(backups[0].toPath()),StandardCharsets.UTF_8));check(value(array(backup,"rows"),"chapter","c").optString("text").equals(damaged),"backup contains the exact original");
    check(Sync.equivalent(studio.db.shared(),array(SyncBaseline.read(studio.db),"rows")),"new baseline matches committed data");
    peer.setForeground(true);peer.worker.submit(()->{}).get(30,TimeUnit.SECONDS);peer.setForeground(false);check(merges==1,"unchanged return to foreground does not loop");
    check(studio.db.all("job").size()==3&&studio.db.all("ledger").isEmpty(),"recovery never regenerates or bills a model request");
    JSONObject opus=obj("type","write","bookId","b","model","cpa","requestId","test-opus","instruction","fixture only");
    peer.options(obj("mode","phone","autoSync",false));
    boolean rejected=false;try{peer.submit(opus);}catch(IllegalArgumentException e){rejected=e.getMessage().contains("Tailscale");}
    check(rejected&&relays==0&&studio.db.all("job").size()==3,"phone mode rejects Opus before creating a local task");
    peer.options(obj("mode","auto"));
    JSONObject accepted=peer.submit(opus);
    check(peer.usingComputer()&&peer.remoteWriterAvailable("cpa")&&accepted.optString("executor").equals("computer"),"connected native client forwards to the advertised Opus route");
    check(studio.summary(accepted,false).optString("model").equals("cpa"),"mobile task labels retain the actual model");
    connected=false;rejected=false;
    try{peer.submit(merge(opus,obj("requestId","offline-opus")));}catch(IllegalArgumentException e){rejected=e.getMessage().contains("Tailscale");}
    check(rejected&&relays==1&&studio.db.all("ledger").isEmpty(),"an offline Opus choice never falls back to a local model");
    Context app=getTargetContext();check(app.getApplicationInfo().loadLabel(app.getPackageManager()).toString().equals("悦读"),"launcher label updated");
    Drawable icon=app.getApplicationInfo().loadIcon(app.getPackageManager());check(icon instanceof AdaptiveIconDrawable,"launcher uses system adaptive mask");
    Bitmap bitmap=Bitmap.createBitmap(192,192,Bitmap.Config.ARGB_8888);icon.setBounds(0,0,192,192);icon.draw(new Canvas(bitmap));File iconFile=new File(app.getFilesDir(),"icon-048.png");try(FileOutputStream out=new FileOutputStream(iconFile)){bitmap.compress(Bitmap.CompressFormat.PNG,100,out);}check(bitmap.getPixel(96,96)!=0,"adaptive icon renders");
    result.putInt("passed",checks);result.putInt("modelRequests",0);result.putString("result","PASS: verified recovery, atomic sync, upgrade migration, no sync loop, renamed adaptive icon");
  }catch(Throwable e){code=1;result.putString("result","FAIL: "+clean(e));result.putInt("passedBeforeFailure",checks);}
  finally{if(peer!=null)peer.worker.shutdownNow();if(studio!=null){studio.sync.worker.shutdownNow();studio.db.close();}}finish(code,result);}
}
