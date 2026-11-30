package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.os.Build;
import android.os.Bundle;
import java.util.concurrent.*;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Real HTTP/SQLite checks on the dedicated emulator, using only the isolated workstation fixture. */
public final class DeviceAutoSyncChecks extends Instrumentation {
  int checks;
  Studio studio;
  Sync peer;

  public void onCreate(Bundle args){start();}
  void check(boolean condition,String label){if(!condition)throw new AssertionError(label);checks++;}
  void settled()throws Exception {peer.worker.submit(()->{}).get(30,TimeUnit.SECONDS);}
  void pollNow()throws Exception {peer.checked=0;peer.tick();settled();}
  JSONObject control(JSONObject data)throws Exception {return peer.request("/fixture/control",data);}
  int merges()throws Exception {return control(obj()).optInt("merges");}
  void editDesktop(String field,String value)throws Exception {control(obj("action","edit","id","fixture-book","field",field,"value",value));}
  void editPhone(String field,String value){studio.db.put("book",merge(studio.db.get("book","fixture-book"),obj(field,value)));}
  JSONObject desktopBook()throws Exception {
    for(JSONObject row:list(array(peer.request("/sync/snapshot",null),"rows")))
      if(row.optString("kind").equals("book")&&row.optString("id").equals("fixture-book"))return object(row,"value");
    throw new AssertionError("Missing fixture book");
  }

  public void onStart(){
    Bundle result=new Bundle();int code=0;
    try{
      if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator-only checks");
      studio=Studio.get(getTargetContext());studio.sync.setForeground(false);
      studio.db.importAll(arr());studio.initialize();
      studio.sync.prefs.edit().clear().commit();
      peer=new Sync(getTargetContext(),studio,"http://test-host.test-tail.ts.net:3222");
      check(peer.status().optBoolean("autoSync")&&!peer.prefs.contains("enabled"),"fresh install defaults to automatic merging");
      peer.options(obj("mode","phone"));
      check(peer.autoSyncEnabled()&&!peer.prefs.contains("enabled"),"execution mode does not implicitly disable automatic merging");
      studio.api("POST","/api/books",obj("requestId","auto-sync-phone-book","title","Phone-only book"));

      int before=merges();peer.setForeground(true);settled();
      check(studio.books().size()==2&&studio.db.get("chapter","fixture-chapter-1")!=null,"first foreground connection merges without a manual request");
      check(merges()==before+1&&peer.lastSync>0,"first automatic merge commits a common baseline");
      before=merges();peer.setForeground(false);peer.setForeground(true);settled();
      check(merges()==before,"unchanged resume avoids another merge request");

      peer.setForeground(false);editDesktop("style","PC edit while phone is backgrounded");editPhone("premise","Phone pending edit");
      int probes=control(obj()).optInt("probes");before=merges();pollNow();
      check(control(obj()).optInt("probes")==probes&&merges()==before,"background does not probe or merge");
      peer.setForeground(true);settled();
      check(studio.book("fixture-book").optString("style").equals("PC edit while phone is backgrounded")&&desktopBook().optString("premise").equals("Phone pending edit"),"quick resume merges edits on both sides even within the old cooldown");

      peer.options(obj("autoSync",false));peer.options(obj("mode","auto"));
      Sync reopened=new Sync(getTargetContext(),studio,peer.baseUrl);
      check(!reopened.autoSyncEnabled(),"explicit opt-out survives mode changes and a reopened sync engine");
      reopened.worker.shutdown();
      editDesktop("style","PC edit with auto disabled");before=merges();pollNow();
      check(merges()==before&&!studio.book("fixture-book").optString("style").equals("PC edit with auto disabled"),"disabled automatic merging leaves edits pending");
      peer.options(obj("autoSync",true));settled();
      check(studio.book("fixture-book").optString("style").equals("PC edit with auto disabled"),"reenabling immediately reconciles pending edits");

      studio.db.put("job",obj("id","local-hold","type","write","bookId","fixture-book","status","queued","params",obj()));
      editDesktop("style","PC edit during phone task");before=merges();peer.requestCheck();settled();
      check(merges()==before,"automatic merge waits for local work");
      studio.db.remove("job","local-hold");pollNow();
      check(studio.book("fixture-book").optString("style").equals("PC edit during phone task"),"pending automatic merge proceeds when local work finishes");

      control(obj("action","busy","value",true));editDesktop("style","PC edit during PC task");editPhone("premise","Phone edit while PC busy");
      before=merges();peer.requestCheck();settled();
      check(merges()==before,"automatic merge waits for computer work without a rejected merge request");
      control(obj("action","busy","value",false));pollNow();
      check(studio.book("fixture-book").optString("style").equals("PC edit during PC task")&&desktopBook().optString("premise").equals("Phone edit while PC busy"),"automatic merge resumes after computer work finishes");

      control(obj("action","offline"));before=merges();pollNow();
      check(!peer.online&&merges()==before,"unreachable computer keeps local data without attempting merge");
      editDesktop("style","PC edit while disconnected");editPhone("premise","Phone edit while disconnected");
      control(obj("action","online"));pollNow();
      check(studio.book("fixture-book").optString("style").equals("PC edit while disconnected")&&desktopBook().optString("premise").equals("Phone edit while disconnected"),"reconnection automatically merges both sides without a button press");

      // A check queued in the foreground must not start network work after the app is backgrounded.
      CountDownLatch started=new CountDownLatch(1),release=new CountDownLatch(1);
      peer.worker.execute(()->{started.countDown();try{release.await(10,TimeUnit.SECONDS);}catch(InterruptedException e){Thread.currentThread().interrupt();}});
      if(!started.await(5,TimeUnit.SECONDS))throw new AssertionError("Worker did not start");
      probes=control(obj()).optInt("probes");peer.requestCheck();peer.setForeground(false);release.countDown();settled();
      check(control(obj()).optInt("probes")==probes,"queued foreground check becomes inert after backgrounding");

      editDesktop("title","PC conflict title");editPhone("title","Phone conflict title");peer.setForeground(true);settled();
      JSONArray conflicts=array(peer.status(),"conflicts");
      check(conflicts.length()==1&&conflicts.optJSONObject(0).optString("desktopValue").equals("PC conflict title")&&conflicts.optJSONObject(0).optString("phoneValue").equals("Phone conflict title"),"automatic merge preserves both versions of a conflict for review");
      peer.options(obj("autoSync",false));peer.synchronizeLibrary();
      check(!peer.autoSyncEnabled(),"manual merge does not undo an explicit opt-out");
      check(control(obj()).optInt("calls")==0&&studio.db.all("ledger").isEmpty(),"automatic synchronization never starts a model task");
      result.putInt("passed",checks);result.putInt("modelCalls",0);
      result.putString("result","PASS: default auto-merge, resume, reconnect, busy deferral, opt-out, background guard and conflict preservation");
    }catch(Throwable failure){code=1;result.putString("result","FAIL: "+clean(failure));result.putString("exception",failure.getClass().getName());}
    finally{
      // Keep fixture data confined to the emulator even if someone opens the release activity later.
      if(peer!=null){peer.setForeground(false);peer.worker.shutdownNow();}
      if(studio!=null){studio.sync.setForeground(false);studio.sync.prefs.edit().putString("mode","phone").putBoolean("enabled",false).commit();}
    }
    finish(code,result);
  }
}
