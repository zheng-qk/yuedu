package cn.zhangjian.studio;
import android.app.Instrumentation;import android.content.Intent;import android.os.*;import java.util.concurrent.*;import java.util.concurrent.atomic.AtomicReference;import org.json.*;import static cn.zhangjian.studio.Json.*;

/** Emulator only: persisted synthetic chunks, actual bridge and WebView polling; no model jobs are submitted. */
public final class DeviceStreamUiChecks extends Instrumentation {
  Studio studio;MainActivity activity;JSONArray previous;int checks;boolean probe;String text="";
  public void onCreate(Bundle args){probe="true".equals(args.getString("probe"));start();}
  void check(boolean value,String label){if(!value)throw new AssertionError(label);checks++;}
  String js(String source)throws Exception{CountDownLatch done=new CountDownLatch(1);AtomicReference<String> value=new AtomicReference<>();runOnMainSync(()->activity.web.evaluateJavascript(source,r->{value.set(r);done.countDown();}));if(!done.await(8,TimeUnit.SECONDS))throw new AssertionError("WebView timed out");return value.get();}
  void until(String source)throws Exception{long end=System.currentTimeMillis()+20000;while(!"true".equals(js(source))){if(System.currentTimeMillis()>end)throw new AssertionError("UI did not settle: "+source);Thread.sleep(100);}}
  void click(String selector)throws Exception{js("document.querySelector("+JSONObject.quote(selector)+").click()");}
  String paragraphs(int from,int count){StringBuilder out=new StringBuilder();for(int i=from;i<from+count;i++)out.append("第 ").append(i).append(" 段：雨后的街道渐渐安静下来，两人沿着河边慢慢走。树影落在脚边，晚风带来清新的凉意。\n\n");return out.toString();}
  void append(int from)throws Exception{text+=paragraphs(from,10);studio.patch("stream-ui-job",obj("partial",text));until("document.querySelector('#live-text')?.textContent.includes('第 "+(from+9)+" 段')");Thread.sleep(150);}
  public void onStart(){Bundle result=new Bundle();int code=0;try{
    if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator only");
    getTargetContext().getSharedPreferences("computer-sync",0).edit().putBoolean("enabled",false).putString("mode","phone").commit();studio=Studio.get(getTargetContext());studio.sync.setForeground(false);previous=studio.db.exportAll();studio.db.importAll(arr());studio.initialize();
    studio.db.put("book",obj("id","stream-ui-book","title","流式阅读测试","stage","writing","premise","只读测试","epoch","test"));studio.db.put("chapter",obj("id","saved-chapter","bookId","stream-ui-book","number",1,"title","已完成章节","text","已经保存的章节正文。","images",arr(),"model","gemini"));
    activity=(MainActivity)startActivitySync(new Intent(getTargetContext(),MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));until("!!document.querySelector('[data-page=library]')");
    js("window.__oldPage=true;localStorage.setItem('page','library');localStorage.removeItem('book');location.reload()");until("!window.__oldPage && !!document.querySelector('[data-book=stream-ui-book]')");
    // Observe bridge replies, including scheduled polls captured before this test.
    js("window.__counts={state:0,revision:0};window.__deliver=window.__nativeResult;window.__nativeResult=(id,code,body)=>{const data=JSON.parse(body);if(data.books&&data.mobile)window.__counts.state++;if(data.revision)window.__counts.revision++;window.__deliver(id,code,body)}");
    until("window.__counts.revision>=2");
    check("0".equals(js("window.__counts.state")),"idle reader should not reload entire state");
    result.putString("idlePolls",js("window.__counts"));
    text="第二章\n\n"+paragraphs(1,35);studio.db.put("job",obj("id","stream-ui-job","bookId","stream-ui-book","type","write","status","running","created",now(),"partial",text,"params",obj("model","gemini","instruction","synthetic fixture")));
    click("[data-book=stream-ui-book]");until("document.querySelector('#live-text')?.textContent.includes('第 35 段')");
    JSONArray drift=arr();int next=36;
    for(double fraction:new double[]{0.0,0.45,1.0}){
      js("window.scrollTo(0,(document.documentElement.scrollHeight-innerHeight)*"+fraction+")");Thread.sleep(150);js("window.__streamY=scrollY;window.__streamNode=document.querySelector('#live-text').firstChild");append(next);next+=10;
      double delta=Double.parseDouble(js("scrollY-window.__streamY"));boolean retained="true".equals(js("document.querySelector('#live-text').firstChild===window.__streamNode"));drift.put(obj("position",fraction,"delta",delta,"textNodeRetained",retained));
      if(!probe){check(Math.abs(delta)<2,"stream moves viewport at "+fraction+": "+delta);check(retained,"stream replaced existing text node");}
    }
    js("(()=>{window.scrollTo(0,1100);const r=document.createRange(),n=document.querySelector('#live-text').firstChild;r.setStart(n,10);r.setEnd(n,35);getSelection().removeAllRanges();getSelection().addRange(r);window.__selected=getSelection().toString()})()");append(next);next+=10;
    boolean selected="true".equals(js("getSelection().toString()===window.__selected"));result.putBoolean("selectionRetained",selected);if(!probe)check(selected,"stream clears reading selection");js("getSelection().removeAllRanges()");
    result.putString("positions",drift.toString());
    if(probe){
      js("window.scrollTo(0,1300);window.__rerenderY=scrollY");studio.db.put("book",set(studio.book("stream-ui-book"),"title","流式阅读测试 · 更新"));until("document.querySelector('.page-head h1').textContent.includes('更新')");until("document.querySelector('#live-text')?.textContent.includes('第 "+(next-1)+" 段')");
      result.putDouble("statusRenderDrift",Double.parseDouble(js("scrollY-window.__rerenderY")));
    }
    if(!probe){
      js("window.scrollTo(0,900);window.__stationaryY=scrollY;window.__stationaryNode=document.querySelector('#live-text').firstChild");Thread.sleep(2300);
      check("true".equals(js("Math.abs(scrollY-window.__stationaryY)<2 && document.querySelector('#live-text').firstChild===window.__stationaryNode")),"unchanged poll must not replace text or move viewport");
      js("(()=>{window.scrollTo(0,1300);window.__rerenderY=scrollY;const el=document.querySelector('#live-text'),b=el.getBoundingClientRect(),c=document.caretRangeFromPoint(b.left+b.width/2,100),r=document.createRange();r.setStart(c.startContainer,c.startOffset);window.__readingWords=r.startContainer.data.slice(r.startOffset,r.startOffset+64);window.__readingOffset=r.startOffset;r.setEnd(r.startContainer,r.startOffset+1);window.__readingTop=r.getBoundingClientRect().top;window.__anchorBefore={y:scrollY,offset:r.startOffset,boxTop:b.top,boxWidth:b.width,length:el.textContent.length,font:getComputedStyle(el).font,line:getComputedStyle(el).lineHeight,wordTop:window.__readingTop}})()");studio.db.put("book",set(studio.book("stream-ui-book"),"title","流式阅读测试 · 更新"));until("document.querySelector('.page-head h1').textContent.includes('更新')");until("document.querySelector('#live-text')?.textContent.includes('第 "+(next-1)+" 段')");
      result.putDouble("statusRenderScrollChange",Double.parseDouble(js("scrollY-window.__rerenderY")));
      result.putString("anchorBefore",js("window.__anchorBefore"));result.putString("anchorAfter",js("(()=>{const el=document.querySelector('#live-text'),b=el.getBoundingClientRect(),n=el.firstChild;return {y:scrollY,boxTop:b.top,boxWidth:b.width,length:n.length,firstMatch:n.data.indexOf(window.__readingWords),originalOffset:window.__readingOffset,exact:n.data.startsWith(window.__readingWords,window.__readingOffset),font:getComputedStyle(el).font,line:getComputedStyle(el).lineHeight}})()"));
      String readingDrift=js("(()=>{const n=document.querySelector('#live-text').firstChild,i=n.data.indexOf(window.__readingWords);const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);return r.getBoundingClientRect().top-window.__readingTop})()");result.putDouble("statusRenderWordDrift",Double.parseDouble(readingDrift));check(Math.abs(Double.parseDouble(readingDrift))<2,"unrelated status render moves current reading words: "+readingDrift);
      click(".chapter-pagination [aria-label=上一章]");until("document.querySelector('#chapter-select').value==='saved-chapter'");text+=paragraphs(next,10);studio.patch("stream-ui-job",obj("partial",text));Thread.sleep(2300);
      check("true".equals(js("!document.querySelector('#live-text') && document.querySelector('.chapter .prose').textContent.includes('已经保存的章节正文')")),"late stream update replaces selected saved chapter");
      js("document.querySelector('#chapter-select').value='';document.querySelector('#chapter-select').dispatchEvent(new Event('change',{bubbles:true}))");until("document.querySelector('#live-text')?.textContent.includes('第 "+(next+9)+" 段')");
      check(studio.db.all("job").size()==1&&studio.db.get("job","stream-ui-job").optString("status").equals("running"),"reading operations resubmitted or stopped the task");
      js("(()=>{window.scrollTo(0,1500);const el=document.querySelector('#live-text'),b=el.getBoundingClientRect(),c=document.caretRangeFromPoint(b.left+b.width/2,100),r=document.createRange();r.setStart(c.startContainer,c.startOffset);window.__readingWords=r.startContainer.data.slice(r.startOffset,r.startOffset+64);r.setEnd(r.startContainer,r.startOffset+1);window.__readingTop=r.getBoundingClientRect().top})()");
      studio.db.put("chapter",obj("id","finished-chapter","bookId","stream-ui-book","number",2,"title","第二章","text",text,"images",arr(),"model","gemini","jobId","stream-ui-job"));studio.patch("stream-ui-job",obj("status","done","chapterId","finished-chapter","ended",now()));until("!document.querySelector('#live-text') && document.querySelector('#chapter-select').value==='finished-chapter'");
      check("true".equals(js("(()=>{const n=document.querySelector('.chapter .prose').firstChild,i=n.data.indexOf(window.__readingWords);if(i<0)return false;const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);return Math.abs(r.getBoundingClientRect().top-window.__readingTop)<2})()")),"completion and draft heading removal move the words currently being read");
      check(studio.db.all("job").size()==1,"completion view creates no extra requests");
      studio.db.put("chapter-version",obj("id","alternate-ui","bookId","stream-ui-book","chapterId","finished-chapter","number",2,"title","新的章节名","text","新的章节名\n\n重写稿正文。","model","gemini-carbon","created",now(),"nextOptions",arr(obj("title","新方向","text","从重写稿细节延续。"),obj("title","备选方向","text","保留另一条情节选项。"))));
      studio.db.put("book",set(studio.book("stream-ui-book"),"title","流式阅读测试 · 版本已保存"));
      until("document.querySelector('.page-head h1')?.textContent.includes('版本已保存')");click("[data-action=rewrite-chapter]");
      check("true".equals(js("[...document.querySelectorAll('#rewrite-model option')].map(o=>o.value).join(',')==='gemini,gemini-helium,gemini-hydrogen,gemini-neon'")),"mobile rewrite offers Argon, Helium, Hydrogen and Neon");
      js("window.__choose=(id,v)=>{const el=document.getElementById(id);el.value=v;el.dispatchEvent(new Event('change',{bubbles:true}))};window.__choose('rewrite-model','gemini-helium')");
      check("true".equals(js("[...document.querySelectorAll('#rewrite-thinking option')].map(o=>o.value).join(',')==='MINIMAL,LOW,MEDIUM,HIGH,XHIGH'")),"all Helium levels available");
      js("window.__choose('rewrite-thinking','XHIGH');window.__choose('rewrite-model','gemini')");
      check("true".equals(js("!document.querySelector('#rewrite-thinking option[value=XHIGH]')&&document.querySelector('#rewrite-thinking').value==='MEDIUM'")),"Argon has no XHigh");
      js("window.__choose('rewrite-model','gemini-helium')");
      check("true".equals(js("new FormData(document.querySelector('#rewrite-form')).get('thinkingLevel')==='XHIGH'")),"selected reasoning restored and submitted");
      click("[data-action=read-rewrite]");until("document.querySelector('#dialog .draft-reader')?.textContent.includes('重写稿正文')");
      click("[data-action=chapter-mainline][data-version=alternate-ui]");until("document.querySelector('.chapter .prose')?.textContent.includes('重写稿正文')");
      check(studio.db.get("chapter","finished-chapter").optString("text").equals(text),"selecting a rewrite leaves the original chapter stored");
      until("!!document.querySelector('#dialog #rewrite-form')");click("#dialog [data-action=close]");click("[data-action=quick-write]");
      check("true".equals(js("document.querySelector('#dialog .next-options')?.textContent.includes('从重写稿细节延续')")),"续写 input displays the chosen version's next options");
      click("#dialog [data-action=close]");click("[data-action=rewrite-chapter]");click("[data-action=chapter-mainline][data-version='']");
      until("document.querySelector('.chapter .prose')?.textContent.includes('第 35 段')");click("#dialog [data-action=close]");
      check(studio.db.get("chapter-version","alternate-ui")!=null&&studio.db.all("job").size()==1,"reverting keeps the rewrite and creates no model job");
      // A sticky, focused composer below the stream must not become the scroll
      // anchor and drag the reader down as the reply grows above it.
      studio.db.remove("chapter","saved-chapter");studio.db.remove("chapter","finished-chapter");studio.db.put("book",set(studio.book("stream-ui-book"),"stage","planning"));
      text="## 构思要点\n\n- **人物**：一起回家\n- 场景：街角\n\n"+text;
      studio.patch("stream-ui-job",obj("type","plan","status","running","partial",text,"params",obj("model","gemini","message","synthetic planning fixture","webResearch",true)));
      until("!!document.querySelector('#planning-form') && !!document.querySelector('#live-text h2') && document.querySelector('#live-text').textContent.includes('第 "+(next+9)+" 段')");
      check("true".equals(js("new FormData(document.querySelector('#planning-form')).get('webResearch')==='on'")),"the mobile composer submits with web ability by default");
      check("true".equals(js("Array.from(document.querySelectorAll('.chat-label')).some(n=>n.textContent.includes('正在构思（可联网）'))")),"the running job indicates web is available");
      click("#planning-web");
      check("true".equals(js("!new FormData(document.querySelector('#planning-form')).has('webResearch') && JSON.parse(localStorage.getItem('drafts'))['plan-web:stream-ui-book']===false")),"turning web off removes it from the submission and saves the draft choice");
      click("#planning-web");js("document.querySelector('#planning-web').blur()");
      check("true".equals(js("document.querySelector('#live-text h2')?.textContent==='构思要点' && document.querySelector('#live-text li strong')?.textContent==='人物'")),"live planning replies render headings, bullets and emphasis");
      js("document.querySelector('#planning-message').focus()");Thread.sleep(500);
      js("window.scrollTo(0,1200);window.__planningY=scrollY;window.__planningNode=document.querySelector('#live-text').firstChild");next+=10;append(next);
      check("true".equals(js("Math.abs(scrollY-window.__planningY)<2 && document.querySelector('#live-text').firstChild===window.__planningNode")),"focused planning composer drags reader while stream grows");
      js("document.querySelector('#planning-message').blur();window.scrollTo(0,document.documentElement.scrollHeight-innerHeight);window.__planningY=scrollY");next+=10;append(next);
      check("true".equals(js("Math.abs(scrollY-window.__planningY)<2")),"planning stream follows bottom automatically");
      studio.db.put("planning",obj("id","saved-plan","bookId","stream-ui-book","number",1,"user","**用户方向**","assistant",text,"model","gemini","created",now(),"webResearch",obj("searched",true,"read",true)));
      studio.patch("stream-ui-job",obj("status","done","result",obj("planningId","saved-plan")));
      until("!document.querySelector('#live-text') && document.querySelector('#planning-history .planning-markdown h2')?.textContent==='构思要点'");
      check("true".equals(js("document.querySelector('#planning-history .user strong')?.textContent==='用户方向'")),"saved planning renders user Markdown as well as the response");
      studio.db.put("book",set(studio.book("stream-ui-book"),"stage","writing"));
      until("!!document.querySelector('[data-action=planning-history]')");click("[data-action=planning-history]");
      check("true".equals(js("document.querySelector('#dialog .planning-markdown h2')?.textContent==='构思要点'")),"archived planning keeps Markdown rendering in the chapter reader's dialog");
    }
    result.putInt("passed",checks);result.putInt("modelRequests",0);result.putString("result",probe?"MEASURED: current streaming scroll behaviour":"PASS: streamed reading holds viewport and selection across appends, polls, render and manual chapter navigation");
  }catch(Throwable e){code=1;result.putString("result","FAIL: "+clean(e));result.putInt("passedBeforeFailure",checks);}
  finally{if(studio!=null){studio.sync.setForeground(false);if(previous!=null)studio.db.tx(()->{studio.db.getWritableDatabase().delete("objects",null,null);for(JSONObject row:list(previous))studio.db.putRow(row);});}}
  finish(code,result);}
}
