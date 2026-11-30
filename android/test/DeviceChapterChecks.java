package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.content.*;
import android.database.DatabaseErrorHandler;
import android.database.sqlite.SQLiteDatabase;
import android.os.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Isolated emulator database and synthetic transports. Never sends model requests. */
public final class DeviceChapterChecks extends Instrumentation {
  static final class IsolatedContext extends ContextWrapper {
    final File root;final String prefix;
    IsolatedContext(Context base){super(base);prefix="chapter-check-"+id();root=base.getDir(prefix,0);}
    public Context getApplicationContext(){return this;}
    public File getFilesDir(){return root;}
    public File getDatabasePath(String name){return new File(root,name);}
    public SQLiteDatabase openOrCreateDatabase(String name,int mode,SQLiteDatabase.CursorFactory factory){return SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name),factory);}
    public SQLiteDatabase openOrCreateDatabase(String name,int mode,SQLiteDatabase.CursorFactory factory,DatabaseErrorHandler handler){return SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name).getPath(),factory,handler);}
    public SharedPreferences getSharedPreferences(String name,int mode){return super.getSharedPreferences(prefix+"-"+name,mode);}
    public ComponentName startService(Intent intent){return new ComponentName(this,TaskService.class);}
    public ComponentName startForegroundService(Intent intent){return new ComponentName(this,TaskService.class);}
  }
  Studio studio;int checks,managerCalls,imageCalls,transientAt;JSONArray imageBodies=arr();String mode="normal",chapterId="chapter",expectedTitle="雨停以后";
  final String pixel="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6GAAAAABJRU5ErkJggg==";
  final String prose="旧标题\n\n两人在窗边喝茶，随后去花园散步，回家后一起做饭。";
  public void onCreate(Bundle args){start();}
  void check(boolean value,String label){if(!value)throw new AssertionError(label);checks++;}
  JSONObject chapter(String id){return obj("id",id,"bookId","book","number",studio.chapters("book").size()+1,"title","旧标题","text",prose,"images",arr(),"created",now());}
  JSONObject job(String id,String chapter,int count){return studio.db.put("job",obj("id",id,"type","images","bookId","book","status","running","created",now(),"params",obj("chapterId",chapter,"count",count,"referenceIds",arr())));}
  public void onStart(){Bundle result=new Bundle();int code=0;try{
    if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator-only checks");
    IsolatedContext context=new IsolatedContext(getTargetContext());
    context.getSharedPreferences("computer-sync",0).edit().putBoolean("enabled",false).putString("mode","phone").commit();
    Cloud provider=new Cloud(context,(url,body,headers,cancel,event)->{
      managerCalls++;check(url.endsWith("/responses"),"only main agent transport requested");
      if(mode.equals("chat")){
        check(body.toString().contains("generate_image"),"chat receives a dedicated image tool");
        event.accept(obj("type","response.completed","response",obj("status","completed","output",arr(obj("type","function_call","name","generate_image","call_id","call-image","arguments",obj("prompt","画一张小镇雨景").toString())))));
        return;
      }
      check(body.toString().contains("submit_image_plan"),"chapter planner receives a typed selection tool");
      JSONObject selection=obj("chapterTitle",managerCalls==1?"# 第 1 章：雨停以后":"重试不应改名","scenes",managerCalls==1?arr(obj("title","窗边喝茶","prompt","两人在窗边喝茶"),obj("title","花园散步","prompt","两人在花园散步")):arr(obj("title","厨房做饭","prompt","两人在厨房做饭")));
      if(mode.equals("invalid")){selection.remove("chapterTitle");}
      if(mode.equals("legacy")){selection=obj("chapterTitle","窗前的时光","scenes",arr());check(body.toString().contains("0 个不同叙事时刻"),"legacy scene plan asks for title only");}
      String arguments=mode.equals("invalid")?"{\"chapterTitle\":}":selection.toString();
      event.accept(obj("type","response.completed","response",obj("status","completed","id","mock-response","output",arr(obj("type","function_call","name","submit_image_plan","call_id","plan","arguments",arguments)),"usage",obj("input_tokens",100,"output_tokens",50))));
    },(url,body,headers,cancel)->{
      imageCalls++;imageBodies.put(body);check(url.endsWith("/images/generations"),"fake image request without references");
      check("application/json".equals(headers.get("Accept"))&&!headers.containsKey("OpenAI-Beta"),"images request JSON independently of the agent's streaming headers");
      if(!mode.equals("chat")){Db reopened=new Db(context);try{JSONObject saved=reopened.get("chapter",chapterId);check(saved.optString("title").equals(expectedTitle)&&saved.optString("text").equals(prose)&&saved.optString("bodyTitle").equals("旧标题"),"title is committed before image transport without changing original prose");}finally{reopened.close();}}
      if(imageCalls>=2&&imageCalls<=5)throw new Net.HttpError(503,"synthetic image interruption");
      if(mode.equals("transient")&&imageCalls==transientAt)throw new Net.HttpError(503,"one temporary failure");
      if(mode.equals("cancel")){cancel.cancel();throw new Net.HttpError(503,"cancelled image");}
      if(mode.equals("chat")&&imageCalls==transientAt)return obj("data",arr(obj("b64_json","YWJj")));
      JSONObject usage=obj("input_tokens",10,"output_tokens",20);
      String payload;
      if(mode.equals("chat"))payload="data: "+obj("type","image_generation.partial_image","b64_json","preview")+"\r\n\r\ndata: "+obj("type","image_generation.completed","b64_json",pixel,"usage",usage)+"\r\n\r\n";
      else payload=obj("data",arr(obj("b64_json",pixel)),"usage",usage).toString();
      return ImageOutput.parseResponse(payload.getBytes(StandardCharsets.UTF_8),200,"application/json","req_fixture");
    });
    provider.vault.put("codex",obj("refresh","synthetic-refresh","access","synthetic-access","expires",System.currentTimeMillis()+86400000L,"accountId","synthetic-account"));
    studio=new Studio(context,provider);studio.sync.setForeground(false);
    studio.db.put("book",obj("id","book","title","测试书","epoch","test-epoch","stage","writing"));studio.db.put("chapter",chapter(chapterId));
    JSONObject j=job("images",chapterId,2);boolean failed=false;try{studio.images(j,new Net.Cancel());}catch(Net.HttpError e){failed=e.status==503;studio.patch("images",obj("status","failed","error","HTTP 503"));}
    check(failed&&managerCalls==1&&imageCalls==5,"title and two scene plans use one agent round before image failure and three automatic retries");
    JSONObject first=studio.db.get("chapter",chapterId);String firstImage=array(first,"images").optJSONObject(0).optString("filename");
    check(array(first,"images").length()==1&&first.optString("title").equals(expectedTitle),"failed second image keeps chapter title and first image");
    JSONObject retried=studio.retry("images",obj("requestId","retry-once"));JSONObject completed=studio.images(retried,new Net.Cancel());studio.patch("images",obj("status","done","result",completed));
    JSONObject after=studio.db.get("chapter",chapterId);
    check(after.optString("title").equals(expectedTitle)&&array(after,"images").length()==2&&array(after,"images").optJSONObject(0).optString("filename").equals(firstImage),"retry keeps established title and successful image");
    check(managerCalls==2&&imageCalls==6,"manual retry generates only one missing image and one scene selection");
    studio.images(studio.db.get("job","images"),new Net.Cancel());check(managerCalls==2&&imageCalls==6,"completed image plan performs no extra calls");
    mode="invalid";chapterId="invalid";JSONObject original=chapter(chapterId);studio.db.put("chapter",original);j=job("invalid-job",chapterId,1);failed=false;int failedPlans=managerCalls;
    try{studio.images(j,new Net.Cancel());}catch(IOException e){failed=e.getMessage().contains("JSON");}
    check(failed&&managerCalls==failedPlans+4&&imageCalls==6&&studio.db.get("chapter",chapterId).toString().equals(original.toString()),"invalid plan JSON retries at most three times and leaves chapter unchanged");
    mode="legacy";chapterId="legacy";expectedTitle="窗前的时光";studio.db.put("chapter",chapter(chapterId));j=job("legacy-job",chapterId,1);
    j=studio.patch("legacy-job",obj("imagePlan",obj("total",1,"referenceNames",arr(),"scenes",arr(obj("index",0,"title","保留画面","scenePrompt","原提示词","prompt","原提示词")))));
    studio.images(j,new Net.Cancel());check(studio.db.get("chapter",chapterId).optString("title").equals(expectedTitle)&&array(studio.db.get("chapter",chapterId),"images").optJSONObject(0).optString("prompt").equals("原提示词"),"legacy plan gets its missing title and retains chosen scene");
    mode="transient";chapterId="auto-retry";studio.db.put("chapter",merge(chapter(chapterId),obj("title",expectedTitle,"bodyTitle","旧标题","titleSource","agent")));int beforeImages=imageCalls,beforeManagers=managerCalls;transientAt=imageCalls+2;
    j=job("auto-retry-job",chapterId,2);j=studio.patch("auto-retry-job",obj("imagePlan",obj("total",2,"referenceNames",arr(),"scenes",arr(obj("index",0,"title","第一张","scenePrompt","第一张提示词","prompt","第一张提示词"),obj("index",1,"title","第二张","scenePrompt","第二张提示词","prompt","第二张提示词")))));
    JSONObject automaticallyCompleted=studio.images(j,new Net.Cancel());
    check(imageCalls==beforeImages+3&&managerCalls==beforeManagers&&array(automaticallyCompleted,"images").length()==2,"native second image retries once without regenerating the first or reselecting scenes");
    check(imageBodies.optString(beforeImages+1).equals(imageBodies.optString(beforeImages+2)),"native automatic retry submits the exact same image request");
    check(array(studio.db.get("chapter",chapterId),"images").length()==2,"automatic retry persists exactly two successful images");
    studio.images(studio.db.get("job","auto-retry-job"),new Net.Cancel());check(imageCalls==beforeImages+3,"completed automatic retry cannot regenerate saved images");
    mode="cancel";chapterId="cancelled-image";studio.db.put("chapter",merge(chapter(chapterId),obj("title",expectedTitle,"bodyTitle","旧标题","titleSource","agent")));j=job("cancelled-image-job",chapterId,1);j=studio.patch("cancelled-image-job",obj("imagePlan",obj("total",1,"referenceNames",arr(),"scenes",arr(obj("index",0,"title","取消测试","scenePrompt","取消测试","prompt","取消测试")))));int cancellationStart=imageCalls;boolean cancelled=false;
    try{studio.images(j,new Net.Cancel());}catch(Net.HttpError expected){cancelled=true;}
    check(cancelled&&imageCalls==cancellationStart+1&&array(studio.db.get("chapter",chapterId),"images").length()==0,"cancelled image request is never automatically retried");
    mode="chat";transientAt=imageCalls+1;int chatManager=managerCalls;
    JSONObject chatJob=studio.db.put("job",obj("id","test-chat","type","chat","status","running","params",obj("message","请画一张雨景")));
    JSONObject reply=studio.chat(chatJob,new Net.Cancel());
    JSONObject savedPicture=array(studio.db.get("chat","image-test-chat"),"images").optJSONObject(0);
    check(reply.optString("text").contains("已生成并保存")&&managerCalls==chatManager+1&&imageCalls==transientAt+1,"chat terminates after a validated image is saved, without another agent round");
    check(savedPicture!=null&&new File(context.getFilesDir(),"images/"+savedPicture.optString("filename")).isFile(),"chat image has a persisted file for display and sync");
    try{ImageOutput.parseResponse("<html>private text</html>".getBytes(StandardCharsets.UTF_8),200,"text/html","req_fixture");throw new AssertionError("HTML should fail");}
    catch(IOException e){check(e.getMessage().contains("返回网页")&&e.getMessage().contains("HTTP 200")&&e.getMessage().contains("req_fixture")&&!e.getMessage().contains("private text")&&!ImageOutput.retryable(e),"HTML failure retains diagnostic metadata only and stops retries");}
    try{ImageOutput.parseResponse("data: {\"type\":\"image_generation.partial_image\"}\n\n".getBytes(StandardCharsets.UTF_8),200,"text/event-stream",null);throw new AssertionError("partial stream should fail");}
    catch(IOException e){check(e.getMessage().contains("未收到最终图片")&&ImageOutput.retryable(e),"preview-only stream never becomes a completed image");}
    result.putInt("passed",checks);result.putInt("modelRequests",0);result.putString("result","PASS: typed image plans, chapter title, retries, cancellation, and saved chat images");
  }catch(Throwable error){code=1;result.putString("result","FAIL: "+clean(error));}finally{if(studio!=null){studio.sync.setForeground(false);studio.db.close();}}
  finish(code,result);}
}
