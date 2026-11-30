package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.os.Bundle;
import java.io.*;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Separate, signed test APK. Never included in the release app and never calls a model. */
public final class DeviceChecks extends Instrumentation {
  Bundle arguments;int count;
  public void onCreate(Bundle args){arguments=args;start();}
  void check(boolean value,String label){if(!value)throw new AssertionError(label);count++;}
  public void onStart(){Bundle result=new Bundle();try{
    Studio s=Studio.get(getTargetContext());JSONObject input=obj("requestId","instrumentation-idempotent","title","Offline Device Test");JSONObject b=(JSONObject)s.api("POST","/api/books",input),again=(JSONObject)s.api("POST","/api/books",input);String bookId=b.optString("id");check(bookId.equals(again.optString("id")),"create is idempotent");
    s.api("POST","/api/books/"+bookId+"/stage",obj("stage","writing"));JSONObject c1=(JSONObject)s.api("POST","/api/books/"+bookId+"/import",obj("title","Chapter one","text","First confirmed event."));s.api("POST","/api/books/"+bookId+"/import",obj("title","Chapter two","text","Future event excluded from branch."));JSONObject branch=(JSONObject)s.api("POST","/api/books/"+bookId+"/fork",obj("chapterId",c1.optString("id"),"title","Device branch","requestId","instrumentation-fork"));check(s.chapters(branch.optString("id")).size()==1,"fork cuts at selected chapter");check(s.chapters(bookId).size()==2,"fork leaves original intact");
    JSONObject memory=s.memory(),edit=merge(memory,obj("baseVersion",memory.optInt("version")));JSONObject saved=(JSONObject)s.api("POST","/api/memory/save",edit);check(saved.optInt("version")==memory.optInt("version")+1,"memory version increments");boolean rejected=false;try{s.api("POST","/api/memory/save",edit);}catch(Exception expected){rejected=true;}check(rejected,"stale memory edit rejected");
    Db reopened=new Db(getTargetContext());check(reopened.get("book",bookId)!=null,"SQLite persists through reopening");reopened.close();
    JSONObject job=obj("id","instrumentation-interrupted","type","write","status","running","params",obj("model","gemini","bookId",bookId),"bookId",bookId,"created",now(),"partial","saved partial","queueSequence",1);s.db.put("job",job);Studio restarted=new Studio(getTargetContext());JSONObject interrupted=restarted.db.get("job","instrumentation-interrupted");check(interrupted.optString("status").equals("interrupted")&&interrupted.optString("partial").equals("saved partial"),"interruption retains draft without calling model");check(restarted.db.all("ledger").isEmpty(),"offline checks made no billable calls");
    File backup=Backup.export(getTargetContext(),s);check(backup.isFile()&&backup.length()>0,"backup exports atomically");s.api("POST","/api/books/"+bookId+"/rename",obj("title","Changed after backup"));try(InputStream in=new FileInputStream(backup)){Backup.restore(getTargetContext(),s,in);}check(s.book(bookId).optString("title").equals("Offline Device Test"),"native backup round trip restores data");check(s.cloud.googleReady(),"Google seed stored via Android Keystore");check(!s.cloud.signedIn(),"no desktop GPT credential copied");
    String fixture=arguments==null?"":arguments.getString("library","");if(!fixture.isEmpty()){try(InputStream in=new FileInputStream(fixture)){Backup.restore(getTargetContext(),s,in);}int images=0;for(JSONObject c:s.db.all("chapter"))images+=array(c,"images").length();check(s.books().size()>0&&s.db.all("chapter").size()>0,"real desktop library imports");result.putInt("importedBooks",s.books().size());result.putInt("importedChapters",s.db.all("chapter").size());result.putInt("importedImages",images);}
    result.putInt("passed",count);result.putString("result","PASS; no model requests were made");finish(0,result);
  }catch(Throwable failure){result.putString("result","FAIL: "+clean(failure));result.putString("exception",failure.getClass().getName());finish(1,result);}}
}
