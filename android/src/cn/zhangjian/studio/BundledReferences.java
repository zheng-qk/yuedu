package cn.zhangjian.studio;

import android.content.Context;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Retains the private installer's reference assets across generic app updates. */
final class BundledReferences {
  private static File directory(Context context){return new File(context.getFilesDir(),"bundled-references");}

  static JSONArray load(Context context,String bundled)throws IOException,JSONException{
    File dir=directory(context),catalog=new File(dir,"catalog.json");
    JSONArray incoming=new JSONArray(bundled);
    if(incoming.length()==0){
      if(!catalog.isFile())return incoming;
      return new JSONArray(new String(Files.readAllBytes(catalog.toPath()),StandardCharsets.UTF_8));
    }
    if(catalog.isFile()&&bundled.equals(new String(Files.readAllBytes(catalog.toPath()),StandardCharsets.UTF_8))&&
      list(incoming).stream().allMatch(reference->new File(dir,reference.optString("name")).isFile()))return incoming;
    Files.createDirectories(dir.toPath());
    for(JSONObject reference:list(incoming)){
      String name=reference.optString("name");
      if(!valid(name))throw new IOException("内置参考图文件名无效");
      File target=new File(dir,name),temp=new File(dir,name+".new");
      try(InputStream in=context.getAssets().open("refs/"+name)){Files.copy(in,temp.toPath(),StandardCopyOption.REPLACE_EXISTING);}
      Files.move(temp.toPath(),target.toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
    }
    File temp=new File(dir,"catalog.new");
    Files.write(temp.toPath(),bundled.getBytes(StandardCharsets.UTF_8));
    Files.move(temp.toPath(),catalog.toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
    return incoming;
  }

  private static boolean valid(String name){return name.matches("[a-z0-9-]+\\.(jpg|png|webp)");}
  static InputStream open(Context context,String name)throws IOException{
    if(!valid(name))throw new IOException("内置参考图文件名无效");
    File saved=new File(directory(context),name);
    if(saved.isFile())return new FileInputStream(saved);
    return context.getAssets().open("refs/"+name);
  }
}
