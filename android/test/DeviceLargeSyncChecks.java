package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.content.*;
import android.database.DatabaseErrorHandler;
import android.database.sqlite.SQLiteDatabase;
import android.os.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;
import java.util.zip.*;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Synthetic library in an isolated emulator database. Never calls a model or workstation. */
public final class DeviceLargeSyncChecks extends Instrumentation {
  static final class IsolatedContext extends ContextWrapper {
    final File root;final String prefix;
    IsolatedContext(Context base){super(base);prefix="large-sync-check-"+id();root=base.getDir(prefix,0);}
    public Context getApplicationContext(){return this;}
    public File getFilesDir(){return root;}
    public File getDatabasePath(String name){return new File(root,name);}
    public SQLiteDatabase openOrCreateDatabase(String name,int mode,SQLiteDatabase.CursorFactory factory){return SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name),factory);}
    public SQLiteDatabase openOrCreateDatabase(String name,int mode,SQLiteDatabase.CursorFactory factory,DatabaseErrorHandler handler){return SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name).getPath(),factory,handler);}
    public SharedPreferences getSharedPreferences(String name,int mode){return super.getSharedPreferences(prefix+"-"+name,mode);}
    public ComponentName startService(Intent intent){return new ComponentName(this,TaskService.class);}
    public ComponentName startForegroundService(Intent intent){return new ComponentName(this,TaskService.class);}
  }
  Studio studio;Sync peer;int checks;
  final class Workstation implements Sync.Transport {
    JSONArray rows;String revision="fixture-revision",fail="";int requests,merges,resolves;
    Workstation(JSONArray rows){this.rows=copy(rows);}
    public JSONObject request(String path,JSONObject body)throws Exception {
      requests++;if(path.equals(fail))throw new IOException("Synthetic connection interruption");
      if(path.equals("/sync/status"))return obj("online",true,"protocol",1,"active",0,"mainProvider","codex","revision",revision);
      if(path.equals("/sync/poll"))return obj("jobs",arr(),"receipts",arr());
      if(path.equals("/sync/resolve")){
        resolves++;check(peer.running,"conflict selection holds the same synchronization guard");
        boolean blocked=false;try{peer.synchronizeLibrary();}catch(IOException e){blocked=e.getMessage().contains("同步正在进行");}
        check(blocked&&peer.running,"concurrent attempt cannot clear the owner's running state");
        for(JSONObject row:list(rows)){
          JSONObject value=object(row,"value");
          if(row.optString("kind").equals("chapter")&&row.optString("id").equals("chapter-1"))set(value,"title","Phone title");
          if(row.optString("kind").equals("sync-conflict")){set(value,"status","resolved");set(value,"choice",body.optString("choice"));}
        }
        revision="resolved-revision";return obj("ok",true);
      }
      if(path.equals("/sync/merge")){merges++;check(array(body,"baseRows").length()==rows.length(),"full large common baseline reaches merge transport");}
      else if(!path.equals("/sync/snapshot"))throw new AssertionError("Unexpected network operation: "+path);
      int conflicts=0;for(JSONObject row:list(rows))if(row.optString("kind").equals("sync-conflict")&&object(row,"value").optString("status").equals("open"))conflicts++;
      return obj("rows",copy(rows),"images",arr(),"revision",revision,"branches",arr(),"conflicts",conflicts);
    }
  }
  public void onCreate(Bundle args){start();}
  void check(boolean ok,String label){if(!ok)throw new AssertionError(label);checks++;}
  String repeat(char c,int count){char[] chars=new char[count];Arrays.fill(chars,c);return new String(chars);}
  public void onStart(){Bundle result=new Bundle();int code=0;try{
    if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator only");
    IsolatedContext context=new IsolatedContext(getTargetContext());context.getSharedPreferences("computer-sync",0).edit().putBoolean("enabled",false).putString("mode","phone").commit();
    studio=new Studio(context);studio.sync.setForeground(false);
    studio.db.put("book",obj("id","large-book","title","Synthetic large library"));
    studio.db.tx(()->{for(int i=1;i<=118;i++)studio.db.put("chapter",obj("id","chapter-"+i,"bookId","large-book","number",i,"text",repeat('文',11000)+"\ud83c\udf19","images",arr()));});
    studio.db.put("sync-conflict",obj("id","fixture-conflict","recordKind","chapter","recordId","chapter-1","path",arr("title"),"status","open","desktopValue","Desktop title","phoneValue","Phone title"));
    JSONObject baseline=obj("id","library","rows",studio.db.shared(),"revision","fixture-revision");
    studio.db.put("sync-base",baseline);
    int bytes=baseline.toString().getBytes(StandardCharsets.UTF_8).length;
    check(bytes>3*1024*1024,"synthetic baseline exceeds the cursor window");
    boolean oversized=false;try{studio.db.get("sync-base","library");}catch(android.database.sqlite.SQLiteBlobTooBigException e){oversized=true;}
    check(oversized,"legacy fixture reproduces the platform cursor limit");
    File exported=Backup.export(context,studio);int exportedChapters=0;boolean internal=false;
    try(ZipInputStream zip=new ZipInputStream(new FileInputStream(exported))){zip.getNextEntry();JSONObject library=parse(new String(Net.read(zip,16*1024*1024),StandardCharsets.UTF_8));for(JSONObject row:list(array(library,"rows"))){if(row.optString("kind").equals("chapter"))exportedChapters++;if(row.optString("kind").startsWith("sync-base"))internal=true;}}
    check(exportedChapters==118&&!internal,"backup works before migration without reading internal oversized baseline");
    JSONObject migrated=SyncBaseline.read(studio.db);
    check(Core.same(migrated,baseline),"legacy migration preserves every row, Unicode character and revision");
    JSONObject index=studio.db.get("sync-base","library");
    check(index.optString("format").equals(SyncBaseline.FORMAT)&&index.optInt("parts")>1,"legacy giant row is replaced with bounded chunks");
    int largest=0;for(JSONObject part:studio.db.all(SyncBaseline.KIND))largest=Math.max(largest,part.toString().getBytes(StandardCharsets.UTF_8).length);
    check(largest<512*1024,"all chunk rows stay comfortably below the cursor window");
    check(Core.same(SyncBaseline.read(studio.db),baseline),"chunked baseline reads repeatedly without loss");
    check(Sync.equivalent(studio.db.shared(),array(baseline,"rows")),"migration leaves the actual library unchanged");
    Db reopened=new Db(context);check(Core.same(SyncBaseline.read(reopened),baseline),"migrated baseline survives a reopened database");reopened.close();

    Workstation remote=new Workstation(studio.db.shared());peer=new Sync(context,studio,"unused-offline-fixture",remote);
    peer.synchronizeLibrary();
    check(!peer.running&&peer.lastSync>0&&peer.error.isEmpty(),"large sync completes and clears the busy state");
    check(studio.chapters("large-book").size()==118&&array(peer.status(),"conflicts").length()==1,"all chapters and unresolved choices survive synchronization");
    peer.resolve(obj("id","fixture-conflict","choice","phone"));
    check(!peer.running&&remote.resolves==1&&studio.db.get("chapter","chapter-1").optString("title").equals("Phone title"),"phone conflict choice succeeds after large sync");
    check(array(peer.status(),"conflicts").length()==0,"resolved conflict disappears on the phone");
    int merges=remote.merges;peer.prefs.edit().putBoolean("enabled",true).commit();peer.setForeground(true);peer.worker.submit(()->{}).get(30,TimeUnit.SECONDS);peer.setForeground(false);
    check(remote.merges==merges,"unchanged foreground resume does not repeat a large merge");

    JSONObject good=SyncBaseline.read(studio.db);JSONArray safeRows=studio.db.shared();long savedTime=peer.lastSync;int requests=remote.requests;
    studio.db.put(SyncBaseline.KIND,obj("id","library:0","text","corrupt synthetic chunk"));
    boolean rejected=false;try{peer.synchronizeLibrary();}catch(IllegalStateException e){rejected=e.getMessage().contains("校验失败");}
    check(rejected&&!peer.running&&!peer.error.isEmpty(),"pre-network baseline failure always clears running and reports an error");
    check(remote.requests==requests&&peer.lastSync==savedTime&&Sync.equivalent(safeRows,studio.db.shared()),"invalid baseline never falls back to an empty merge or changes the library");
    SyncBaseline.write(studio.db,good);
    for(String phase:new String[]{"/sync/snapshot","/sync/merge","/sync/resolve"}){
      remote.fail=phase;boolean failed=false;
      try{if(phase.equals("/sync/resolve"))peer.resolve(obj("id","fixture-conflict","choice","phone"));else peer.synchronizeLibrary();}catch(IOException e){failed=true;}
      check(failed&&!peer.running&&!peer.error.isEmpty(),"interrupted "+phase+" releases synchronization state");
      check(peer.lastSync==savedTime&&Core.same(good,SyncBaseline.read(studio.db))&&Sync.equivalent(safeRows,studio.db.shared()),"interrupted "+phase+" retains baseline, library and last successful time");
    }
    remote.fail="";peer.synchronizeLibrary();
    check(!peer.running&&peer.error.isEmpty()&&studio.chapters("large-book").size()==118,"retry after failure completes without losing or duplicating chapters");
    JSONObject before=SyncBaseline.read(studio.db);
    try{studio.db.tx(()->{SyncBaseline.write(studio.db,obj("id","library","rows",arr(),"revision","rollback-test"));throw new IllegalStateException("synthetic rollback");});}catch(IllegalStateException expected){}
    check(Core.same(before,SyncBaseline.read(studio.db)),"baseline replacement rolls back atomically with the outer library transaction");
    SyncBaseline.write(studio.db,obj("id","library","rows",arr(),"revision","small"));
    check(studio.db.all(SyncBaseline.KIND).size()==1,"smaller baseline removes obsolete chunks");
    SyncBaseline.write(studio.db,before);
    String prefix="{\"id\":\"library\",\"rows\":[],\"note\":\"";
    JSONObject unicode=parse(prefix+repeat('字',SyncBaseline.CHUNK-prefix.length()-1)+"\ud83c\udf19"+repeat('文',SyncBaseline.CHUNK)+"\"}");
    SyncBaseline.write(studio.db,unicode);check(Core.same(unicode,SyncBaseline.read(studio.db)),"supplementary Unicode at a chunk boundary survives exactly");SyncBaseline.write(studio.db,before);
    check(studio.db.all("job").isEmpty()&&studio.db.all("ledger").isEmpty(),"sync checks never create model jobs or billed requests");
    result.putInt("passed",checks);result.putInt("baselineBytes",bytes);result.putInt("largestChunkBytes",largest);result.putInt("modelRequests",0);result.putString("result","PASS: large baseline migration, conflict choices, retry, atomic persistence, backup and Unicode");
  }catch(Throwable e){code=1;result.putString("result","FAIL: "+clean(e));result.putInt("passedBeforeFailure",checks);}
  finally{if(peer!=null)peer.worker.shutdownNow();if(studio!=null){studio.sync.worker.shutdownNow();studio.db.close();}}
  finish(code,result);}
}
