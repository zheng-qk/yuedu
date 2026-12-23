package cn.zhangjian.studio;

import android.content.*;
import android.database.*;
import android.database.sqlite.*;
import java.time.Instant;
import org.json.*;
import java.util.*;
import static cn.zhangjian.studio.Json.*;

final class Db extends SQLiteOpenHelper {
  // In-memory generations belong to this database instance only. Never persist
  // a clean flag across app restarts, imports or rolled-back transactions.
  private long serial,reset;
  private final Map<String,Long> versions=new HashMap<>();
  private Map<String,Boolean> pending;
  synchronized long version(String... kinds){
    long value=reset;
    for(String kind:kinds)value=Math.max(value,versions.getOrDefault(kind,reset));
    return value;
  }
  private void invalidate(){reset=++serial;versions.clear();pending=null;}
  private void changed(String kind,String id,JSONObject value){
    versions.put(kind,++serial);
    if(kind.equals("job")&&pending!=null){
      if(value!=null&&Studio.pending(value))pending.put(id,"computer".equals(value.optString("executor")));
      else pending.remove(id);
    }
  }
  private Map<String,Boolean> pendingIndex(){
    if(pending==null){
      Map<String,Boolean> index=new LinkedHashMap<>();
      for(JSONObject j:all("job"))if(Studio.pending(j))index.put(j.optString("id"),j.optString("executor").equals("computer"));
      pending=index;
    }
    return pending;
  }
  synchronized boolean hasPending(){return !pendingIndex().isEmpty();}
  synchronized boolean hasPending(boolean computer){return pendingIndex().containsValue(computer);}
  synchronized List<JSONObject> pendingJobs(){
    List<JSONObject> jobs=new ArrayList<>();
    for(String id:pendingIndex().keySet())jobs.add(get("job",id));
    return jobs;
  }
  synchronized List<JSONObject> recent(String kind,int limit){
    List<JSONObject> items=new ArrayList<>();
    try(Cursor c=getReadableDatabase().rawQuery("SELECT value FROM objects WHERE rowid IN (SELECT rowid FROM objects WHERE kind=? ORDER BY updated DESC,id DESC LIMIT ?) ORDER BY updated DESC,id DESC",new String[]{kind,String.valueOf(limit)})){
      while(c.moveToNext())items.add(parse(c.getString(0)));
    }
    return items;
  }
  Db(Context c){super(c,"novel.sqlite",null,1);setWriteAheadLoggingEnabled(true);getWritableDatabase();}
  public void onCreate(SQLiteDatabase d){d.execSQL("CREATE TABLE objects(kind TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL,updated TEXT NOT NULL,PRIMARY KEY(kind,id))");}
  public void onUpgrade(SQLiteDatabase d,int oldV,int newV){throw new IllegalStateException("此数据库版本需要新的迁移程序");}
  synchronized JSONObject get(String kind,String id){try(Cursor c=getReadableDatabase().rawQuery("SELECT value FROM objects WHERE kind=? AND id=?",new String[]{kind,id})){return c.moveToFirst()?parse(c.getString(0)):null;}}
  synchronized List<JSONObject> all(String kind){List<JSONObject> a=new ArrayList<>();try(Cursor c=getReadableDatabase().rawQuery("SELECT value FROM objects WHERE kind=? ORDER BY updated,id",new String[]{kind})){while(c.moveToNext())a.add(parse(c.getString(0)));}return a;}
  synchronized JSONObject ledgerPage(int page){if(page<0||page>1000000)throw new IllegalArgumentException("请求记录页码无效");int total;try(Cursor c=getReadableDatabase().rawQuery("SELECT COUNT(*) FROM objects WHERE kind='ledger'",null)){c.moveToFirst();total=c.getInt(0);}page=Math.min(page,Math.max(0,(total+29)/30-1));JSONArray items=arr();try(Cursor c=getReadableDatabase().rawQuery("SELECT value FROM objects WHERE kind='ledger' ORDER BY updated DESC,id DESC LIMIT 30 OFFSET ?",new String[]{String.valueOf(page*30)})){while(c.moveToNext())items.put(parse(c.getString(0)));}return obj("page",page,"total",total,"items",items);}
  synchronized JSONObject put(String kind,JSONObject value){ContentValues v=new ContentValues();v.put("kind",kind);v.put("id",value.optString("id"));v.put("value",value.toString());v.put("updated",now());if(getWritableDatabase().insertWithOnConflict("objects",null,v,SQLiteDatabase.CONFLICT_REPLACE)==-1)throw new IllegalStateException("保存失败，可能存储空间不足");changed(kind,value.optString("id"),value);return value;}
  synchronized void tx(Runnable fn){SQLiteDatabase d=getWritableDatabase();d.beginTransaction();try{try{fn.run();d.setTransactionSuccessful();}finally{d.endTransaction();}}catch(RuntimeException|Error e){invalidate();throw e;}}
  synchronized JSONArray exportAll(){JSONArray a=new JSONArray();try(Cursor c=getReadableDatabase().rawQuery("SELECT kind,id,value,updated FROM objects ORDER BY kind,id",null)){while(c.moveToNext())a.put(obj("kind",c.getString(0),"id",c.getString(1),"value",parse(c.getString(2)),"updated",c.getString(3)));}return a;}
  synchronized JSONArray exportKinds(Set<String> kinds){JSONArray a=arr();if(kinds.isEmpty())return a;String[] names=kinds.toArray(new String[0]);String marks=String.join(",",Collections.nCopies(names.length,"?"));try(Cursor c=getReadableDatabase().rawQuery("SELECT kind,id,value,updated FROM objects WHERE kind IN ("+marks+") ORDER BY kind,id",names)){while(c.moveToNext())a.put(obj("kind",c.getString(0),"id",c.getString(1),"value",parse(c.getString(2)),"updated",c.getString(3)));}return a;}
  synchronized JSONArray shared(){JSONArray a=arr();try(Cursor c=getReadableDatabase().rawQuery("SELECT kind,id,value,updated FROM objects WHERE kind IN ('book','chapter','planning','memory','ledger','chat','sync-conflict') ORDER BY kind,id",null)){while(c.moveToNext())if(!c.getString(0).equals("memory")||c.getString(1).equals("current"))a.put(obj("kind",c.getString(0),"id",c.getString(1),"value",parse(c.getString(2)),"updated",c.getString(3)));}return a;}
  synchronized void putRow(JSONObject row){put(row.optString("kind"),object(row,"value"));ContentValues v=new ContentValues();v.put("updated",row.optString("updated",now()));getWritableDatabase().update("objects",v,"kind=? AND id=?",new String[]{row.optString("kind"),row.optString("id")});}
  synchronized void remove(String kind,String id){if(getWritableDatabase().delete("objects","kind=? AND id=?",new String[]{kind,id})>0)changed(kind,id,null);}
  synchronized String writingStamp(){
    try(Cursor c=getReadableDatabase().rawQuery("SELECT COUNT(*),COALESCE(MAX(updated),'') FROM objects WHERE kind IN ('write-request','chapter-version')",null)){
      c.moveToFirst();
      return c.getLong(0)+":"+c.getString(1);
    }
  }
  private long researchPrunedAt;
  synchronized void expireWebHistory(){
    long current=System.currentTimeMillis();
    if(researchPrunedAt!=0&&current-researchPrunedAt<12*60*60*1000L)return;
    Instant cutoff=PlanningWebHistory.cutoff();
    for(String kind:Arrays.asList("planning","job"))for(JSONObject item:all(kind)){
      if(PlanningWebHistory.trim(kind,item,cutoff))put(kind,item);
    }
    researchPrunedAt=current;
  }
  synchronized void importAll(JSONArray rows){importAll(rows,()->{});}
  synchronized void importAll(JSONArray rows,Runnable finish){tx(()->{getWritableDatabase().delete("objects",null,null);invalidate();for(JSONObject row:list(rows)){String kind=row.optString("kind");if(kind.equals("manager-session")||kind.equals("mobile-config"))continue;put(kind,object(row,"value"));}finish.run();});}
}
