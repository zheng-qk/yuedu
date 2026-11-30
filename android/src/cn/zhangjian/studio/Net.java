package cn.zhangjian.studio;

import java.net.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.function.Consumer;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Strict HTTPS, bounded responses, explicit cancellation, no billable automatic retries. */
public final class Net {
  public static final class Cancel {
    volatile boolean cancelled;volatile HttpURLConnection connection;
    public void check(){if(cancelled||Thread.currentThread().isInterrupted())throw new IllegalStateException("已取消");}
    public void cancel(){cancelled=true;HttpURLConnection c=connection;if(c!=null)c.disconnect();}
    void attach(HttpURLConnection c){connection=c;if(cancelled)c.disconnect();check();}
  }
  public static final class HttpError extends IOException {public final int status;public HttpError(int status,String body){super("HTTP "+status+"："+clean(body));this.status=status;}}
  public static byte[] read(InputStream in,int max) throws IOException {ByteArrayOutputStream out=new ByteArrayOutputStream();byte[] block=new byte[16384];int n;while((n=in.read(block))>=0){if(out.size()+n>max)throw new IOException("响应超过大小限制");out.write(block,0,n);}return out.toByteArray();}
  public static HttpURLConnection connect(String url,String method,Map<String,String> headers,byte[] body,Cancel cancel,boolean update) throws Exception {
    return connect(url,method,headers,body,cancel,update,update?4000:20000,update?30000:360000);
  }
  private static HttpURLConnection connect(String url,String method,Map<String,String> headers,byte[] body,Cancel cancel,boolean update,int connectTimeout,int readTimeout) throws Exception {
    URI uri=new URI(url);if(!"https".equals(uri.getScheme())&&!(update&&"http".equals(uri.getScheme())&&uri.getHost()!=null&&uri.getHost().matches("[a-z0-9-]+\\.[a-z0-9-]+\\.ts\\.net")))throw new IOException("不允许的网络地址");
    if(uri.getUserInfo()!=null)throw new IOException("地址不能含凭据");HttpURLConnection c=(HttpURLConnection)uri.toURL().openConnection();c.setInstanceFollowRedirects(false);c.setConnectTimeout(connectTimeout);c.setReadTimeout(readTimeout);c.setRequestMethod(method);c.setRequestProperty("User-Agent","Zhangjian-Android/"+BuildInfo.VERSION_NAME);for(Map.Entry<String,String> h:headers.entrySet())c.setRequestProperty(h.getKey(),h.getValue());cancel.attach(c);
    if(body!=null){c.setDoOutput(true);c.setFixedLengthStreamingMode(body.length);try(OutputStream out=c.getOutputStream()){out.write(body);}}
    int code=c.getResponseCode();if(code<200||code>=300){String text="服务没有返回错误详情";InputStream err=c.getErrorStream();if(err!=null)try(InputStream e=err){text=new String(read(e,65536),StandardCharsets.UTF_8);}c.disconnect();throw new HttpError(code,text);}return c;
  }
  public static Map<String,String> headers(String... pairs){Map<String,String> out=new HashMap<>();for(int i=0;i<pairs.length;i+=2)out.put(pairs[i],pairs[i+1]);return out;}
  public static JSONObject json(String url,String body,Map<String,String> headers,Cancel cancel) throws Exception {HttpURLConnection c=null;try{c=connect(url,body==null?"GET":"POST",headers,body==null?null:body.getBytes(StandardCharsets.UTF_8),cancel,false);try(InputStream in=c.getInputStream()){return parse(new String(read(in,80*1024*1024),StandardCharsets.UTF_8));}}finally{if(c!=null)c.disconnect();cancel.connection=null;}}
  static JSONObject imageJson(String url,String body,Map<String,String> headers,Cancel cancel)throws Exception {
    HttpURLConnection c=null;
    try{
      c=connect(url,"POST",headers,body.getBytes(StandardCharsets.UTF_8),cancel,false);
      try(InputStream in=c.getInputStream()){
        byte[] bytes=read(in,ImageOutput.MAX_RESPONSE);
        cancel.check();
        return ImageOutput.parseResponse(bytes,c.getResponseCode(),c.getContentType(),c.getHeaderField("x-request-id"));
      }
    }finally{if(c!=null)c.disconnect();cancel.connection=null;}
  }
  static JSONObject authJson(String url,String body,Map<String,String> headers,Cancel cancel)throws Exception {HttpURLConnection c=null;try{c=connect(url,"POST",headers,body.getBytes(StandardCharsets.UTF_8),cancel,false,12000,15000);try(InputStream in=c.getInputStream()){return parse(new String(read(in,1024*1024),StandardCharsets.UTF_8));}}finally{if(c!=null)c.disconnect();cancel.connection=null;}}
  public static void sse(String url,JSONObject body,Map<String,String> headers,Cancel cancel,Consumer<JSONObject> event) throws Exception {HttpURLConnection c=null;try{c=connect(url,"POST",headers,body.toString().getBytes(StandardCharsets.UTF_8),cancel,false);try(Reader in=new InputStreamReader(c.getInputStream(),StandardCharsets.UTF_8)){parseSse(in,data->{cancel.check();if(!data.equals("[DONE]"))event.accept(parse(data));});}cancel.check();}finally{if(c!=null)c.disconnect();cancel.connection=null;}}
  public static void parseSse(Reader source,Consumer<String> onData)throws IOException {parseSse(source,onData,4*1024*1024);}
  static void parseSse(Reader source,Consumer<String> onData,int maxEvent) throws IOException {BufferedReader reader=new BufferedReader(source);StringBuilder data=new StringBuilder();String line;while((line=reader.readLine())!=null){if(line.length()>maxEvent)throw new IOException("流事件过大");if(line.isEmpty()){if(data.length()>0){onData.accept(data.toString());data.setLength(0);}continue;}if(line.startsWith("data:")){if(data.length()>0)data.append('\n');data.append(line.substring(5).replaceFirst("^ ",""));if(data.length()>maxEvent)throw new IOException("流事件过大");}}if(data.length()>0)onData.accept(data.toString());}
}
