package cn.zhangjian.studio;

import org.json.*;
import java.util.*;
import java.time.Instant;

/** Small helpers shared by the Android engine and plain-JVM contract tests. */
public final class Json {
  public static JSONObject obj(Object... pairs) { JSONObject v=new JSONObject(); try { for(int i=0;i<pairs.length;i+=2)v.put((String)pairs[i],pairs[i+1]==null?JSONObject.NULL:pairs[i+1]); return v; }catch(JSONException e){throw new IllegalArgumentException(e);} }
  public static JSONArray arr(Object... values){JSONArray v=new JSONArray();for(Object x:values)v.put(x);return v;}
  public static JSONObject parse(String s){try{return new JSONObject(s);}catch(JSONException e){throw new IllegalArgumentException("JSON 格式不正确",e);}}
  public static JSONObject copy(JSONObject v){return parse(v.toString());}
  public static JSONArray copy(JSONArray a){try{return new JSONArray(a.toString());}catch(JSONException e){throw new IllegalArgumentException(e);}}
  public static JSONObject set(JSONObject v,String key,Object value){try{v.put(key,value==null?JSONObject.NULL:value);return v;}catch(JSONException e){throw new IllegalArgumentException(e);}}
  public static JSONObject merge(JSONObject v,JSONObject add){JSONObject result=copy(v);for(Iterator<String> it=add.keys();it.hasNext();){String key=it.next();set(result,key,add.opt(key));}return result;}
  public static JSONArray array(JSONObject v,String k){JSONArray a=v.optJSONArray(k);return a==null?new JSONArray():a;}
  public static JSONObject object(JSONObject v,String k){JSONObject a=v.optJSONObject(k);return a==null?new JSONObject():a;}
  public static List<JSONObject> list(JSONArray a){List<JSONObject> out=new ArrayList<>();for(int i=0;i<a.length();i++){JSONObject o=a.optJSONObject(i);if(o!=null)out.add(o);}return out;}
  public static JSONArray of(Collection<JSONObject> v){JSONArray a=new JSONArray();for(JSONObject o:v)a.put(o);return a;}
  public static String id(){return UUID.randomUUID().toString();}
  public static String now(){return Instant.now().toString();}
  public static String required(JSONObject p,String key,int limit){String value=p.optString(key,"").trim();if(value.isEmpty()||value.length()>limit)throw new IllegalArgumentException("请填写有效的"+key+"（最多 "+limit+" 字符）");return value;}
  public static String clean(Throwable e){return clean(e.getMessage()==null?e.getClass().getSimpleName():e.getMessage());}
  public static String clean(String s){String safe=s.replaceAll("(?:sk-|AIza|AQ\\.)[A-Za-z0-9_-]{10,}","[密钥已隐藏]").replaceAll("(?i)Bearer\\s+\\S+","Bearer [已隐藏]").replaceAll("eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+","[令牌已隐藏]");return safe.substring(0,Math.min(2200,safe.length()));}
}
