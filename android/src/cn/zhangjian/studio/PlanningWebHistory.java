package cn.zhangjian.studio;

import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

final class PlanningWebHistory {
  static Instant cutoff(){return Instant.now().minus(730,ChronoUnit.DAYS);}

  static boolean trim(String kind,JSONObject value,Instant cutoff){
    String field=null;
    if(kind.equals("planning")&&value.optJSONObject("webResearch")!=null)field="assistant";
    if(kind.equals("job")&&Boolean.TRUE.equals(object(value,"params").opt("webResearch")))field="partial";
    if(field==null||value.optString(field).isEmpty())return false;
    if(cutoff!=null){
      try{if(Instant.parse(value.optString("created")).isAfter(cutoff))return false;}
      catch(DateTimeParseException ignored){}
    }
    set(value,field,"");
    return true;
  }

  static boolean trimRows(JSONArray rows,Instant cutoff){
    boolean changed=false;
    for(JSONObject row:list(rows))if(trim(row.optString("kind"),object(row,"value"),cutoff))changed=true;
    return changed;
  }
}
