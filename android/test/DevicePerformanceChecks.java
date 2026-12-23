package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.content.*;
import android.database.DatabaseErrorHandler;
import android.database.sqlite.SQLiteDatabase;
import android.os.*;
import java.io.File;
import java.util.Arrays;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Uses an isolated synthetic library. No phone data, model or workstation access. */
public final class DevicePerformanceChecks extends Instrumentation {
  static final class IsolatedContext extends ContextWrapper {
    final File root;
    final String prefix="perf-check-"+id();
    IsolatedContext(Context base){super(base);root=base.getDir(prefix,0);}
    public Context getApplicationContext(){return this;}
    public File getFilesDir(){return root;}
    public File getDatabasePath(String name){return new File(root,name);}
    public SQLiteDatabase openOrCreateDatabase(String name,int mode,SQLiteDatabase.CursorFactory factory){return SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name),factory);}
    public SQLiteDatabase openOrCreateDatabase(String name,int mode,SQLiteDatabase.CursorFactory factory,DatabaseErrorHandler handler){return SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name).getPath(),factory,handler);}
    public SharedPreferences getSharedPreferences(String name,int mode){return super.getSharedPreferences(prefix+"-"+name,mode);}
  }
  public void onCreate(Bundle args){start();}
  static void check(boolean ok,String label){if(!ok)throw new AssertionError(label);}
  public void onStart(){
    Bundle result=new Bundle();int code=0;Studio studio=null;
    try{
      if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator only");
      studio=new Studio(new IsolatedContext(getTargetContext()));
      Db db=studio.db;
      char[] chars=new char[7700];Arrays.fill(chars,'文');String prose=new String(chars);
      db.tx(()->{
        for(int i=0;i<13;i++)db.put("book",obj("id","b"+i,"title","测试书"+i));
        for(int i=0;i<355;i++)db.put("chapter",obj("id","c"+i,"bookId","b"+(i%13),"number",i/13+1,"text",prose,"images",arr()));
        for(int i=0;i<1573;i++)db.put("ledger",obj("id","l"+i,"model","subscription","cost",obj("basis","subscription","usd",1)));
        for(int i=0;i<123;i++)db.put("job",obj("id","j"+i,"type","write","status","done","partial",prose));
        for(int i=0;i<42;i++)db.put("sync-conflict",obj("id","s"+i,"status","resolved","desktopValue",prose,"phoneValue",prose));
      });
      long[] elapsed=new long[4];
      for(int i=0;i<elapsed.length;i++){
        long start=SystemClock.elapsedRealtime();
        JSONObject state=studio.state();
        check(state.toString().length()>100,"empty state");
        elapsed[i]=SystemClock.elapsedRealtime()-start;
        check(array(state,"books").length()==13&&array(state,"jobs").length()==40,"invalid book or job count");
        check(object(state,"totals").optInt("subscription")==1573&&array(state,"ledger").length()==120,"invalid totals");
        check(list(array(state,"books")).stream().mapToInt(b->b.optInt("chapterCount")).sum()==355,"missing chapters");
      }
      result.putString("stateMs",Arrays.toString(elapsed));
      long open=SystemClock.elapsedRealtime();
      for(int i=0;i<13;i++){
        int n=0;
        for(JSONObject c:studio.chapters("b"+i))check(c.optInt("number")==++n&&("b"+i).equals(c.optString("bookId")),"incorrect navigation");
        check(n==(i<4?28:27),"missing indexed chapters");
      }
      result.putLong("read13BooksMs",SystemClock.elapsedRealtime()-open);
      String revision=studio.uiRevision();
      long start=SystemClock.elapsedRealtime();
      for(int i=0;i<100;i++){
        check(!studio.hasLocalWork()&&!studio.sync.hasRemotePending(),"phantom pending task");
        check(revision.equals(studio.uiRevision()),"idle state changed");
      }
      result.putLong("idle100Ms",SystemClock.elapsedRealtime()-start);
      db.put("job",obj("id","active","status","queued"));
      check(studio.hasLocalWork()&&!revision.equals(studio.uiRevision()),"queued job invisible");
      db.put("job",obj("id","active","status","running","executor","computer"));
      check(!studio.hasLocalWork()&&studio.sync.hasRemotePending(),"handoff missed");
      db.remove("job","active");
      db.put("remote-request",obj("id","orphan","status","uncertain"));
      check(studio.sync.hasRemotePending(),"uncertain receipt missed");
      db.remove("remote-request","orphan");
      check(!studio.hasWork()&&!studio.sync.hasRemotePending(),"orphan did not clear");
      try{
        db.tx(()->{db.put("job",obj("id","abort","status","running"));throw new IllegalArgumentException("rollback");});
        throw new AssertionError("transaction did not abort");
      }catch(IllegalArgumentException expected){}
      check(!studio.hasWork(),"stale work after rollback");
      db.remove("chapter","c0");db.remove("ledger","l0");
      check(studio.chapters("b0").size()==27,"stale navigation");
      JSONObject after=studio.state();
      check(list(array(after,"books")).stream().mapToInt(b->b.optInt("chapterCount")).sum()==354,"stale shelf");
      check(object(after,"totals").optInt("subscription")==1572,"stale ledger totals");
      db.importAll(arr(obj("kind","book","value",obj("id","imported"))));
      check(studio.books().size()==1&&!studio.hasWork(),"stale import");
      studio.sync.remoteRevision="a";
      SyncBaseline.write(db,obj("id","library","revision","a","rows",db.shared()));
      check(!studio.sync.libraryChanged()&&!studio.sync.libraryChanged(),"unchanged baseline");
      studio.sync.remoteRevision="b";
      check(studio.sync.libraryChanged(),"PC change missed");
      studio.sync.remoteRevision="a";
      db.put("book",obj("id","imported","title","edited"));
      check(studio.sync.libraryChanged(),"local change missed");
      result.putString("result","PASS");
    }catch(Throwable error){code=1;result.putString("result","FAIL: "+clean(error));}
    finally{if(studio!=null)studio.db.close();}
    finish(code,result);
  }
}
