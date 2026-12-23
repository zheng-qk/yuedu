package cn.zhangjian.studio;

import android.content.Context;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.net.URLEncoder;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

final class Cloud {
  // Public OAuth client identifier, following Pi's MIT-licensed Codex adapter (see NOTICE).
  static final String CLIENT="app_EMoamEEZ73f0CkXaXp7hrann",AUTH="https://auth.openai.com";
  final Context context;final Vault vault;final JSONObject prompts;final JSONArray references;
  interface Streaming {void receive(String url,JSONObject body,Map<String,String> headers,Net.Cancel cancel,Consumer<JSONObject> event)throws Exception;}
  interface ImageTransport {JSONObject post(String url,String body,Map<String,String> headers,Net.Cancel cancel)throws Exception;}
  final ImageTransport imageTransport;
  private final Object refreshLock=new Object();final DeviceAuth auth;final Streaming streaming;
  Cloud(Context c){this(c,Net::sse);}
  Cloud(Context c,Streaming transport){this(c,transport,Net::imageJson);}
  Cloud(Context c,Streaming transport,ImageTransport images){context=c;streaming=transport;imageTransport=images;vault=new Vault(c);try{prompts=parse(asset("prompts.json"));references=BundledReferences.load(c,asset("references.json"));JSONObject seed=parse(asset("bootstrap.json"));if(object(vault.read(),"google").optString("key").isEmpty()&&!seed.optString("key").isEmpty())vault.put("google",seed);}catch(Exception e){throw new IllegalStateException("无法加载应用配置",e);}auth=new DeviceAuth(vault,refreshLock);}
  String asset(String name)throws Exception {try(InputStream in=context.getAssets().open(name)){return new String(Net.read(in,8*1024*1024),StandardCharsets.UTF_8);}}
  // Cache only readiness flags. The credential values remain in the vault.
  private long readinessVersion=-1;
  private boolean googleConfigured,subscriptionConfigured;
  private void refreshReadiness(){
    long version=vault.revision;
    if(readinessVersion==version)return;
    JSONObject data=vault.read(),c=object(data,"google");
    googleConfigured=!c.optString("key").isEmpty()&&!c.optString("project").isEmpty();
    subscriptionConfigured=!object(data,"codex").optString("refresh").isEmpty();
    readinessVersion=version;
  }
  synchronized boolean googleReady(){refreshReadiness();return googleConfigured;}
  synchronized boolean signedIn(){refreshReadiness();return subscriptionConfigured;}
  JSONObject publicAuth(){return set(auth.publicState(),"signedIn",signedIn());}
  JSONObject startAuth()throws Exception {return set(auth.start(),"signedIn",signedIn());}
  void resumeAuth(){auth.resume();}
  void logout(){auth.logout();}
  static String form(String... pairs)throws Exception{List<String> v=new ArrayList<>();for(int i=0;i<pairs.length;i+=2)v.add(URLEncoder.encode(pairs[i],"UTF-8")+"="+URLEncoder.encode(pairs[i+1],"UTF-8"));return String.join("&",v);}
  static JSONObject parseTokens(JSONObject t,String oldRefresh)throws Exception {String access=required(t,"access_token",40000),refresh=t.optString("refresh_token",oldRefresh);if(refresh.isEmpty())throw new IOException("授权缺少续期令牌");String[] parts=access.split("\\.");if(parts.length<2)throw new IOException("授权令牌格式不正确");JSONObject payload=parse(new String(Base64.getUrlDecoder().decode(parts[1]),StandardCharsets.UTF_8));String account=object(payload,"https://api.openai.com/auth").optString("chatgpt_account_id");if(account.isEmpty())throw new IOException("授权缺少 ChatGPT 账户标识");return obj("access",access,"refresh",refresh,"expires",System.currentTimeMillis()+t.optLong("expires_in",3600)*1000,"accountId",account);}
  private JSONObject saveTokens(JSONObject t,String oldRefresh)throws Exception {JSONObject saved=parseTokens(t,oldRefresh);vault.put("codex",saved);return saved;}
  private JSONObject token(boolean force,String rejected,Net.Cancel cancel)throws Exception{synchronized(refreshLock){JSONObject c=object(vault.read(),"codex");if(c.optString("refresh").isEmpty())throw new IOException("请先在设置中完成 GPT 授权");if(!c.optString("access").isEmpty()&&c.optLong("expires")>System.currentTimeMillis()+120000&&(!force||!c.optString("access").equals(rejected)))return c;JSONObject response=Net.json(AUTH+"/oauth/token",form("grant_type","refresh_token","client_id",CLIENT,"refresh_token",c.optString("refresh")),Net.headers("Content-Type","application/x-www-form-urlencoded"),cancel);return saveTokens(response,c.optString("refresh"));}}
  private Map<String,String> codexHeaders(JSONObject t,String session){Map<String,String> h=Net.headers("Authorization","Bearer "+t.optString("access"),"ChatGPT-Account-ID",t.optString("accountId"),"originator","pi","Content-Type","application/json","Accept","text/event-stream","OpenAI-Beta","responses=experimental");if(session!=null)h.put("session-id",session);return h;}
  static final class Result {String text="",stop="",requestId="";JSONArray parts=arr(),output=arr();JSONObject usage;long elapsed;boolean searchedWeb,readWeb;JSONObject json(){return obj("text",text,"usage",usage,"elapsedMs",elapsed,"requestId",requestId);}}
  static void googleEvent(Result result,JSONObject event){
    if(event.has("error"))throw new IllegalStateException(clean(object(event,"error").optString("message","Google 请求失败")));
    if(event.has("usageMetadata"))result.usage=Core.googleUsage(object(event,"usageMetadata"));if(event.has("responseId"))result.requestId=event.optString("responseId");
    for(JSONObject candidate:list(array(event,"candidates"))){
      if(candidate.optInt("index",0)!=0)continue;
      for(JSONObject part:list(array(object(candidate,"content"),"parts"))){result.parts.put(copy(part));if(part.has("text")&&!part.optBoolean("thought"))result.text+=part.optString("text");}
      if(candidate.has("finishReason"))result.stop=candidate.optString("finishReason");
      JSONObject grounding=object(candidate,"groundingMetadata");
      if(array(grounding,"webSearchQueries").length()>0||!object(grounding,"searchEntryPoint").optString("renderedContent").isEmpty()
        ||array(grounding,"groundingSupports").length()>0)result.searchedWeb=true;
      for(JSONObject chunk:list(array(grounding,"groundingChunks")))if(!object(chunk,"web").optString("uri").isEmpty())result.searchedWeb=true;
      for(JSONObject url:list(array(object(candidate,"urlContextMetadata"),"urlMetadata")))if(url.optString("urlRetrievalStatus").equals("URL_RETRIEVAL_STATUS_SUCCESS"))result.readWeb=true;
    }
    if(object(event,"promptFeedback").has("blockReason"))throw new IllegalStateException("Google 拒绝请求："+object(event,"promptFeedback").optString("blockReason"));
  }
  static void gptEvent(Result result,JSONObject event){
    String type=event.optString("type");if(type.equals("response.output_text.delta"))result.text+=event.optString("delta");
    if(type.equals("response.completed")||type.equals("response.done")||type.equals("response.incomplete")){JSONObject response=object(event,"response");result.requestId=response.optString("id");result.output=array(response,"output");JSONObject u=response.optJSONObject("usage");if(u!=null)result.usage=obj("input_tokens",Math.max(0,u.optInt("input_tokens")-object(u,"input_tokens_details").optInt("cached_tokens")),"cache_read_input_tokens",object(u,"input_tokens_details").optInt("cached_tokens"),"output_tokens",u.optInt("output_tokens"));result.stop=type.equals("response.incomplete")?"incomplete":response.optString("status","completed");if(result.text.isEmpty())for(JSONObject item:list(result.output))for(JSONObject part:list(array(item,"content")))if(part.optString("type").equals("output_text"))result.text+=part.optString("text");}
    if(type.equals("error")||type.equals("response.failed"))throw new IllegalStateException(clean(event.optString("message",object(object(event,"response"),"error").optString("message","GPT 请求失败"))));
  }
  Result google(JSONObject body,Net.Cancel cancel,Consumer<Result> onUpdate)throws Exception {
    return google("gemini",body,cancel,onUpdate);
  }
  Result google(String model,JSONObject body,Net.Cancel cancel,Consumer<Result> onUpdate)throws Exception {
    JSONObject credentials=object(vault.read(),"google");String project=required(credentials,"project",150);if(!project.matches("[A-Za-z0-9._:-]+"))throw new IOException("Google 项目 ID 格式不正确");String key=required(credentials,"key",300);
    String url="https://aiplatform.googleapis.com/v1/projects/"+project+"/locations/global/publishers/google/models/gemini-4-"+Core.googleName(model).toLowerCase(Locale.ROOT)+":streamGenerateContent?alt=sse";
    Result result=new Result();long start=System.currentTimeMillis();
    try{streaming.receive(url,body,Net.headers("Content-Type","application/json","x-goog-api-key",key,"Accept","text/event-stream"),cancel,event->{
      googleEvent(result,event);
      result.elapsed=System.currentTimeMillis()-start;onUpdate.accept(result);
    });}finally{result.elapsed=System.currentTimeMillis()-start;onUpdate.accept(result);}
    if(!result.stop.equals("STOP"))throw new IOException(result.stop.equals("MAX_TOKENS")?"达到输出上限，草稿已保留，未作为完整章节收录":"Google 流未正常完成（"+result.stop+"），草稿已保留");if(result.text.trim().isEmpty())throw new IOException("Google 没有返回正文");return result;
  }
  Result gpt(JSONArray input,String system,String session,JSONArray tools,Net.Cancel cancel,Consumer<Result> onUpdate)throws Exception {
    JSONObject body=obj("model",prompts.optString("codexModel","gpt-6.1-sol"),"store",false,"stream",true,"instructions",system,"input",input,"text",obj("verbosity","low"),"include",arr("reasoning.encrypted_content"),"reasoning",obj("effort","medium","summary","auto"),"prompt_cache_key",session,"tool_choice","auto","parallel_tool_calls",false);if(tools.length()>0)set(body,"tools",tools);
    if(body.toString().length()>600000)throw new IOException("GPT 对话上下文过长，请在设置中新建助手会话；书籍与聊天记录会保留");
    JSONObject tokens=token(false,"",cancel);Result result=new Result();long started=System.currentTimeMillis();
    for(int attempt=0;attempt<2;attempt++){final JSONObject t=tokens;try{streaming.receive("https://chatgpt.com/backend-api/codex/responses",body,codexHeaders(t,session),cancel,event->{
      gptEvent(result,event);onUpdate.accept(result);
    });break;}catch(Net.HttpError e){if(e.status!=401||attempt!=0)throw e;tokens=token(true,tokens.optString("access"),cancel);}finally{result.elapsed=System.currentTimeMillis()-started;onUpdate.accept(result);}}
    if(!result.stop.equals("completed"))throw new IOException("GPT 流未完整结束，草稿已保留（"+result.stop+"）");return result;
  }
  InputStream openReference(JSONObject ref)throws IOException{
    String name=ref.optString("name");
    if(!ref.optBoolean("uploaded"))return BundledReferences.open(context,name);
    if(!name.matches(Backup.IMAGE))throw new IOException("参考图文件名无效");
    return new FileInputStream(new File(context.getFilesDir(),"images/"+name));
  }
  JSONObject image(String prompt,JSONArray refs,Net.Cancel cancel)throws Exception {
    JSONArray images=arr();for(JSONObject ref:list(refs)){byte[] data;try(InputStream in=openReference(ref)){data=Net.read(in,12*1024*1024);}images.put(obj("image_url","data:"+ref.optString("mime")+";base64,"+Base64.getEncoder().encodeToString(data)));}
    JSONObject body=obj("model","gpt-image-2","prompt",prompt,"background","opaque");if(images.length()>0)set(body,"images",images);JSONObject token=token(false,"",cancel),result=null;long start=System.currentTimeMillis();
    for(int a=0;a<2;a++){
      Map<String,String> headers=codexHeaders(token,null);headers.put("Accept","application/json");headers.remove("OpenAI-Beta");
      try{result=imageTransport.post("https://chatgpt.com/backend-api/codex/images/"+(images.length()>0?"edits":"generations"),body.toString(),headers,cancel);break;}
      catch(Net.HttpError e){if(e.status!=401||a!=0)throw e;token=token(true,token.optString("access"),cancel);}
    }
    byte[] bytes=ImageOutput.decode(result);String name=id()+"."+CharacterRefs.extension(bytes);
    File dir=new File(context.getFilesDir(),"images");dir.mkdirs();Path temp=new File(dir,name+".new").toPath();
    try{Files.write(temp,bytes);Files.move(temp,new File(dir,name).toPath(),StandardCopyOption.ATOMIC_MOVE);}finally{Files.deleteIfExists(temp);}
    return obj("filename",name,"usage",result.optJSONObject("usage"),"elapsedMs",System.currentTimeMillis()-start,"actualModel",null);
  }
}
