package cn.zhangjian.studio;
import org.json.*;
import static cn.zhangjian.studio.Json.*;
final class ChapterTitles {
  static String title(Object value){if(!(value instanceof String))throw new IllegalArgumentException("主 agent 未返回章标题，尚未开始生图");String title=((String)value).trim().replaceFirst("^#{1,6}\\s*","").replaceFirst("^第\\s*[\\d一二三四五六七八九十百千万零〇两]+\\s*[章节回]\\s*[：:、.\\-—]*\\s*","").trim();if(title.isEmpty()||title.length()>60||title.matches("(?s).*[\\x00-\\x1f\\x7f<>].*"))throw new IllegalArgumentException("主 agent 返回的章标题无效，尚未开始生图");return title;}
  static JSONObject apply(JSONObject chapter,Object proposed,String jobId){if(chapter.optString("titleSource").equals("agent"))return chapter;return merge(chapter,obj("bodyTitle",chapter.optString("bodyTitle",chapter.optString("title")),"title",title(proposed),"titleSource","agent","titleJobId",jobId,"titleGeneratedAt",now()));}
}
