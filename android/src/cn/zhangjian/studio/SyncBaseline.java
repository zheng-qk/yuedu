package cn.zhangjian.studio;

import android.database.Cursor;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** A complete common version, split into small SQLite rows instead of one CursorWindow-sized value. */
final class SyncBaseline {
  static final int CHUNK=64*1024;
  static final String FORMAT="parts-v1",KIND="sync-base-part";

  static String checksum(String text){
    try{return Updates.hex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));}
    catch(Exception e){throw new IllegalStateException("无法校验同步基准",e);}
  }

  // Legacy values can already exceed CursorWindow. SQL substr limits each cursor result;
  // offsets are Unicode code points, so supplementary characters survive migration intact.
  private static String legacyText(Db db){
    StringBuilder text=new StringBuilder();int offset=1;
    while(true){
      String part;
      try(Cursor c=db.getReadableDatabase().rawQuery("SELECT substr(value,?,?) FROM objects WHERE kind='sync-base' AND id='library'",new String[]{String.valueOf(offset),String.valueOf(CHUNK)})){
        if(!c.moveToFirst())return null;part=c.getString(0);
      }
      text.append(part);int count=part.codePointCount(0,part.length());if(count<CHUNK)return text.toString();offset+=count;
    }
  }

  static JSONObject read(Db db){synchronized(db){
    final JSONObject[] value={null};
    db.tx(()->{
      String raw=legacyText(db);if(raw==null)return;JSONObject index=parse(raw);
      if(index.optJSONArray("rows")!=null){value[0]=index;write(db,index);return;}
      int count=index.optInt("parts");
      if(!FORMAT.equals(index.optString("format"))||count<1||count>4096)throw new IllegalStateException("同步基准格式无效，原书架已保留");
      StringBuilder joined=new StringBuilder();
      for(int i=0;i<count;i++){
        JSONObject part=db.get(KIND,"library:"+i);
        if(part==null||!(part.opt("text") instanceof String))throw new IllegalStateException("同步基准不完整，原书架已保留");
        joined.append(part.optString("text"));
      }
      String text=joined.toString();
      if(text.length()!=index.optInt("chars")||!checksum(text).equals(index.optString("sha256")))throw new IllegalStateException("同步基准校验失败，原书架已保留");
      value[0]=parse(text);if(value[0].optJSONArray("rows")==null)throw new IllegalStateException("同步基准缺少书架，原书架已保留");
      if(PlanningWebHistory.trimRows(array(value[0],"rows"),PlanningWebHistory.cutoff()))write(db,value[0]);
    });
    return value[0];
  }}

  static void write(Db db,JSONObject value){synchronized(db){
    if(!"library".equals(value.optString("id"))||value.optJSONArray("rows")==null)throw new IllegalArgumentException("同步基准无效");
    final String text=value.toString(),digest=checksum(text);
    db.tx(()->{
      db.getWritableDatabase().delete("objects","kind=?",new String[]{KIND});
      int count=0;
      for(int start=0;start<text.length();){
        int end=Math.min(text.length(),start+CHUNK);
        if(end<text.length()&&Character.isHighSurrogate(text.charAt(end-1)))end--;
        db.put(KIND,obj("id","library:"+count,"text",text.substring(start,end)));count++;start=end;
      }
      db.put("sync-base",obj("id","library","format",FORMAT,"parts",count,"chars",text.length(),"sha256",digest));
    });
  }}
}
