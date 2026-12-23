package cn.zhangjian.studio;

import android.content.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Foreground-only reconciliation and PC task handoff. Accepted tasks never fail over across executors. */
final class Sync {
  static final Set<String> KINDS=new HashSet<>(Arrays.asList("book","chapter","planning","memory","ledger","chat","sync-conflict"));
  interface Transport {JSONObject request(String path,JSONObject body)throws Exception;}
  final Transport transport;
  final String baseUrl;final Context context;final Studio studio;final SharedPreferences prefs;final String deviceId;final ExecutorService worker=Executors.newSingleThreadExecutor();
  final AtomicBoolean polling=new AtomicBoolean(),reconcileRequested=new AtomicBoolean(true);volatile boolean foreground,online,running;volatile long checked,lastSync;volatile String message="前台连通电脑后自动合并；电脑优先模式下由电脑执行任务。",error="",mode,remoteRevision="",mainProvider="codex";volatile int remoteActive;
  private volatile JSONObject remoteWriters=obj();
  private volatile String remoteWritingRevision="";
  final Map<String,String> fileHashes=new HashMap<>();
  static class Uncertain extends IOException {Uncertain(String message){super(message);}}
  Sync(Context c,Studio s){this(c,s,Updates.computerBase(c));}
  Sync(Context c,Studio s,String base){this(c,s,base,null);}
  Sync(Context c,Studio s,String base,Transport transport){this.transport=transport;baseUrl=base;context=c;studio=s;prefs=c.getSharedPreferences("computer-sync",0);String saved=prefs.getString("deviceId","");deviceId=saved.isEmpty()?id():saved;prefs.edit().putString("deviceId",deviceId).apply();mode=prefs.getString("mode","auto");lastSync=prefs.getLong("lastSync",0);}
  boolean autoSyncEnabled(){return prefs.getBoolean("enabled",true);}
  boolean usingComputer(){return mode.equals("auto")&&online;}
  boolean remoteWriterAvailable(String model){return remoteWriters.optBoolean(model);}
  boolean remotePlanningWeb(){return remoteWriters.optBoolean("planningWeb");}
  boolean remoteChapterRewrite(){return remoteWriters.optBoolean("chapterRewrite");}
  private long conflictVersion=-1,receiptVersion=-1;
  private JSONArray openConflicts;
  private boolean uncertain;
  private JSONArray conflicts(){synchronized(studio.db){
    long version=studio.db.version("sync-conflict");
    if(version!=conflictVersion){
      JSONArray open=arr();
      for(JSONObject c:studio.db.all("sync-conflict"))if(c.optString("status").equals("open"))open.put(c);
      openConflicts=open;conflictVersion=version;
    }
    return openConflicts;
  }}
  String uiRevision(){return mode+":"+online+":"+(checked==0)+":"+running+":"+lastSync+":"+remoteWriters;}
  JSONObject status(){JSONArray conflicts=conflicts();return obj("online",online,"running",running,"mode",mode,"message",message,"error",error,"lastSync",lastSync,"conflicts",conflicts,"autoSync",autoSyncEnabled(),"remoteActive",remoteActive,"executor",usingComputer()?"computer":"phone","checking",mode.equals("auto")&&checked==0);}
  void options(JSONObject p){
    String selected=p.optString("mode",mode);if(!Arrays.asList("auto","phone").contains(selected))throw new IllegalArgumentException("请选择电脑优先或本机执行");
    mode=selected;SharedPreferences.Editor saved=prefs.edit().putString("mode",mode);
    // Changing execution mode must not create or overwrite the user's sync preference.
    if(p.has("autoSync"))saved.putBoolean("enabled",p.optBoolean("autoSync"));saved.apply();
    if(p.has("autoSync")){if(autoSyncEnabled()){message="前台连通电脑后自动合并。";requestCheck();}else message="自动合并已关闭，可手动合并两端数据。";}
  }
  void setForeground(boolean active){foreground=active;if(active)requestCheck();}
  void requestCheck(){reconcileRequested.set(true);checked=0;tick();}
  JSONObject request(String path,JSONObject body)throws Exception {if(transport!=null)return transport.request(path,body);Net.Cancel cancel=new Net.Cancel();HttpURLConnection connection=null;try{connection=Net.connect(baseUrl+path,body==null?"GET":"POST",Net.headers("Content-Type","application/json","X-Novel-Client","studio"),body==null?null:body.toString().getBytes(StandardCharsets.UTF_8),cancel,true);try(InputStream in=connection.getInputStream()){return parse(new String(Net.read(in,48*1024*1024),StandardCharsets.UTF_8));}}finally{if(connection!=null)connection.disconnect();}}
  JSONObject through(String method,String route,JSONObject body)throws Exception {JSONObject response=request("/relay",obj("method",method,"route",route,"payload",body));if(response.optInt("status",500)>=400)throw new IllegalArgumentException(object(response,"body").optString("error","电脑未接受操作"));return object(response,"body");}
  boolean probe(){
    try{
      JSONObject response=request("/sync/status",null),writers=response.optJSONObject("writers");
      remoteWriters=writers==null?obj("gemini",true):writers;
      remoteWritingRevision=response.optString("writingRevision");
      remoteActive=response.optInt("active");remoteRevision=response.optString("revision");mainProvider=response.optString("mainProvider","codex");
      online=response.optBoolean("online")&&response.optInt("protocol")==1;
      if(!online)message="Tailscale 已连接，电脑工作室尚未启动；本机可以独立使用。";
      return online;
    }catch(Exception e){
      online=false;
      if(!running)message="电脑暂时离线，本机独立运行；已交给电脑的任务等待重连确认。";
      return false;
    }finally{checked=System.currentTimeMillis();}
  }
  void tick(){
    if(!foreground||running||polling.get())return;
    if(transport==null&&baseUrl.isEmpty()){checked=System.currentTimeMillis();return;}
    long elapsed=System.currentTimeMillis()-checked;
    if(elapsed<3000||elapsed<15000&&!hasRemotePending()||!polling.compareAndSet(false,true))return;
    worker.execute(()->{try{
      // A queued foreground check can become obsolete before its worker starts.
      if(!foreground)return;boolean wasOnline=online;if(!probe())return;if(hasRemotePending())pollRemote();
      if(!foreground||!autoSyncEnabled())return;
      if(studio.hasLocalWork()||remoteActive>0){message="有任务正在执行，完成后自动合并两端内容。";reconcileRequested.set(true);return;}
      boolean requested=reconcileRequested.getAndSet(false);
      if(!requested&&wasOnline&&System.currentTimeMillis()-lastSync<15000)return;
      if(prefs.getInt("utf8Repair",0)<1||libraryChanged()||writingChanged())synchronizeLibrary();
      else{error="";message="两端内容一致；有变化时自动合并。";}
    }catch(Exception e){error=clean(e);reconcileRequested.set(true);}finally{polling.set(false);}});
  }
  boolean hasRemotePending(){synchronized(studio.db){
    if(studio.db.hasPending(true))return true;
    // A crash can leave a receipt without its relay job. Recover these too.
    long version=studio.db.version("remote-request");
    if(version!=receiptVersion){
      uncertain=studio.db.all("remote-request").stream().anyMatch(r->Arrays.asList("sending","uncertain").contains(r.optString("status")));
      receiptVersion=version;
    }
    return uncertain;
  }}
  private long comparedVersion=-1;
  private String comparedRemote="";
  // Called by the single sync worker. Cache only a proven equality, keyed by both sides.
  boolean libraryChanged(){
    long version=studio.db.version("book","chapter","planning","memory","ledger","chat","sync-conflict","sync-base","sync-base-part");
    String revision=remoteRevision;
    if(version==comparedVersion&&revision.equals(comparedRemote))return false;
    JSONObject base=SyncBaseline.read(studio.db);
    if(base==null||!revision.equals(base.optString("revision"))||!equivalent(studio.db.shared(),array(base,"rows")))return true;
    comparedVersion=version;comparedRemote=revision;
    return false;
  }
  private boolean writingChanged(){
    return !remoteWritingRevision.isEmpty()&&(!prefs.getBoolean("writingHistoryRecovered",false)
      ||!remoteWritingRevision.equals(prefs.getString("writingRevision",""))
      ||!studio.db.writingStamp().equals(prefs.getString("writingStamp","")));
  }
  private byte[] transferWritingBlob(String hash,byte[] upload)throws Exception{
    if(!WritingArchive.validHash(hash))throw new IOException("续写请求标识无效");
    HttpURLConnection c=null;
    try{
      c=Net.connect(baseUrl+"/sync/writing/blob/"+hash,upload==null?"GET":"POST",Net.headers("X-Novel-Client","studio","Content-Type","application/octet-stream"),upload,new Net.Cancel(),true);
      try(InputStream in=c.getInputStream()){return Net.read(in,upload==null?WritingArchive.MAX_BLOB:8192);}
    }finally{if(c!=null)c.disconnect();}
  }
  void synchronizeWriting()throws Exception{
    Db db=studio.db;
    if(!prefs.getBoolean("writingHistoryRecovered",false)){
      message="正在恢复旧续写请求…";
      WritingArchive.recoverLocal(db);
      prefs.edit().putBoolean("writingHistoryRecovered",true).apply();
    }
    JSONObject remote=request("/sync/writing",null);
    Set<String> knownHashes=new HashSet<>();
    JSONArray requests=arr(),versions=arr();
    Set<String> remoteRequests=new HashSet<>(),remoteVersions=new HashSet<>();
    for(JSONObject r:list(array(remote,"requests"))){if(r.has("sha256"))knownHashes.add(r.optString("sha256"));remoteRequests.add(r.optString("id"));}
    for(JSONObject v:list(array(remote,"versions")))remoteVersions.add(v.optString("id"));
    message="正在同步续写请求和重写稿…";
    for(JSONObject r:db.all("write-request"))if(!remoteRequests.contains(r.optString("id"))){
      if(r.has("sha256")&&knownHashes.add(r.optString("sha256")))transferWritingBlob(r.optString("sha256"),WritingArchive.bytes(db,r));
      requests.put(r);
    }
    for(JSONObject v:db.all("chapter-version"))if(!remoteVersions.contains(v.optString("id")))versions.put(v);
    JSONObject combined=requests.length()+versions.length()==0?remote:request("/sync/writing",obj("requests",requests,"versions",versions));
    List<JSONObject> newRequests=list(array(combined,"requests")),newVersions=list(array(combined,"versions"));
    for(JSONObject r:newRequests){
      String hash=r.optString("sha256");int size=r.optInt("size");
      if(r.has("sha256")&&!WritingArchive.has(db,hash,size)){
        byte[] bytes=transferWritingBlob(hash,null);
        if(bytes.length!=size)throw new IOException("续写请求大小不符");
        WritingArchive.put(db,hash,bytes);
      }
    }
    db.tx(()->{
      for(JSONObject r:newRequests)if(db.get("write-request",r.optString("id"))==null)db.put("write-request",r);
      for(JSONObject v:newVersions)if(db.get("chapter-version",v.optString("id"))==null)db.put("chapter-version",v);
    });
    remoteWritingRevision=combined.optString("revision");
    prefs.edit().putString("writingRevision",remoteWritingRevision).putString("writingStamp",db.writingStamp()).apply();
  }
  static boolean equivalent(JSONArray a,JSONArray b){Map<String,String> left=new TreeMap<>(),right=new TreeMap<>();for(JSONObject row:list(a)){JSONObject value=copy(object(row,"value"));if(row.optString("kind").equals("book"))value.remove("syncRevision");left.put(row.optString("kind")+":"+row.optString("id"),Core.stable(value));}for(JSONObject row:list(b)){JSONObject value=copy(object(row,"value"));if(row.optString("kind").equals("book"))value.remove("syncRevision");right.put(row.optString("kind")+":"+row.optString("id"),Core.stable(value));}return left.equals(right);}
  String hash(File file)throws Exception {String key=file.getName()+":"+file.length()+":"+file.lastModified();synchronized(fileHashes){String existing=fileHashes.get(key);if(existing!=null)return existing;}MessageDigest digest=MessageDigest.getInstance("SHA-256");try(InputStream in=new FileInputStream(file)){byte[] block=new byte[32768];int n;while((n=in.read(block))>=0)digest.update(block,0,n);}String value=Updates.hex(digest.digest());synchronized(fileHashes){fileHashes.put(key,value);}return value;}
  void uploadMissing(JSONArray rows,JSONArray known)throws Exception {Set<String> names=new LinkedHashSet<>();for(JSONObject row:list(rows))if(row.optString("kind").equals("memory"))names.addAll(CharacterRefs.names(object(row,"value")));else if(row.optString("kind").equals("chapter")||row.optString("kind").equals("chat"))for(JSONObject img:list(array(object(row,"value"),"images")))names.add(img.optString("filename"));Map<String,JSONObject> remote=new HashMap<>();for(JSONObject image:list(known))remote.put(image.optString("name"),image);int index=0;for(String name:names){if(!name.matches(Backup.IMAGE))throw new IOException("图片文件名无效");File file=new File(context.getFilesDir(),"images/"+name);JSONObject existing=remote.get(name);if(!file.isFile()){if(existing!=null)continue;throw new IOException("本机缺少待上传图片："+name);}String digest=hash(file);if(existing!=null){if(!digest.equals(existing.optString("sha256")))throw new IOException("同名图片内容不同，未覆盖任一版本："+name);continue;}message="正在上传新增图片 · "+(++index);Net.Cancel cancel=new Net.Cancel();HttpURLConnection c=null;try{c=Net.connect(baseUrl+"/sync/image/"+name,"POST",Net.headers("Content-Type","application/octet-stream","X-Novel-Client","studio","X-Content-SHA256",digest),Files.readAllBytes(file.toPath()),cancel,true);try(InputStream in=c.getInputStream()){Net.read(in,65536);}}finally{if(c!=null)c.disconnect();}}}
  void download(JSONArray images)throws Exception {File directory=new File(context.getFilesDir(),"images");directory.mkdirs();int count=0;for(JSONObject image:list(images)){String name=image.optString("name");long size=image.optLong("size");if(!name.matches(Backup.IMAGE)||size<1||size>32*1024*1024||!image.optString("sha256").matches("[a-f0-9]{64}"))throw new IOException("同步图片清单无效");File file=new File(directory,name);if(file.isFile()){if(hash(file).equals(image.optString("sha256")))continue;throw new IOException("本机同名图片与电脑不同，已停止覆盖");}message="正在下载新增图片 · "+(++count)+"（已有图片不重复传输）";File temp=new File(directory,name+".sync");HttpURLConnection c=null;try{c=Net.connect(baseUrl+"/sync/image/"+name,"GET",Net.headers(),null,new Net.Cancel(),true);try(InputStream in=c.getInputStream();OutputStream out=new FileOutputStream(temp)){byte[] block=new byte[32768];int n;long read=0;while((n=in.read(block))>=0){read+=n;if(read>size)throw new IOException("图片长度不符");out.write(block,0,n);}}if(temp.length()!=size||!hash(temp).equals(image.optString("sha256")))throw new IOException("图片校验失败");Files.move(temp.toPath(),file.toPath(),StandardCopyOption.ATOMIC_MOVE);}finally{if(c!=null)c.disconnect();temp.delete();}}}
  void snapshot(JSONArray rows)throws Exception {File dir=new File(context.getFilesDir(),"sync-backups");dir.mkdirs();JSONArray backup=copy(rows);PlanningWebHistory.trimRows(backup,null);Files.write(new File(dir,"before-"+System.currentTimeMillis()+".json").toPath(),obj("format","zhangjian-library","version",1,"rows",backup).toString().getBytes(StandardCharsets.UTF_8));}
  JSONObject synchronizeLibrary()throws Exception {return synchronizeLibrary(null);}
  private JSONObject synchronizeLibrary(JSONObject choice)throws Exception {
    synchronized(studio){if(running)throw new IOException("同步正在进行，请稍候");if(studio.hasLocalWork())throw new IOException("请等待本机任务完成，再合并同步");running=true;}
    try{
      message="正在读取本机书架…";error="";JSONArray local,base;
      synchronized(studio){local=studio.db.shared();JSONObject previous=SyncBaseline.read(studio.db);base=previous==null?arr():array(previous,"rows");}
      if(choice!=null){message="正在保存冲突选择…";request("/sync/resolve",choice);}
      JSONArray recovered=SyncTextRecovery.recover(studio.db,local);
      message="正在比较两端数据…";JSONObject remote=request("/sync/snapshot",null);uploadMissing(recovered,array(remote,"images"));message="正在合并书架…";JSONObject result=request("/sync/merge",obj("deviceId",deviceId,"rows",recovered,"baseRows",base));JSONArray rows=array(result,"rows");validate(rows);download(array(result,"images"));if(!equivalent(local,rows))snapshot(local);
      message="正在保存书架…";
      Set<String> startingReferences=new HashSet<>();
      for(JSONObject row:list(local))if(row.optString("kind").equals("memory"))startingReferences.addAll(CharacterRefs.names(object(row,"value")));
      synchronized(studio){studio.db.tx(()->{
        for(JSONObject row:list(rows)){
          String kind=row.optString("kind"),id=row.optString("id");
          JSONObject value=object(row,"value"),old=studio.db.get(kind,id),toSave=row;
          if(kind.equals("memory")&&old!=null){
            JSONObject refs=copy(object(value,"characterRefs"));
            for(String filename:CharacterRefs.names(old))if(!startingReferences.contains(filename))
              set(refs,filename,object(old,"characterRefs").optString(filename));
            if(refs.length()>0&&!Core.same(refs,object(value,"characterRefs")))toSave=merge(row,obj("value",merge(value,obj("characterRefs",refs))));
          }
          if(Core.same(old,object(toSave,"value")))continue;
          if(kind.equals("memory")&&old!=null)studio.db.put("memory-version",merge(old,obj("id",String.valueOf(old.optInt("version")))));
          studio.db.putRow(toSave);
        }
        SyncBaseline.write(studio.db,obj("id","library","rows",rows,"revision",result.optString("revision")));
      });}
      if(writingChanged())synchronizeWriting();
      lastSync=System.currentTimeMillis();remoteRevision=result.optString("revision");prefs.edit().putLong("lastSync",lastSync).putInt("utf8Repair",1).apply();int conflicts=result.optInt("conflicts"),branches=array(result,"branches").length();message="两端已合并"+(branches>0?"；保留了 "+branches+" 条手机分支":"")+(conflicts>0?"；旧冲突将在电脑服务更新后自动处理":"");return status();
    }catch(Exception e){error=clean(e);message="同步未完成，已有本机数据保留；可重连后继续。";throw e;}finally{running=false;}
  }
  static void validate(JSONArray rows)throws Exception {Set<String> ids=new HashSet<>();for(JSONObject row:list(rows)){String kind=row.optString("kind"),id=row.optString("id");JSONObject value=row.optJSONObject("value");if(!KINDS.contains(kind)||!id.matches("[A-Za-z0-9:_-]{1,160}")||value==null||!value.optString("id").equals(id)||!ids.add(kind+":"+id))throw new IOException("同步数据格式无效");if(kind.equals("memory"))CharacterRefs.validate(value);if(kind.equals("chapter")||kind.equals("chat"))for(JSONObject img:list(array(value,"images")))if(!img.optString("filename").matches(Backup.IMAGE))throw new IOException("同步图片文件名无效");}}
  JSONObject resolve(JSONObject p)throws Exception {synchronizeLibrary(p);return status();}
  JSONObject submit(JSONObject p)throws Exception {
    String request=required(p,"requestId",128);JSONObject previous=studio.db.get("remote-request",request);if(previous!=null){if(!probe())throw new Uncertain("这次任务已尝试交给电脑，断线时不会由手机重做；重连后可确认。");pollRemote();JSONObject saved=studio.db.get("remote-request",request);if(saved!=null&&!saved.optString("jobId").isEmpty()){JSONObject job=studio.db.get("job",saved.optString("jobId"));if(job!=null)return job;}}
    JSONObject submitted=previous!=null?previous.optJSONObject("params"):null;
    if(submitted!=null)p=copy(submitted);
    String type=p.optString("type"),model=p.optString("model","gemini");
    boolean writing=Arrays.asList("write","plan","rewrite").contains(type);
    boolean web=Boolean.TRUE.equals(p.opt("webResearch"));
    if(writing&&!Core.isGemini(model)&&!model.equals("cpa"))throw new IllegalArgumentException("请选择 Google Gemini 或 CPA Opus 4.6");
    if(writing&&p.has("thinkingLevel"))Core.requestedThinking(p,type.equals("plan"));
    if(web&&(!type.equals("plan")||!Core.isGemini(model)))throw new IllegalArgumentException("联网构思需要选择 Gemini");
    if(previous==null){
      boolean localWork=studio.hasLocalWork();
      if(writing&&model.equals("cpa")&&localWork&&usingComputer())throw new IllegalArgumentException("请等待本机任务完成，再交给电脑上的 CPA Opus 4.6");
      if(mode.equals("phone")||localWork||!probe())return studio.enqueue(type,p);
      if(web&&!remotePlanningWeb())throw new IllegalArgumentException("当前电脑服务暂不支持联网构思，可在设置中切换到本机执行");
      if(type.equals("rewrite")&&!remoteChapterRewrite())throw new IllegalArgumentException("电脑暂不支持章节重写，可切换到手机本机执行");
      if(writing&&!remoteWriterAvailable(model))throw new IllegalArgumentException(model.equals("cpa")?"电脑上的 CPA Opus 4.6 暂不可用，请检查 CPA 后重试":"电脑上的 Gemini 模型暂不可用");
      synchronizeLibrary();
      if(array(status(),"conflicts").length()>0)throw new IOException("仍有旧同步冲突，请先更新电脑同步服务");
    }
    if(writing)set(p,"model",model);
    set(p,"mobileDeviceId",deviceId);String pendingId="relay-"+request;JSONObject pending=obj("id",pendingId,"type",type,"bookId",p.optString("bookId",null),"params",p,"remoteRequestId",request,"status","running","executor","computer","created",now(),"started",now(),"partial","","progress","正在向电脑提交；断线后不会在本机重复执行","result",null);synchronized(studio){if(previous==null&&p.has("bookId")&&writing)studio.requireIdle(p.optString("bookId"));studio.db.put("remote-request",obj("id",request,"status","sending","pendingId",pendingId,"params",p));studio.db.put("job",pending);}
    try{JSONObject response=request("/relay",obj("method","POST","route","/api/jobs","payload",p));int code=response.optInt("status",500);JSONObject job=object(response,"body");if(code>=400){studio.patch(pendingId,obj("status","failed","ended",now(),"error",job.optString("error","电脑未接受任务")));studio.db.put("remote-request",obj("id",request,"status","rejected","pendingId",pendingId));throw new IllegalArgumentException(job.optString("error","电脑未接受任务"));}if(!job.optString("id").matches("[A-Za-z0-9-]{1,100}")||!job.optString("requestId").equals(request))throw new IOException("电脑未返回匹配的任务编号");saveRemote(job);studio.db.remove("job",pendingId);studio.db.put("remote-request",obj("id",request,"status","accepted","jobId",job.optString("id")));return merge(job,obj("executor","computer"));
    }catch(IllegalArgumentException e){throw e;}catch(Exception e){studio.patch(pendingId,obj("progress","电脑接收状态待确认；重连后按原请求查找","remoteOffline",true));studio.db.put("remote-request",obj("id",request,"status","uncertain","pendingId",pendingId,"params",p));throw new Uncertain("电脑响应未确认，这次任务不会转到本机重做。重连后可确认，原输入仍保留。");}
  }
  void saveRemote(JSONObject job){if(job.optString("id").isEmpty())return;studio.db.put("job",merge(job,obj("executor","computer","remoteOffline",false)));String request=job.optString("requestId");JSONObject receipt=studio.db.get("remote-request",request);if(receipt!=null){studio.db.remove("job",receipt.optString("pendingId","relay-"+request));studio.db.put("remote-request",obj("id",request,"status","accepted","jobId",job.optString("id")));}}
  JSONObject jobAction(String id,String action,JSONObject p)throws Exception {JSONObject job=studio.db.get("job",id);if(job==null||!job.optString("executor").equals("computer"))return null;if(!probe())throw new IOException("这项任务在电脑执行，重连后才能停止或重试；手机不会另起一份。");if(id.startsWith("relay-")){pollRemote();JSONObject receipt=studio.db.get("remote-request",job.optString("remoteRequestId",job.optString("requestId")));if(receipt==null||receipt.optString("jobId").isEmpty())throw new IOException("电脑仍未确认任务编号，请保留该任务并稍后重连");id=receipt.optString("jobId");}try{JSONObject result=through("POST","/api/jobs/"+id+"/"+action,p);if(result.has("type"))saveRemote(result);else pollRemote();return result;}catch(IllegalArgumentException e){throw e;}catch(Exception e){throw new Uncertain("电脑尚未确认操作，重连后按原请求确认；不会在手机重复执行。");}}
  void pollRemote()throws Exception {JSONArray jobs=arr(),requests=arr();for(JSONObject j:studio.db.pendingJobs())if(j.optString("executor").equals("computer")&&Studio.pending(j)&&!j.optString("id").startsWith("relay-"))jobs.put(j.optString("id"));for(JSONObject r:studio.db.all("remote-request")){JSONObject job=studio.db.get("job",r.optString("jobId"));if(Arrays.asList("sending","uncertain").contains(r.optString("status"))||(job!=null&&Studio.pending(job)))requests.put(r.optString("id"));}JSONObject result=request("/sync/poll",obj("jobIds",jobs,"requestIds",requests));Set<String> changedBooks=new HashSet<>();
    for(JSONObject job:list(array(result,"jobs"))){JSONObject previous=studio.db.get("job",job.optString("id"));if(previous==null||!previous.optString("status").equals(job.optString("status"))||array(object(previous,"result"),"images").length()!=array(object(job,"result"),"images").length()){String book=job.optString("bookId","");if(!book.isEmpty()&&!book.equals("null"))changedBooks.add(book);}saveRemote(job);}
    for(String id:changedBooks){JSONObject detail=through("GET","/api/books/"+id,obj());if(studio.db.get("book",id)==null)studio.db.put("book",object(detail,"book"));for(JSONObject chapter:list(array(detail,"chapters"))){JSONObject existing=studio.db.get("chapter",chapter.optString("id"));if(existing==null)studio.db.put("chapter",chapter);else if(existing.optString("text").equals(chapter.optString("text"))){Map<String,JSONObject> images=new LinkedHashMap<>();for(JSONObject image:list(array(existing,"images")))images.put(image.optString("id"),image);for(JSONObject image:list(array(chapter,"images")))images.put(image.optString("id"),image);studio.db.put("chapter",set(existing,"images",of(images.values())));}}for(JSONObject round:list(array(detail,"planning")))if(studio.db.get("planning",round.optString("id"))==null)studio.db.put("planning",round);}
    for(JSONObject receipt:list(array(result,"receipts")))if(receipt.optString("status").equals("rejected")){JSONObject local=studio.db.get("remote-request",receipt.optString("id"));if(local!=null&&!local.optString("pendingId").isEmpty()){studio.patch(local.optString("pendingId"),obj("status","failed","error",receipt.optString("error","电脑未接受请求"),"ended",now()));studio.db.put("remote-request",merge(local,obj("status","rejected")));}}
  }
}
