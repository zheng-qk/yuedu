package cn.zhangjian.studio;

import java.nio.charset.StandardCharsets;
import java.util.*;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Recover the old split-UTF8 damage only when every other character matches a saved model response. */
final class SyncTextRecovery {
  static String restore(String text,String known){
    if(text.indexOf('\ufffd')<0)return text;
    int a=0,b=0;StringBuilder result=new StringBuilder();
    while(a<text.length()&&b<known.length()){
      int left=text.codePointAt(a),right=known.codePointAt(b);
      if(left==right){result.appendCodePoint(left);a+=Character.charCount(left);b+=Character.charCount(right);continue;}
      if(left==0xfffd){int end=a;while(end<text.length()&&text.charAt(end)=='\ufffd')end++;int n=end-a;if(n<2||n>new String(Character.toChars(right)).getBytes(StandardCharsets.UTF_8).length)return text;result.appendCodePoint(right);a=end;b+=Character.charCount(right);}
      else if(right==0xfffd){int end=b;while(end<known.length()&&known.charAt(end)=='\ufffd')end++;int n=end-b;if(n<2||n>new String(Character.toChars(left)).getBytes(StandardCharsets.UTF_8).length)return text;result.appendCodePoint(left);a+=Character.charCount(left);b=end;}
      else return text;
    }
    return a==text.length()&&b==known.length()?result.toString():text;
  }
  static void field(JSONObject value,String field,String known){if(!value.has(field))return;String text=value.optString(field);if(!known.isEmpty())set(value,field,restore(text,known));}
  static JSONArray recover(Db db,JSONArray input){
    JSONArray rows=copy(input);Map<String,List<JSONObject>> imageJobs=null;
    for(JSONObject row:list(rows)){
      String kind=row.optString("kind");JSONObject value=object(row,"value");if(!Arrays.asList("chapter","planning").contains(kind)||value.toString().indexOf('\ufffd')<0)continue;
      JSONObject job=db.get("job",value.optString("jobId"));
      if(job!=null&&job.optString("status").equals("done")){
        if(kind.equals("chapter"))field(value,"text",ChapterOptions.split(job.optString("partial")).optString("text"));
        else field(value,"assistant",job.optString("partial"));
      }
      if(!kind.equals("chapter")||array(value,"images").toString().indexOf('\ufffd')<0)continue;
      if(imageJobs==null){imageJobs=new HashMap<>();for(JSONObject j:db.all("job")){String chapter=object(j,"params").optString("chapterId");if(!chapter.isEmpty())imageJobs.computeIfAbsent(chapter,k->new ArrayList<>()).add(j);}}
      for(JSONObject j:imageJobs.getOrDefault(value.optString("id"),Collections.emptyList()))for(JSONObject saved:list(array(object(j,"result"),"images")))for(JSONObject image:list(array(value,"images")))if(!saved.optString("id").isEmpty()&&saved.optString("id").equals(image.optString("id")))for(String f:Arrays.asList("prompt","scenePrompt","title"))field(image,f,saved.optString(f));
    }
    return rows;
  }
}
