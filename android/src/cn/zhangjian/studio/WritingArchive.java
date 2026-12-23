package cn.zhangjian.studio;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.Pattern;
import java.util.zip.*;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

final class WritingArchive {
  static final int MAX_BLOB=32*1024*1024,MAX_BODY=64*1024*1024;
  static final int PART_SIZE=256*1024;
  private static final Pattern REFUSAL=Pattern.compile("^[#*\\s]*(?:(?:很?抱歉|对不起)[，,。！!\\s]*我?|我)(?:不能|无法)(?:协助|帮你|满足|生成|写作|提供|继续(?:写|生成|创作|这段))|^[#*\\s]*(?:很?抱歉|对不起)[^\\n]{0,160}(?:内容安全|内容政策)");

  static boolean validHash(String hash){return hash.matches("[a-f0-9]{64}");}
  static String digest(byte[] bytes){return Core.sha256(bytes);}
  static boolean has(Db db,String hash,int size){
    if(!validHash(hash)||size<1||size>MAX_BLOB)return false;
    JSONObject first=db.get("request-part",hash+":0");
    return first!=null&&first.optInt("size")==size;
  }
  static void put(Db db,String hash,byte[] bytes)throws Exception{
    if(!validHash(hash)||bytes.length<1||bytes.length>MAX_BLOB||!digest(bytes).equals(hash))throw new IOException("续写请求校验失败");
    if(has(db,hash,bytes.length))return;
    db.tx(()->{
      for(int start=0,index=0;start<bytes.length;start+=PART_SIZE,index++){
        String data=Base64.getEncoder().encodeToString(Arrays.copyOfRange(bytes,start,Math.min(start+PART_SIZE,bytes.length)));
        db.put("request-part",obj("id",hash+":"+index,"size",bytes.length,"data",data));
      }
    });
  }
  static byte[] bytes(Db db,JSONObject request)throws Exception{
    String hash=request.optString("sha256");int size=request.optInt("size");
    if(!has(db,hash,size))throw new IOException("还没有收到完整续写请求");
    ByteArrayOutputStream out=new ByteArrayOutputStream(size);
    for(int offset=0,index=0;offset<size;offset+=PART_SIZE,index++){
      JSONObject part=db.get("request-part",hash+":"+index);
      if(part==null)throw new IOException("续写请求分片不完整");
      byte[] bytes=Base64.getDecoder().decode(part.optString("data"));
      if(bytes.length!=Math.min(PART_SIZE,size-offset))throw new IOException("续写请求分片不完整");
      out.write(bytes);
    }
    byte[] packed=out.toByteArray();
    if(!digest(packed).equals(hash))throw new IOException("续写请求校验失败");
    return packed;
  }
  static JSONObject read(Db db,JSONObject request)throws Exception{
    try(GZIPInputStream in=new GZIPInputStream(new ByteArrayInputStream(bytes(db,request)))){
      return parse(new String(Net.read(in,MAX_BODY),StandardCharsets.UTF_8));
    }
  }
  static JSONObject capture(Db db,JSONObject job,int number,JSONObject body,String input,boolean recovered,String mainline)throws Exception{
    return capture(db,job,number,body,input,recovered,mainline,"");
  }
  static JSONObject capture(Db db,JSONObject job,int number,JSONObject body,String input,boolean recovered,String mainline,String cast)throws Exception{
    String id=job.optString("id");
    JSONObject old=db.get("write-request",id);if(old!=null)return old;
    JSONObject request=obj("id",id,"bookId",job.optString("bookId"),"number",number,"input",input,"model",object(job,"params").optString("model","gemini"),"created",job.optString("created"));
    if(body==null)return db.put("write-request",request);
    byte[] raw=body.toString().getBytes(StandardCharsets.UTF_8);
    if(raw.length>MAX_BODY)throw new IOException("续写请求超过存档上限");
    ByteArrayOutputStream out=new ByteArrayOutputStream();
    try(GZIPOutputStream zip=new GZIPOutputStream(out)){zip.write(raw);}
    byte[] packed=out.toByteArray();String hash=digest(packed);
    put(db,hash,packed);
    set(request,"sha256",hash);set(request,"size",packed.length);
    if(recovered)set(request,"recovered",true);
    if(!mainline.isEmpty())set(request,"mainline",mainline);
    if(!cast.isEmpty())set(request,"cast",cast);
    return db.put("write-request",request);
  }
  private static String visibleText(JSONObject message){
    StringBuilder text=new StringBuilder();
    for(JSONObject part:list(array(message,"parts")))if(!part.optBoolean("thought"))text.append(part.optString("text"));
    return text.toString();
  }
  private static JSONObject recover(Db db,JSONObject chapter,JSONObject job,List<JSONObject> replays)throws Exception{
    if(job==null||!job.optString("type").equals("write")||job.optString("executor").equals("computer"))return null;
    String id=job.optString("id"),model=object(job,"params").optString("model","gemini"),input=object(job,"params").optString("instruction");
    JSONObject saved=db.get("write-request",id);if(saved!=null)return saved;
    if(!Core.isGeminiRecord(model)||input.isEmpty())return null;
    int number=chapter.optInt("number");
    String marker="本章要求："+input+"\n\n"+ChapterOptions.INSTRUCTION;
    for(JSONObject replay:replays){
      if(!replay.optString("bookId").equals(job.optString("bookId"))||!replay.optString("model").equals(model))continue;
      JSONArray messages=array(replay,"messages");
      for(int i=0;i+1<messages.length();i++){
        JSONObject user=messages.optJSONObject(i),reply=messages.optJSONObject(i+1);
        if(user==null||reply==null||!user.optString("role").equals("user")||!reply.optString("role").equals("model"))continue;
        String text=visibleText(user);
        if(!text.contains("请写第 "+number+" 章")||!text.endsWith(marker))continue;
        if(!ChapterOptions.split(visibleText(reply)).optString("text").trim().equals(chapter.optString("text").trim()))continue;
        JSONArray prefix=arr();for(int n=0;n<=i;n++)prefix.put(messages.opt(n));
        JSONObject body=Core.googleBody(replay,obj("mode","write","chapterOptions",true,"messages",prefix));
        return capture(db,job,number,body,input,true,"");
      }
    }
    return null;
  }
  static JSONObject original(Db db,JSONObject chapter)throws Exception{
    String jobId=chapter.optString("jobId");
    if(jobId.isEmpty())return null;
    JSONObject saved=db.get("write-request",jobId);
    return saved!=null?saved:recover(db,chapter,db.get("job",jobId),db.all("replay"));
  }
  static void recoverLocal(Db db)throws Exception{
    List<JSONObject> replays=db.all("replay");
    List<JSONObject> chapters=db.all("chapter");Map<String,JSONObject> byJob=new HashMap<>();
    for(JSONObject c:chapters)byJob.put(c.optString("jobId"),c);
    for(JSONObject job:db.all("job")){
      String bookId=job.optString("bookId"),jobId=job.optString("id");JSONObject params=object(job,"params");
      String input=params.optString("instruction");
      if(!job.optString("type").equals("write")||job.optString("executor").equals("computer")||Studio.pending(job)||input.isEmpty()||!Core.isGeminiRecord(params.optString("model","gemini"))||db.get("book",bookId)==null||db.get("write-request",jobId)!=null)continue;
      JSONObject chapter=byJob.get(jobId);
      if(chapter!=null&&recover(db,chapter,job,replays)!=null)continue;
      int number=chapter!=null?chapter.optInt("number"):(int)chapters.stream().filter(c->bookId.equals(c.optString("bookId"))&&c.optString("created").compareTo(job.optString("created"))<=0).count()+1;
      capture(db,job,number,null,input,true,"");
    }
  }
  static boolean refused(String text){
    String lead=text.trim();lead=lead.substring(0,Math.min(500,lead.length()));
    return REFUSAL.matcher(lead).find();
  }
}
