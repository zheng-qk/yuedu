package cn.zhangjian.studio;

import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** The provider's full reply stays in replay; tentative directions are stored separately from prose. */
public final class ChapterOptions {
  public static final String INSTRUCTION="本轮输出格式更新：先输出本章标题与完整小说正文；正文结束后另起一行输出 <next_chapter_options>，接着输出 JSON {\"options\":[{\"title\":\"方向一的短标题\",\"text\":\"下一章的情节设计\"},{\"title\":\"方向二的短标题\",\"text\":\"另一种下一章情节设计\"}]}，最后另起一行输出 </next_chapter_options>。必须给出两个不同、符合人物与前文的可选方向，每项约 80–150 字，写清起因、推进和落点；不要只问问题。标签外不要附加说明。候选方向不是已发生事件，也不是已确认设定；后续只依用户的选择与要求继续，未选方向不能自动写入剧情。";
  private static final String OPEN="<next_chapter_options>",CLOSE="</next_chapter_options>";
  public static JSONObject split(String raw){
    int at=raw.lastIndexOf(OPEN);if(at<0||(at>0&&raw.charAt(at-1)!='\n')||raw.substring(0,at).trim().isEmpty())return obj("text",raw,"nextOptions",arr());
    JSONArray options=arr();int end=raw.indexOf(CLOSE,at+OPEN.length());
    if(end>=0&&raw.substring(end+CLOSE.length()).trim().isEmpty())try{
      JSONArray supplied=parse(raw.substring(at+OPEN.length(),end).trim()).optJSONArray("options");
      if(supplied!=null&&supplied.length()==2){for(int i=0;i<2;i++){
        JSONObject value=supplied.optJSONObject(i);if(value==null||!(value.opt("title") instanceof String)||!(value.opt("text") instanceof String))throw new IllegalArgumentException();
        String title=value.optString("title").trim(),text=value.optString("text").trim();if(title.isEmpty()||title.length()>100||text.isEmpty()||text.length()>3000)throw new IllegalArgumentException();
        options.put(obj("title",title,"text",text));
      }}
    }catch(Exception invalid){options=arr();}
    return obj("text",raw.substring(0,at).replaceFirst("\\s+$",""),"nextOptions",options);
  }
}
