package cn.zhangjian.studio;

import android.content.Context;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.zip.*;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

final class Backup {
  static final String IMAGE="[a-f0-9-]+\\.(?:png|jpg|webp)";
  private static final String REQUEST="requests/[a-f0-9]{64}\\.gz";
  static final Set<String> KINDS=new HashSet<>(Arrays.asList("book","chapter","planning","replay","memory","memory-version","settings","job","ledger","chat","sync-conflict","write-request","chapter-version"));
  private static Map<String,JSONObject> requestFiles(JSONArray rows)throws IOException{
    Map<String,JSONObject> files=new LinkedHashMap<>();
    for(JSONObject row:list(rows))if(row.optString("kind").equals("write-request")){
      JSONObject request=object(row,"value");
      if(!request.has("sha256")&&!request.has("size"))continue;
      String hash=request.optString("sha256");int size=request.optInt("size");
      if(!WritingArchive.validHash(hash)||size<1||size>WritingArchive.MAX_BLOB)throw new IOException("续写请求清单格式无效");
      JSONObject previous=files.putIfAbsent(hash,request);
      if(previous!=null&&previous.optInt("size")!=size)throw new IOException("续写请求大小不一致");
    }
    return files;
  }
  static File export(Context context,Studio s)throws Exception {
    File directory=new File(context.getFilesDir(),"backups");directory.mkdirs();File result=new File(directory,"zhangjian-"+System.currentTimeMillis()+".zip"),temp=new File(directory,result.getName()+".new");
    synchronized(s){JSONArray rows=s.db.exportKinds(KINDS),filtered=arr();PlanningWebHistory.trimRows(rows,null);Set<String> images=new LinkedHashSet<>();for(JSONObject row:list(rows)){filtered.put(row);JSONObject value=object(row,"value");if(row.optString("kind").equals("memory"))images.addAll(CharacterRefs.names(value));if(row.optString("kind").equals("chapter")||row.optString("kind").equals("chat"))for(JSONObject image:list(array(value,"images")))images.add(image.optString("filename"));}
      try(ZipOutputStream zip=new ZipOutputStream(new BufferedOutputStream(new FileOutputStream(temp)))){
        zip.putNextEntry(new ZipEntry("library.json"));zip.write(obj("format","zhangjian-library","version",1,"created",now(),"rows",filtered).toString().getBytes(StandardCharsets.UTF_8));zip.closeEntry();
        for(String name:images){if(!name.matches(IMAGE))throw new IOException("图片文件名无效");File file=new File(context.getFilesDir(),"images/"+name);if(!file.isFile())throw new IOException("缺少图片："+name);zip.putNextEntry(new ZipEntry("images/"+name));Files.copy(file.toPath(),zip);zip.closeEntry();}
        for(Map.Entry<String,JSONObject> request:requestFiles(filtered).entrySet()){
          zip.putNextEntry(new ZipEntry("requests/"+request.getKey()+".gz"));zip.write(WritingArchive.bytes(s.db,request.getValue()));zip.closeEntry();
        }
      }
    }Files.move(temp.toPath(),result.toPath(),StandardCopyOption.ATOMIC_MOVE);return result;
  }
  static JSONArray validate(JSONObject manifest)throws Exception {
    if(!manifest.optString("format").equals("zhangjian-library")||manifest.optInt("version")!=1||manifest.optJSONArray("rows")==null)throw new IOException("不支持的备份格式");JSONArray rows=array(manifest,"rows"),accepted=arr();if(rows.length()>50000)throw new IOException("备份记录数量过多");Set<String> keys=new HashSet<>(),books=new HashSet<>();boolean memory=false;
    for(int i=0;i<rows.length();i++){JSONObject row=rows.optJSONObject(i);if(row==null)throw new IOException("备份含无效记录");String kind=row.optString("kind");if(!KINDS.contains(kind))continue;JSONObject value=row.optJSONObject("value");String id=row.optString("id");if(value==null||!id.matches("[A-Za-z0-9:_-]{1,160}")||!id.equals(value.optString("id"))||!keys.add(kind+":"+id))throw new IOException("备份记录键无效或重复");if(kind.equals("book")){books.add(id);if(!(value.opt("title") instanceof String)||!(value.opt("premise") instanceof String))throw new IOException("小说格式无效");}if(kind.equals("memory")&&id.equals("current")){Core.validateMemory(value,value);CharacterRefs.validate(value);memory=true;}accepted.put(copy(row));}
    if(!memory)throw new IOException("备份缺少角色与记忆");for(JSONObject row:list(accepted)){JSONObject v=object(row,"value");String kind=row.optString("kind");if(Arrays.asList("chapter","planning","replay").contains(kind)&&!books.contains(v.optString("bookId")))throw new IOException("存在找不到所属小说的记录");if(kind.equals("chapter")){if(!(v.opt("text") instanceof String)||v.optInt("number")<1||v.optJSONArray("images")==null)throw new IOException("章节格式无效");}if(kind.equals("chapter")||kind.equals("chat")){for(JSONObject img:list(array(v,"images")))if(!img.optString("filename").matches(IMAGE))throw new IOException("图片文件名无效");}if(kind.equals("job")&&Studio.pending(v)){set(v,"status","interrupted");set(v,"error","从备份导入，未自动重发旧任务");set(v,"ended",now());}if(kind.equals("ledger")&&v.optString("status").equals("running"))set(v,"status","interrupted");if(kind.equals("settings")){set(v,"mainProvider","codex");set(v,"defaultWriter","gemini");}}
    PlanningWebHistory.trimRows(accepted,null);return accepted;
  }
  static String restore(Context context,Studio s,InputStream source)throws Exception {
    synchronized(s){if(s.hasWork())throw new IOException("请先等待或停止所有任务，再导入备份");s.narration.stop();File before=export(context,s);File stage=new File(context.getCacheDir(),"import-"+id());stage.mkdirs();long total=0;JSONObject manifest=null;Set<String> entries=new HashSet<>();
      try{
        try(ZipInputStream zip=new ZipInputStream(new BufferedInputStream(source))){
          ZipEntry entry;while((entry=zip.getNextEntry())!=null){
            String name=entry.getName();if(entry.isDirectory())continue;
            if(!entries.add(name))throw new IOException("备份中有重复文件");
            boolean library=name.equals("library.json"),request=name.matches(REQUEST);
            if(!library&&!request&&!name.matches("images/"+IMAGE))throw new IOException("备份中含不允许的文件");
            byte[] data=Net.read(zip,library?64*1024*1024:32*1024*1024);total+=data.length;
            if(total>512L*1024*1024)throw new IOException("备份超过 512 MB");
            if(library)manifest=parse(new String(data,StandardCharsets.UTF_8));
            else Files.write(new File(stage,request?"request-"+name.substring(9):name.substring(7)).toPath(),data);
            zip.closeEntry();
          }
        }
        if(manifest==null)throw new IOException("备份缺少 library.json");
        JSONArray rows=validate(manifest);Map<String,JSONObject> requests=requestFiles(rows);
        for(Map.Entry<String,JSONObject> request:requests.entrySet()){
          File packed=new File(stage,"request-"+request.getKey()+".gz");
          if(packed.length()!=request.getValue().optInt("size")||!WritingArchive.digest(Files.readAllBytes(packed.toPath())).equals(request.getKey()))throw new IOException("备份中续写请求不完整或校验失败");
        }
        File imageDir=new File(context.getFilesDir(),"images");imageDir.mkdirs();Set<String> required=new HashSet<>();for(JSONObject row:list(rows))if(row.optString("kind").equals("memory"))required.addAll(CharacterRefs.names(object(row,"value")));else if(row.optString("kind").equals("chapter")||row.optString("kind").equals("chat"))for(JSONObject img:list(array(object(row,"value"),"images")))required.add(img.optString("filename"));
        for(String name:required){File image=new File(stage,name),existing=new File(imageDir,name);if(!image.isFile())throw new IOException("备份缺少章节图片："+name);if(existing.isFile()&&!Arrays.equals(Files.readAllBytes(image.toPath()),Files.readAllBytes(existing.toPath())))throw new IOException("图片名称冲突，原书架未变更");}
        for(String name:required){File image=new File(stage,name),existing=new File(imageDir,name);if(!existing.exists())Files.move(image.toPath(),existing.toPath(),StandardCopyOption.ATOMIC_MOVE);}
        s.db.importAll(rows,()->{
          try{for(String hash:requests.keySet())WritingArchive.put(s.db,hash,Files.readAllBytes(new File(stage,"request-"+hash+".gz").toPath()));}
          catch(Exception e){throw new IllegalStateException("无法导入续写请求",e);}
        });
        s.sync.prefs.edit().remove("writingHistoryRecovered").remove("writingRevision").remove("writingStamp").apply();
        s.initialize();return "已导入书架。导入前备份："+before.getName();
      }finally{File[] left=stage.listFiles();if(left!=null)for(File f:left)f.delete();stage.delete();}
    }
  }
}
