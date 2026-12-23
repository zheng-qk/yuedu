package cn.zhangjian.studio;

import org.json.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import static cn.zhangjian.studio.Json.*;

/** Provider-independent context and accounting. Tested on the JVM against desktop fixtures. */
public final class Core {
  static final Set<String> LEGACY_CAST=new LinkedHashSet<>(Arrays.asList("丫丫","邦邦","苏颖"));
  static final String DRACONIA="德拉科妮娅马尔福";
  static final Set<String> CHARACTER_NAMES=new HashSet<>(Arrays.asList("丫丫","邦邦","苏颖",DRACONIA));
  static Set<String> castFor(JSONObject book){return book.has("cast")?strings(array(book,"cast")):LEGACY_CAST;}
  static JSONArray cardsFor(JSONObject book,JSONObject memory){
    Set<String> cast=castFor(book);JSONArray cards=arr();
    for(JSONObject card:list(array(memory,"cards")))if(cast.contains(card.optString("name")))cards.put(card);
    return cards;
  }
  static JSONArray validateCast(JSONObject params,JSONObject memory){
    JSONArray names=params.optJSONArray("cast");Set<String> available=new HashSet<>();
    for(JSONObject card:list(array(memory,"cards")))available.add(card.optString("name"));
    if(names==null||strings(names).size()!=names.length()||!available.containsAll(strings(names)))throw new IllegalArgumentException("主要人物选择无效，请重新勾选");
    return names;
  }
  static String castFingerprint(JSONObject book){
    if(!book.has("cast"))return "";
    List<String> names=new ArrayList<>(castFor(book));Collections.sort(names);
    return sha256(stable(stringArray(names)).getBytes(StandardCharsets.UTF_8)).substring(0,20);
  }
  static final List<String> GOOGLE_MODELS=Collections.unmodifiableList(Arrays.asList("gemini","gemini-helium","gemini-hydrogen","gemini-neon"));
  static boolean isGemini(String model){return GOOGLE_MODELS.contains(model);}
  static boolean isGeminiRecord(String model){return "gemini-carbon".equals(model)||isGemini(model);}
  static List<String> thinkingLevels(String model){
    if(!isGemini(model))return Collections.emptyList();
    List<String> levels=new ArrayList<>();
    if(model.equals("gemini-helium"))levels.add("MINIMAL");
    levels.addAll(Arrays.asList("LOW","MEDIUM","HIGH"));
    if(!model.equals("gemini"))levels.add("XHIGH");
    return levels;
  }
  static String requestedThinking(JSONObject params,boolean planning){
    String level=params.optString("thinkingLevel",planning?"HIGH":"MEDIUM");
    if(!thinkingLevels(params.optString("model","gemini")).contains(level))
      throw new IllegalArgumentException("当前模型不支持所选推理强度，请重新选择");
    return level;
  }
  static String applyThinking(JSONObject body,JSONObject params,boolean planning){
    String level=requestedThinking(params,planning);
    JSONObject generation=object(body,"generationConfig"),thinking=object(generation,"thinkingConfig");
    set(body,"generationConfig",set(generation,"thinkingConfig",set(thinking,"thinkingLevel",level)));
    return level;
  }
  static String googleId(String model){
    return "gemini-helium".equals(model)?model:"gemini-4-"+googleName(model).toLowerCase(Locale.ROOT);
  }
  static String googleLabel(String model){
    return "gemini-helium".equals(model)?"Gemini Helium":"Gemini 4 "+googleName(model);
  }
  static String googleName(String model){
    switch(model){
      case "gemini":return "Argon";
      case "gemini-helium":return "Helium";
      case "gemini-neon":return "Neon";
      case "gemini-hydrogen":return "Hydrogen";
      default:throw new IllegalArgumentException("未知 Google 模型");
    }
  }
  public static String stable(Object value){if(value==null||value==JSONObject.NULL)return "null";if(value instanceof JSONObject){JSONObject o=(JSONObject)value;List<String> keys=new ArrayList<>();for(Iterator<String> it=o.keys();it.hasNext();)keys.add(it.next());Collections.sort(keys);List<String> parts=new ArrayList<>();for(String k:keys)parts.add(JSONObject.quote(k)+":"+stable(o.opt(k)));return "{"+String.join(",",parts)+"}";}if(value instanceof JSONArray){JSONArray a=(JSONArray)value;List<String> parts=new ArrayList<>();for(int i=0;i<a.length();i++)parts.add(stable(a.opt(i)));return "["+String.join(",",parts)+"]";}return value instanceof String?JSONObject.quote((String)value):value.toString();}
  public static boolean same(Object a,Object b){return stable(a).equals(stable(b));}
  static String versionId(JSONObject chapter){return object(chapter,"mainVersion").optString("id");}
  static JSONObject effectiveChapter(JSONObject chapter){
    JSONObject chosen=chapter.optJSONObject("mainVersion");
    if(chosen==null)return chapter;
    JSONObject current=merge(chapter,obj("title",chosen.optString("title"),"text",chosen.optString("text"),"model",chosen.optString("model"),"nextOptions",array(chosen,"nextOptions")));
    current.remove("bodyTitle");return current;
  }
  static String sha256(byte[] bytes){
    try{
      StringBuilder hex=new StringBuilder(64);
      for(byte b:MessageDigest.getInstance("SHA-256").digest(bytes))hex.append(Character.forDigit((b&255)>>>4,16)).append(Character.forDigit(b&15,16));
      return hex.toString();
    }catch(NoSuchAlgorithmException e){throw new IllegalStateException(e);}
  }
  static String mainlineFingerprint(List<JSONObject> chapters){
    List<String> choices=new ArrayList<>();
    for(JSONObject c:chapters){String version=versionId(c);if(!version.isEmpty())choices.add(c.optInt("number")+":"+version);}
    return choices.isEmpty()?"":sha256(String.join("|",choices).getBytes(StandardCharsets.UTF_8));
  }
  static JSONObject bookForWriting(JSONObject book,List<JSONObject> chapters){
    String fingerprint=mainlineFingerprint(chapters),checkpoint=book.optString("contextMainline"),epoch=book.optString("epoch");
    String cast=castFingerprint(book);
    if(fingerprint.isEmpty()&&checkpoint.isEmpty()&&cast.isEmpty())return book;
    if(!fingerprint.isEmpty())epoch+="-m"+fingerprint.substring(0,20);
    if(!cast.isEmpty())epoch+="-c"+cast;
    return merge(book,obj("epoch",epoch,"contextStartChapterIds",fingerprint.equals(checkpoint)?array(book,"contextStartChapterIds"):arr()));
  }
  public static JSONObject memoryFor(JSONObject m,JSONObject book){JSONArray summaries=new JSONArray();for(JSONObject s:list(array(m,"summaries")))if(book.optString("id").equals(s.optString("bookId")))summaries.put(s);return obj("version",m.optInt("version"),"cards",cardsFor(book,m),"canon",object(m,"canon"),"summaries",summaries);}
  public static JSONObject replay(JSONObject b,JSONObject m,String system){return replay(b,m,system,"gemini");}
  public static JSONObject replay(JSONObject b,JSONObject m,String system,String model){return obj("id",b.optString("id")+":"+b.optString("epoch")+":"+model,"bookId",b.optString("id"),"model",model,"epoch",b.optString("epoch"),"title",b.optString("title"),"system",system+"\n\n小说："+b.optString("title")+"\n创作设定："+b.optString("premise")+"\n固定写作要求："+b.optString("style")+"\n初始角色卡与本书已确认摘要："+memoryFor(m,b),"messages",arr(),"seen",array(b,"contextStartChapterIds"),"planningSeen",arr(),"memoryVersion",m.optInt("version"),"lastRequestAt",null,"lastCacheRead",0);}
  static Set<String> strings(JSONArray a){Set<String> s=new LinkedHashSet<>();for(int i=0;i<a.length();i++)s.add(a.optString(i));return s;}
  static JSONArray stringArray(Collection<String> s){JSONArray a=arr();for(String x:s)a.put(x);return a;}
  public static JSONObject turn(JSONObject r,JSONObject b,List<JSONObject> chapters,JSONObject m,String instruction,boolean plan,List<JSONObject> planning){
    Set<String> seen=strings(array(r,"seen")),ps=strings(array(r,"planningSeen"));List<String> parts=new ArrayList<>();
    if(r.has("title")&&!r.optString("title").equals(b.optString("title")))parts.add("用户将本书更名为《"+b.optString("title")+"》，后续使用此书名。");
    if(m.optInt("version")!=r.optInt("memoryVersion"))parts.add("用户手动更新的设定补丁（版本 "+m.optInt("version")+"，从现在起生效，优先于旧设定）：\n"+memoryFor(m,b));
    List<String> discussions=new ArrayList<>();
    for(JSONObject p:planning)if(ps.add(p.optString("id"))){
      String assistant=p.optJSONObject("webResearch")==null?"\n创作伙伴："+p.optString("assistant"):"";
      discussions.add("<planning round=\""+p.optInt("number")+"\">\n用户："+p.optString("user")+assistant+"\n</planning>");
    }
    if(!discussions.isEmpty())parts.add("以下是本书此前的构思对话。模型建议仅是候选方案，以用户最新明确选择为准；尚未写成正文的构想不是已发生事件：\n"+String.join("\n\n",discussions));
    JSONObject f=b.optJSONObject("fork");if(f!=null&&!r.optBoolean("forkApplied"))parts.add("故事分支：本书《"+b.optString("title")+"》从《"+f.optString("title")+"》第 "+f.optInt("chapterNumber")+" 章末尾另开。前 "+f.optInt("chapterNumber")+" 章是共同前文；原书后续章节不属于本分支。保留已发生事件，从下一章发展新故事。"+(f.optString("direction").isEmpty()?"":"\n本分支方向："+f.optString("direction")));
    List<String> incoming=new ArrayList<>();boolean changedVersion=false;
    for(JSONObject raw:chapters)if(seen.add(raw.optString("id"))){
      JSONObject c=effectiveChapter(raw);changedVersion|=c!=raw;
      incoming.add("<chapter id=\""+c.optString("id")+"\" number=\""+c.optInt("number")+"\">\n"+c.optString("title")+"\n"+c.optString("text")+"\n</chapter>");
    }
    if(changedVersion)parts.add("用户已选择下列已确认章节作为主线。章节正文与先前摘要或构思不一致时，以这里的正文为准。");
    if(!incoming.isEmpty())parts.add("以下是其他模型写作或用户导入的已确认章节；保持其事件连续性：\n"+String.join("\n\n",incoming));
    parts.add(plan?"当前为构思阶段，请对话讨论，不要写章节正文。\n用户本轮想法："+instruction:"当前为正文阶段。依据构思对话中用户已确认的设定和已有正文，请写第 "+(chapters.size()+1)+" 章。\n本章要求："+instruction);
    if(!plan)parts.add(ChapterOptions.INSTRUCTION);
    JSONObject user=obj("role","user","parts",arr(obj("text",String.join("\n\n",parts))));JSONArray messages=copy(array(r,"messages"));messages.put(user);
    return obj("user",user,"messages",messages,"seen",stringArray(seen),"planningSeen",stringArray(ps),"memoryVersion",m.optInt("version"),"forkApplied",f!=null||r.optBoolean("forkApplied"),"mode",plan?"plan":"write","chapterOptions",!plan);
  }
  public static JSONObject googleBody(JSONObject r,JSONObject turn){
    String system=r.optString("system")+(turn.optBoolean("chapterOptions")?"\n\n"+ChapterOptions.INSTRUCTION:"");
    boolean planning=turn.optString("mode").equals("plan");
    String webInstruction=planning?turn.optString("webResearchInstruction"):"";
    if(!webInstruction.isEmpty())system+="\n\n"+webInstruction;
    JSONObject body=obj("systemInstruction",obj("parts",arr(obj("text",system))),"contents",array(turn,"messages"),"generationConfig",obj("maxOutputTokens",32768,"thinkingConfig",obj("thinkingLevel",planning?"HIGH":"MEDIUM")));
    if(!webInstruction.isEmpty())set(body,"tools",arr(obj("googleSearch",obj()),obj("urlContext",obj())));
    return body;
  }
  public static JSONObject googleUsage(JSONObject u){int prompt=u.optInt("promptTokenCount"),cached=u.optInt("cachedContentTokenCount"),visible=u.optInt("candidatesTokenCount"),reasoning=u.optInt("thoughtsTokenCount");return obj("prompt_tokens",prompt,"prompt_cache_hit_tokens",cached,"prompt_cache_miss_tokens",Math.max(0,prompt-cached),"completion_tokens",visible+reasoning,"visible_output_tokens",visible,"reasoning_tokens",reasoning,"total_tokens",u.optInt("totalTokenCount",prompt+visible+reasoning));}
  public static JSONObject cost(String model,JSONObject u,String created){
    if(!isGeminiRecord(model))return obj("usd",null,"basis",model.equals("cpa")?"cpa":"subscription");
    if(u==null)return obj("usd",null,"basis","unknown");
    boolean promo=created.compareTo("2026-12-01")<0;
    boolean light=model.equals("gemini-hydrogen")||model.equals("gemini-helium"),neon=model.equals("gemini-neon");
    double input=light?1.5:neon?3:promo?2:4,cache=light?.075:neon?.15:promo?.1:.2,output=light?7.5:neon?15:promo?10:20;
    double hit=u.optInt("prompt_cache_hit_tokens"),miss=Math.max(0,u.optInt("prompt_tokens")-hit);
    return obj("usd",(miss*input+hit*cache+u.optInt("completion_tokens")*output)/1e6,"basis","estimate",
      "priceDate",light?(model.equals("gemini-helium")?"2026-12-18":"2026-11-12"):neon?"2026-11-18":promo?(model.equals("gemini-carbon")?"2026-11-10":"2026-10-13"):"2026-12-01");
  }
  public static JSONObject modelJson(String text){String s=text.trim().replaceFirst("^```(?:json)?\\s*","").replaceFirst("\\s*```$","");try{return parse(s);}catch(Exception e){int a=s.indexOf('{'),b=s.lastIndexOf('}');if(a>=0&&b>a)return parse(s.substring(a,b+1));throw new IllegalArgumentException("模型未返回有效 JSON，原结果保存在任务草稿。");}}
  public static void validateMemory(JSONObject value,JSONObject old){
    if(value.optJSONArray("cards")==null||value.optJSONArray("summaries")==null)throw new IllegalArgumentException("角色卡或摘要格式不正确");Set<String> names=new HashSet<>();
    for(JSONObject c:list(array(value,"cards"))){String name=c.optString("name");if(!CHARACTER_NAMES.contains(name)||!names.add(name)||!(c.opt("traits") instanceof String)||!(c.opt("notes") instanceof String))throw new IllegalArgumentException("角色卡格式不正确或重复");}
    for(JSONObject c:list(array(old,"cards")))if(!names.contains(c.optString("name")))throw new IllegalArgumentException("不能遗漏已有角色："+c.optString("name"));
    for(JSONObject s:list(array(value,"summaries")))if(!(s.opt("bookId") instanceof String)||!(s.opt("summary") instanceof String))throw new IllegalArgumentException("摘要格式不正确");
    if(value.has("canon")){JSONObject canon=value.optJSONObject("canon");if(canon==null)throw new IllegalArgumentException("通用设定格式不正确");for(Iterator<String> it=canon.keys();it.hasNext();){String k=it.next();if(!Arrays.asList("relationship","worldlineRules","writingPreferences","wealthAndSociety").contains(k)||!(canon.opt(k) instanceof String)||canon.optString(k).length()>30000)throw new IllegalArgumentException("通用设定格式不正确");}}
  }
}
