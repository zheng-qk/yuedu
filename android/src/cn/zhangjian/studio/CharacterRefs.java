package cn.zhangjian.studio;

import java.io.*;
import java.nio.file.Files;
import java.util.*;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

final class CharacterRefs {
  static final int LIMIT=8*1024*1024;

  static String extension(byte[] data)throws IOException{
    if(data.length>=24&&Arrays.equals(Arrays.copyOf(data,8),new byte[]{(byte)137,80,78,71,13,10,26,10})&&ascii(data,12).equals("IHDR"))return "png";
    if(data.length>=4&&(data[0]&255)==255&&(data[1]&255)==216&&(data[2]&255)==255)return "jpg";
    if(data.length>=16&&ascii(data,0).equals("RIFF")&&ascii(data,8).equals("WEBP")&&Arrays.asList("VP8 ","VP8L","VP8X").contains(ascii(data,12)))return "webp";
    throw new IOException("请选择 JPG、PNG 或 WebP 图片");
  }
  private static String ascii(byte[] data,int start){return new String(data,start,4,java.nio.charset.StandardCharsets.US_ASCII);}
  static Set<String> names(JSONObject memory){
    Set<String> names=new LinkedHashSet<>();object(memory,"characterRefs").keys().forEachRemaining(names::add);return names;
  }
  static void validate(JSONObject memory)throws IOException{
    for(String name:names(memory))if(!name.matches(Backup.IMAGE)||!Core.CHARACTER_NAMES.contains(object(memory,"characterRefs").optString(name)))throw new IOException("角色参考图格式无效");
  }
  static JSONArray catalog(JSONArray originals,JSONObject memory){
    JSONArray out=copy(originals);JSONObject uploaded=object(memory,"characterRefs");
    for(String name:names(memory))if(name.matches(Backup.IMAGE)){
      String card=uploaded.optString(name);
      out.put(obj("id",name,"name",name,"character",card,"characters",arr(card),"description",card+"的外貌参考图。","mime",MainActivity.imageMime(name),"uploaded",true));
    }
    return out;
  }
  static String upload(File directory,Db db,String character,byte[] bytes)throws IOException{
    if(bytes.length>LIMIT)throw new IOException("单张参考图最多 8 MB");
    String ext=extension(bytes);
    synchronized(db){
      JSONObject memory=db.get("memory","current");
      if(list(array(memory,"cards")).stream().noneMatch(c->c.optString("name").equals(character)))throw new IOException("角色卡不存在");
      File images=new File(directory,"images");if(!images.isDirectory()&&!images.mkdirs())throw new IOException("无法创建参考图目录");
      String filename=id()+"."+ext;
      Files.write(new File(images,filename).toPath(),bytes,java.nio.file.StandardOpenOption.CREATE_NEW);
      JSONObject refs=set(object(memory,"characterRefs"),filename,character);
      db.put("memory",set(memory,"characterRefs",refs));return filename;
    }
  }
  static JSONArray forBook(JSONArray catalog,JSONObject book){
    JSONArray out=arr();Set<String> cast=Core.castFor(book);
    for(JSONObject ref:list(catalog))if(!ref.optBoolean("legacy")&&!Collections.disjoint(cast,Core.strings(array(ref,"characters"))))out.put(ref);
    return out;
  }
  static JSONArray forScene(JSONArray candidates,JSONObject scene,JSONArray cards,boolean scoped,boolean automatic){
    JSONArray names=scene.optJSONArray("characters");
    if(names==null&&!scoped)return automatic?defaults(candidates):candidates;
    Set<String> cast=names!=null?Core.strings(names):new LinkedHashSet<>();
    if(names==null)for(JSONObject card:list(cards)){
      String name=card.optString("name"),fullName=card.optString("fullName"),prompt=scene.optString("prompt");
      if(prompt.contains(name)||!fullName.isEmpty()&&prompt.contains(fullName))cast.add(name);
    }
    JSONArray out=arr();
    for(JSONObject ref:list(candidates))if(!Collections.disjoint(cast,Core.strings(array(ref,"characters"))))out.put(ref);
    return automatic?defaults(out):out;
  }
  private static JSONArray defaults(JSONArray candidates){
    List<JSONObject> ranked=new ArrayList<>();
    for(JSONObject ref:list(candidates))if(ref.optBoolean("uploaded"))ranked.add(0,ref);
    for(String name:Arrays.asList("bangbang-portrait.jpg","yaya-portrait.jpg","yaya1.jpg","yaya2.jpg","yaya3.jpg","yaya4.jpg"))
      for(JSONObject ref:list(candidates))if(name.equals(ref.optString("name")))ranked.add(ref);
    for(JSONObject ref:list(candidates))if(!ranked.contains(ref))ranked.add(ref);
    Set<String> characters=new HashSet<>();Set<JSONObject> ordered=new LinkedHashSet<>();
    for(JSONObject ref:ranked)for(String name:Core.strings(array(ref,"characters")))if(characters.add(name))ordered.add(ref);
    ordered.addAll(ranked);JSONArray out=arr();for(JSONObject ref:ordered){if(out.length()==5)break;out.put(ref);}return out;
  }
}
