package cn.zhangjian.studio;

import android.graphics.BitmapFactory;
import java.io.IOException;
import java.io.StringReader;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Locale;
import org.json.JSONObject;
import static cn.zhangjian.studio.Json.*;

final class ImageOutput {
  static final int RETRIES=3;
  static final int MAX_RESPONSE=80*1024*1024;
  static final class Invalid extends IOException { Invalid(String message){super(message);} }

  static JSONObject parseResponse(byte[] body,int status,String contentType,String requestId)throws IOException{
    String mime=contentType==null?"":contentType.split(";",2)[0].trim().toLowerCase(Locale.ROOT);
    String metadata="（HTTP "+status+" · "+(mime.matches("[\\w.+-]+/[\\w.+-]+")?mime:"类型未知")+" · "+body.length+" 字节";
    if(requestId!=null&&requestId.matches("[\\w-]{6,128}"))metadata+=" · 请求 ID "+requestId;
    metadata+="）";
    String text=new String(body,StandardCharsets.UTF_8);
    if(text.startsWith("\uFEFF"))text=text.substring(1);
    text=text.trim();
    if(text.isEmpty())throw new Invalid("订阅生图接口返回空响应"+metadata);
    if(text.startsWith("<"))throw new IOException("订阅生图接口返回网页"+metadata);
    if(text.startsWith("{")){
      try{return parse(text);}catch(IllegalArgumentException e){throw new Invalid("订阅生图接口响应不是有效的 JSON"+metadata);}
    }
    if(mime.equals("text/event-stream")||text.startsWith("data:")||text.startsWith("event:")||text.startsWith(":")){
      JSONObject[] result={null};
      try{
        Net.parseSse(new StringReader(text),data->{
          if(result[0]!=null||data.equals("[DONE]"))return;
          JSONObject event=parse(data);String type=event.optString("type");
          if(type.equals("error")||event.has("error")&&!event.isNull("error")){
            Object error=event.opt("error");
            result[0]=obj("error",error==null||error==JSONObject.NULL?obj("code",event.optString("code","stream_error")):error);
          }else if(type.equals("image_generation.completed")||type.equals("image_edit.completed")){
            result[0]=obj("data",arr(obj("b64_json",event.opt("b64_json"))),"usage",event.optJSONObject("usage"));
          }
        },MAX_RESPONSE);
      }catch(IllegalArgumentException e){throw new Invalid("订阅生图返回了无效的流式事件"+metadata);}
      if(result[0]==null)throw new Invalid("订阅生图流已结束，未收到最终图片"+metadata);
      return result[0];
    }
    throw new Invalid("订阅生图接口返回无法识别的响应"+metadata);
  }

  static boolean retryable(Exception error){
    String message=clean(error).toLowerCase(Locale.ROOT);
    if(message.matches("(?s).*(moderation_blocked|safety_violations|rejected by the safety system|内容审核).*"))return false;
    if(error instanceof Net.HttpError){int status=((Net.HttpError)error).status;return status==408||status==425||status==429||status>=500&&status<=599;}
    return error instanceof Invalid||error instanceof SocketTimeoutException||error instanceof SocketException||error instanceof java.io.EOFException;
  }

  static byte[] decode(JSONObject result)throws IOException{
    if(result==null)throw new Invalid("未收到生图结果");
    if(result.has("error")&&!result.isNull("error"))throw new IOException("订阅生图返回错误："+clean(result.optString("error")));
    JSONObject item=array(result,"data").optJSONObject(0);
    byte[] bytes;
    try{bytes=Base64.getDecoder().decode(item==null?"":item.optString("b64_json"));}
    catch(IllegalArgumentException e){throw new Invalid("订阅生图返回的图片数据不是有效 Base64");}
    String ext;
    try{ext=CharacterRefs.extension(bytes);}catch(IOException e){throw new Invalid("订阅生图未返回有效图片");}
    int end=bytes.length;
    boolean complete;
    if(ext.equals("png"))complete=end>=45&&bytes[end-8]=='I'&&bytes[end-7]=='E'&&bytes[end-6]=='N'&&bytes[end-5]=='D';
    else if(ext.equals("jpg"))complete=(bytes[end-2]&255)==255&&(bytes[end-1]&255)==217;
    else complete=java.nio.ByteBuffer.wrap(bytes,4,4).order(java.nio.ByteOrder.LITTLE_ENDIAN).getInt()+8L==end;
    BitmapFactory.Options bounds=new BitmapFactory.Options();bounds.inJustDecodeBounds=true;
    if(complete)BitmapFactory.decodeByteArray(bytes,0,end,bounds);
    if(!complete||bounds.outWidth<1||bounds.outHeight<1)throw new Invalid("订阅生图返回的图片无效或不完整");
    return bytes;
  }
}
