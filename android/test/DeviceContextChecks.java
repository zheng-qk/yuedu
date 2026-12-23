package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.content.*;
import android.database.DatabaseErrorHandler;
import android.database.sqlite.SQLiteDatabase;
import android.os.*;
import java.io.*;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Isolated SQLite and injected Google transport; never uses a real model. */
public final class DeviceContextChecks extends Instrumentation {
  static final class IsolatedContext extends ContextWrapper {
    final File root;final String prefix;
    IsolatedContext(Context base){super(base);prefix="context-check-"+id();root=base.getDir(prefix,0);}
    public Context getApplicationContext(){return this;}
    public File getFilesDir(){return root;}
    public File getDatabasePath(String name){return new File(root,name);}
    public SQLiteDatabase openOrCreateDatabase(String name,int mode,SQLiteDatabase.CursorFactory factory){return SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name),factory);}
    public SQLiteDatabase openOrCreateDatabase(String name,int mode,SQLiteDatabase.CursorFactory factory,DatabaseErrorHandler handler){return SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name).getPath(),factory,handler);}
    public SharedPreferences getSharedPreferences(String name,int mode){return super.getSharedPreferences(prefix+"-"+name,mode);}
    public ComponentName startService(Intent intent){return new ComponentName(this,TaskService.class);}
    public ComponentName startForegroundService(Intent intent){return new ComponentName(this,TaskService.class);}
  }
  Studio studio;int checks,calls;boolean reject,research,usedWeb;JSONArray original;int largestBody;
  public void onCreate(Bundle args){start();}
  void check(boolean ok,String label){if(!ok)throw new AssertionError(label);checks++;}
  String repeat(char c,int count){char[] chars=new char[count];Arrays.fill(chars,c);return new String(chars);}
  JSONObject job(String id,String book,String type){return studio.db.put("job",obj("id",id,"bookId",book,"type",type,"status","running","created",now(),"params",obj("bookId",book,"model","gemini","instruction","继续写作","message","继续构思","illustrate",false)));}
  void chapterVersions()throws Exception{
    IsolatedContext context=new IsolatedContext(getTargetContext());
    List<JSONObject> bodies=new ArrayList<>();List<String> endpoints=new ArrayList<>();
    Cloud provider=new Cloud(context,(url,body,headers,cancel,event)->{
      endpoints.add(url);bodies.add(copy(body));
      String text="测试章标题\n\n正文版本 "+bodies.size()+"。";
      event.accept(obj("candidates",arr(obj("index",0,"content",obj("role","model","parts",arr(obj("text",text))),"finishReason","STOP")),"usageMetadata",obj("promptTokenCount",20,"candidatesTokenCount",5)));
    });
    provider.vault.put("google",obj("project","synthetic-project","key","synthetic-key"));
    Studio phone=new Studio(context,provider);
    try{
      String bookId=phone.createBook(obj("title","版本测试")).optString("id"),route="/api/books/"+bookId;
      phone.api("POST",route+"/stage",obj("stage","writing"));
      JSONObject first=phone.db.put("job",obj("id","initial","bookId",bookId,"type","write","created",now(),"params",obj("bookId",bookId,"model","gemini","instruction","旧要求")));
      String chapterId=phone.write(first,new Net.Cancel()).optString("chapterId");
      JSONObject rewrite=phone.db.put("job",obj("id","alternate","bookId",bookId,"type","rewrite","created",now(),"params",obj("bookId",bookId,"model","gemini-helium","thinkingLevel","XHIGH","chapterId",chapterId)));
      String versionId=phone.rewrite(rewrite,new Net.Cancel()).optString("versionId");
      JSONObject expected=copy(bodies.get(0));
      set(object(object(expected,"generationConfig"),"thinkingConfig"),"thinkingLevel","XHIGH");
      check(endpoints.get(1).contains("gemini-helium:streamGenerateContent")&&Core.same(expected,bodies.get(1)),"Helium rewrite changes only thinking level");
      check(Core.same(bodies.get(0),WritingArchive.read(phone.db,phone.db.get("write-request","initial"))),"original request preserved");
      check(phone.chapters(bookId).size()==1&&phone.chapters(bookId).get(0).optString("text").contains("正文版本 1"),"native rewrite preserves the original and chapter number");
      phone.api("POST",route+"/mainline",obj("chapterId",chapterId,"versionId",versionId));
      JSONObject second=phone.db.put("job",obj("id","next","bookId",bookId,"type","write","created",now(),"params",obj("bookId",bookId,"model","gemini-hydrogen","instruction","用主线续写")));
      phone.write(second,new Net.Cancel());
      String raw=bodies.get(2).toString();
      check(endpoints.get(2).contains("gemini-4-hydrogen:streamGenerateContent")&&raw.contains("正文版本 2")&&!raw.contains("正文版本 1"),"native Hydrogen receives selected mainline only");
      JSONObject saved=phone.db.get("write-request","next");
      check(WritingArchive.validHash(saved.optString("mainline"))&&Core.same(bodies.get(2),WritingArchive.read(phone.db,saved)),"native archives the exact continuation body and selected lineage");
      File backup=Backup.export(context,phone);
      try(FileInputStream in=new FileInputStream(backup)){Backup.restore(context,phone,in);}
      check(Core.versionId(phone.db.get("chapter",chapterId)).equals(versionId)&&Core.same(bodies.get(2),WritingArchive.read(phone.db,phone.db.get("write-request","next"))),"backup restores request bytes and selected version");
      phone.api("POST",route+"/mainline",obj("chapterId",chapterId,"versionId",""));
      check(Core.effectiveChapter(phone.db.get("chapter",chapterId)).optString("text").contains("正文版本 1")&&phone.db.get("chapter-version",versionId)!=null,"reverting restores original input and retains the rewrite");
    }finally{phone.sync.setForeground(false);phone.db.close();}
  }
  public void onStart(){Bundle result=new Bundle();int code=0;try{
    if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator only");
    IsolatedContext context=new IsolatedContext(getTargetContext());context.getSharedPreferences("computer-sync",0).edit().putBoolean("enabled",false).putString("mode","phone").commit();
    original=arr(obj("role","user","parts",arr(obj("text",repeat('前',320000)))),obj("role","model","parts",arr(obj("text","已确认的故事","thoughtSignature",repeat('s',480000)))));
    Cloud provider=new Cloud(context,(url,body,headers,cancel,event)->{
      calls++;largestBody=Math.max(largestBody,body.toString().length());
      check(url.contains("gemini-4-argon:streamGenerateContent"),"native writer uses the expected Google route");
      check(body.toString().length()>700000,"fixture exceeds the former character cap");
      JSONArray contents=array(body,"contents");check(Core.same(contents.getJSONObject(0),original.getJSONObject(0))&&Core.same(contents.getJSONObject(1),original.getJSONObject(1)),"all original text and opaque signatures reach transport intact");
      check(object(body,"generationConfig").optInt("maxOutputTokens")==32768,"context fix leaves output budget unchanged");
      boolean writing=array(object(body,"systemInstruction"),"parts").optJSONObject(0).optString("text").contains(ChapterOptions.INSTRUCTION);
      check(object(object(body,"generationConfig"),"thinkingConfig").optString("thinkingLevel").equals(writing?"MEDIUM":"HIGH"),"Argon uses the requested thinking level for this phase");
      check(body.has("tools")==research,"only the opted-in planning request includes web tools");
      if(research)check(Core.same(array(body,"tools"),arr(obj("googleSearch",obj()),obj("urlContext",obj()))),"native request declares search and URL context");
      if(usedWeb){
        event.accept(obj("candidates",arr(obj("groundingMetadata",obj("webSearchQueries",arr("example"))))));
        event.accept(obj("candidates",arr(obj("urlContextMetadata",obj("urlMetadata",arr(obj("urlRetrievalStatus","URL_RETRIEVAL_STATUS_SUCCESS")))))));
      }
      check(!body.toString().contains("测试网页事实"),"research output is never fed back to the provider");
      if(reject)throw new Net.HttpError(400,"input token count exceeds supported limit (synthetic)");
      String text=usedWeb?"测试网页事实":"新一章\n\n新的正文。"+(writing?"\n\n<next_chapter_options>\n"+obj("options",arr(obj("title","来信","text","从旧友来信写起，两人一起商量回复。"),obj("title","散步","text","从雨后的散步写起，在街角发现新开的店。")))+"\n</next_chapter_options>":"");
      event.accept(obj("responseId","synthetic-response","candidates",arr(obj("index",0,"content",obj("role","model","parts",arr(obj("text",text,"thoughtSignature","NEW_SIGNATURE"))),"finishReason","STOP")),"usageMetadata",obj("promptTokenCount",320000,"candidatesTokenCount",10,"totalTokenCount",320010)));
    });
    provider.vault.put("google",obj("project","synthetic-project","key","synthetic-key"));studio=new Studio(context,provider);studio.sync.setForeground(false);
    for(String type:new String[]{"write","plan"}){
      JSONObject book=obj("id",type,"title","长上下文测试","stage",type.equals("write")?"writing":"planning","epoch","fixture");studio.db.put("book",book);
      JSONObject replay=Core.replay(book,studio.memory(),provider.prompts.optString("writer"));set(replay,"messages",copy(original));studio.db.put("replay",replay);
      int before=calls;studio.write(job(type+"-job",type,type),new Net.Cancel());JSONObject saved=studio.db.get("replay",replay.optString("id"));JSONArray messages=array(saved,"messages");
      check(calls==before+1,"large "+type+" submits only once");
      check(messages.length()==4&&Core.same(messages.getJSONObject(0),original.getJSONObject(0))&&Core.same(messages.getJSONObject(1),original.getJSONObject(1)),"large "+type+" preserves history and appends its reply");
      check(studio.book(type).optString("epoch").equals("fixture"),"large "+type+" does not reset context");
      JSONObject record=(type.equals("write")?studio.chapters(type):studio.planning(type)).get(0);check(object(record,"usage").optInt("prompt_tokens")==320000,"usage remains provider token count instead of JSON characters");
      if(type.equals("write")){check(array(record,"nextOptions").length()==2&&record.optString("text").equals("新一章\n\n新的正文。"),"native writing saves two candidate plots separately from prose in the same call");check(array(messages.optJSONObject(messages.length()-1),"parts").optJSONObject(0).optString("text").contains("<next_chapter_options>"),"native replay retains the full signed reply including suggestions");}
    }
    reject=true;JSONObject replayBefore=studio.db.get("replay","write:fixture:gemini"),memoryBefore=studio.memory();boolean rejected=false;
    try{studio.write(job("rejected-job","write","write"),new Net.Cancel());}catch(Net.HttpError e){rejected=e.status==400&&e.getMessage().contains("input token count");}
    check(rejected,"actual provider rejection is surfaced");check(calls==3,"provider rejection is not retried automatically");
    check(Core.same(replayBefore,studio.db.get("replay","write:fixture:gemini")),"rejected input leaves full replay intact");
    check(Core.same(memoryBefore,studio.memory())&&studio.chapters("write").size()==1,"rejected input does not compact memory or create a chapter");
    boolean failedLedger=false;for(JSONObject row:studio.db.all("ledger"))if(row.optString("jobId").equals("rejected-job"))failedLedger=row.optString("status").equals("failed");check(failedLedger,"provider failure remains in request history");
    reject=false;research=true;usedWeb=true;
    JSONObject beforeWeb=studio.db.get("replay","plan:fixture:gemini"),webJob=job("research-job","plan","plan");
    set(object(webJob,"params"),"webResearch",true);studio.db.put("job",webJob);
    JSONObject webResult=studio.write(webJob,new Net.Cancel());
    JSONObject round=studio.db.get("planning",webResult.optString("planningId"));
    check(Core.same(object(round,"webResearch"),obj("searched",true,"read",true)),"research status survives separate chunks");
    check(round.optString("assistant").equals("测试网页事实"),"research result appears in planning history");
    check(Core.same(beforeWeb,studio.db.get("replay","plan:fixture:gemini")),"research keeps signed replay untouched");
    check(studio.db.get("job","research-job").optString("partial").isEmpty(),"completed research uses the planning record for display");
    usedWeb=false;
    JSONObject ordinary=job("after-research","plan","plan");
    set(object(ordinary,"params"),"webResearch",true);studio.db.put("job",ordinary);
    JSONObject ordinaryResult=studio.write(ordinary,new Net.Cancel());
    check(!studio.db.get("planning",ordinaryResult.optString("planningId")).has("webResearch"),"unused tools do not mark an ordinary turn as grounded");
    check(array(studio.db.get("replay","plan:fixture:gemini"),"messages").length()==array(beforeWeb,"messages").length()+2,"an ordinary reply can be replayed even with web tools enabled");
    chapterVersions();
    result.putInt("passed",checks);result.putInt("fixtureRequests",calls);result.putInt("modelRequests",0);result.putInt("largestRequestCharacters",largestBody);result.putString("result","PASS: native online planning, signed replay isolation, large context and provider rejection");
  }catch(Throwable e){code=1;result.putString("result","FAIL: "+clean(e));result.putInt("passedBeforeFailure",checks);}
  finally{if(studio!=null){studio.sync.setForeground(false);studio.db.close();}}
  finish(code,result);}
}
