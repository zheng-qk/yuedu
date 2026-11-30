package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.content.Intent;
import android.content.ClipboardManager;
import android.content.Context;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.MotionEvent;
import java.io.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Dedicated emulator only, with Wi-Fi and mobile data disabled before launch. No model submissions. */
public final class DeviceUiChecks extends Instrumentation {
  MainActivity activity;Studio studio;JSONArray previous;int checks;
  public void onCreate(Bundle args){start();}
  void check(boolean value,String label){if(!value)throw new AssertionError(label);checks++;}
  String js(String source)throws Exception {CountDownLatch done=new CountDownLatch(1);AtomicReference<String> value=new AtomicReference<>();runOnMainSync(()->activity.web.evaluateJavascript(source,result->{value.set(result);done.countDown();}));if(!done.await(8,TimeUnit.SECONDS))throw new AssertionError("WebView callback timed out");return value.get();}
  void until(String source)throws Exception {long end=System.currentTimeMillis()+20000;while(!"true".equals(js(source))){if(System.currentTimeMillis()>end)throw new AssertionError("UI did not settle: "+source);Thread.sleep(100);}}
  void click(String selector)throws Exception {js("document.querySelector("+JSONObject.quote(selector)+").click()");}
  void tap(String selector)throws Exception {JSONObject point=parse(js("(()=>{const r=document.querySelector("+JSONObject.quote(selector)+").getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth}})()"));int[] screen=new int[2];runOnMainSync(()->activity.web.getLocationOnScreen(screen));float scale=(float)activity.web.getWidth()/(float)point.optDouble("width"),x=screen[0]+(float)point.optDouble("x")*scale,y=screen[1]+(float)point.optDouble("y")*scale;long at=SystemClock.uptimeMillis();sendPointerSync(MotionEvent.obtain(at,at,MotionEvent.ACTION_DOWN,x,y,0));sendPointerSync(MotionEvent.obtain(at,at+60,MotionEvent.ACTION_UP,x,y,0));waitForIdleSync();}
  void shot(String name)throws Exception {Thread.sleep(250);File dir=new File(getTargetContext().getExternalFilesDir(null),"ui-checks");dir.mkdirs();Bitmap bitmap=getUiAutomation().takeScreenshot();if(bitmap==null)throw new AssertionError("Screenshot unavailable");try(OutputStream out=new FileOutputStream(new File(dir,name+".png"))){bitmap.compress(Bitmap.CompressFormat.PNG,100,out);}bitmap.recycle();}
  public void onStart(){Bundle result=new Bundle();int code=0;try{
    if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator-only checks");
    getTargetContext().getSharedPreferences("computer-sync",0).edit().putBoolean("enabled",false).putString("mode","phone").commit();
    studio=Studio.get(getTargetContext());studio.sync.setForeground(false);previous=studio.db.exportAll();studio.db.importAll(arr());studio.initialize();
    studio.db.put("book",obj("id","ui-book","title","雨后的小城","premise","在平凡的日子里，写下相伴的故事。","stage","writing","epoch","ui-epoch","style","自然克制","created",now()));
    studio.db.put("chapter",obj("id","ui-chapter","bookId","ui-book","number",1,"title","雨停以后","text","雨停以后\n\n雨停了，路灯把湿漉漉的街道照得柔软。丫丫收起伞，站在球馆门口，听见身后有人叫她的名字。\n\n邦邦提着两杯温热的豆浆走来。两人沿着街边慢慢往前走，一句话也没有急着说。\n\n风从树叶之间穿过，带来一点清新的凉意。她忽然想，这样一个普通的傍晚，也值得好好记住。","images",arr(),"created",now(),"model","gemini"));
    studio.db.put("chapter",obj("id","ui-chapter-2","bookId","ui-book","number",2,"title","街角的灯光","text","街角的灯光\n\n第二章正文。两人走进了街角的小店。","images",arr(),"created",now(),"model","gemini"));
    studio.db.put("chapter",obj("id","ui-chapter-3","bookId","ui-book","number",3,"title","回家之前","bodyTitle","旧的第三章标题","titleSource","agent","text","## 旧的第三章标题\n\n第三章正文。雨后的风吹过街道，远处的灯一盏盏亮了。","images",arr(),"created",now(),"model","gemini"));
    StringBuilder longText=new StringBuilder(studio.db.get("chapter","ui-chapter-3").optString("text"));for(int i=0;i<50;i++)longText.append("\n\n沿着河边慢慢走，树影落在脚边，晚风吹过身旁。两人聊着平常的事，路灯把回家的路照亮。");studio.db.put("chapter",set(studio.db.get("chapter","ui-chapter-3"),"text",longText.toString()));
    studio.db.put("chapter",set(studio.db.get("chapter","ui-chapter-3"),"nextOptions",arr(obj("title","雨后的来信","text","一封旧友来信打破平静。两人边做晚饭边商量回信，从不同意见中了解彼此，最后决定一起赴约。"),obj("title","周末的小旅行","text","两人临时决定出门，途中因小雨改变行程。在陌生街区发现小店，把原定的计划变成自在的一天。"))));
    for(int i=0;i<147;i++)studio.db.put("ledger",obj("id",String.format("request-%03d",i),"created",now(),"model","gemini","kind","chapter","status","done","usage",obj("input_tokens",1000+i,"output_tokens",500),"cost",obj("usd",0.0123,"basis","estimate")));
    check(studio.db.ledgerPage(0).optInt("total")==147&&array(studio.db.ledgerPage(0),"items").length()==30,"native history returns bounded first page");
    check(array(studio.db.ledgerPage(4),"items").length()==27&&studio.db.ledgerPage(999).optInt("page")==4,"native history reaches oldest records beyond preview and clamps page");
    activity=(MainActivity)startActivitySync(new Intent(getTargetContext(),MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    until("!!document.querySelector('[data-action=theme]')");
    js("window.__oldUiPage=true;localStorage.setItem('page','library');localStorage.removeItem('book');localStorage.removeItem('novel-dismissed-image-notices');location.reload()");until("!window.__oldUiPage && !!document.querySelector('[data-book=ui-book]')");
    click("[data-book=ui-book]");until("!!document.querySelector('.next-chapter-float')");
    String network=Background.networkStatus(getTargetContext());
    if(network.equals("offline")||network.equals("direct"))check("true".equals(js("document.querySelector('.mobile-network-notice')?.textContent.includes('"+(network.equals("offline")?"没有可用网络":"未检测到 VPN")+"')")),"phone mode shows the system's network warning");
    check("true".equals(js("!document.querySelector('#write-form') && !!document.querySelector('.reader')")),"reading page starts with prose and no inline writer");
    check("true".equals(js("document.querySelector('#chapter-select').value==='ui-chapter-3' && document.querySelector('.chapter-switch [aria-label=下一章]').disabled && document.querySelector('.chapter-pagination [aria-label=下一章]').disabled")),"last saved chapter disables both next buttons");
    check("true".equals(js("document.querySelector('.chapter h2').textContent==='回家之前' && document.querySelector('.chapter .prose').textContent.includes('第三章正文') && !document.querySelector('.chapter .prose').textContent.includes('旧的第三章标题')")),"generated title is shown once and original prose remains readable");
    if("\"dark\"".equals(js("document.documentElement.dataset.theme")))click("[data-action=theme]");
    js("window.__floatTop=document.querySelector('.reader-controls').getBoundingClientRect().top");
    for(double fraction:new double[]{0.3,0.7,1.0}){js("window.scrollTo(0,(document.documentElement.scrollHeight-innerHeight)*"+fraction+")");until("scrollY>800");check("true".equals(js("(()=>{const bar=document.querySelector('.reader-controls'),r=bar.getBoundingClientRect(),nav=document.querySelector('.sidebar').getBoundingClientRect(),pager=document.querySelector('.chapter-pagination').getBoundingClientRect(),write=document.querySelector('.next-chapter-float').getBoundingClientRect();return getComputedStyle(bar).position==='fixed'&&Math.abs(r.top-window.__floatTop)<2&&r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=nav.top&&pager.right<write.left&&document.querySelector('.reader-toolbar').getBoundingClientRect().bottom<0})()")),"floating chapter controls remain visible through long chapter scroll "+fraction);}
    js("window.scrollTo(0,(document.documentElement.scrollHeight-innerHeight)*0.5)");until("scrollY>800");shot("reader-middle-day");
    click("[data-action=theme]");until("document.documentElement.dataset.theme==='dark'");shot("reader-middle-night");
    js("document.querySelector('#narration-player').hidden=false;document.body.classList.add('has-narration')");
    check("true".equals(js("document.querySelector('#narration-player').getBoundingClientRect().bottom<document.querySelector('.reader-controls').getBoundingClientRect().top")),"narration panel does not cover floating chapter controls");
    js("document.querySelector('#narration-player').hidden=true;document.body.classList.remove('has-narration')");
    click(".chapter-pagination [aria-label=上一章]");until("document.querySelector('#chapter-select').value==='ui-chapter-2'");
    check("true".equals(js("document.querySelector('.chapter h2').textContent==='街角的灯光' && document.querySelector('.chapter .prose').textContent.includes('第二章正文')")),"floating previous arrow changes chapter title and text together from mid chapter");
    click(".chapter-pagination [aria-label=上一章]");until("document.querySelector('#chapter-select').value==='ui-chapter'");
    check("true".equals(js("document.querySelector('.chapter-switch [aria-label=上一章]').disabled && document.querySelector('.chapter-pagination [aria-label=上一章]').disabled")),"first chapter disables both previous buttons");
    click(".chapter-pagination [aria-label=下一章]");until("document.querySelector('#chapter-select').value==='ui-chapter-2'");
    check("true".equals(js("document.querySelector('.chapter-pagination span').textContent==='2 / 3'")),"bottom next arrow updates chapter counter");
    js("document.querySelector('#chapter-select').value='ui-chapter-3';document.querySelector('#chapter-select').dispatchEvent(new Event('change',{bubbles:true}))");until("document.querySelector('.chapter h2').textContent==='回家之前'");
    check("true".equals(js("document.querySelector('.chapter-switch').getBoundingClientRect().right<=innerWidth && document.querySelector('.chapter-pagination').getBoundingClientRect().right<=innerWidth && document.querySelector('.next-chapter-float').textContent.includes('续写')")),"chapter controls fit mobile width and generation remains a separate writing action");
    check(studio.db.all("job").isEmpty(),"chapter navigation never submits generation");
    if("\"dark\"".equals(js("document.documentElement.dataset.theme")))click("[data-action=theme]");
    shot("reader-day");click("[data-action=theme]");until("document.documentElement.dataset.theme==='dark'");
    check(getTargetContext().getSharedPreferences("appearance",0).getString("theme","").equals("dark"),"theme choice reaches native persistent preferences");
    shot("reader-night");
    click("[data-action=quick-write]");until("!!document.querySelector('dialog[open] #instruction')");
    check("true".equals(js("document.querySelectorAll('#write-form').length===1")),"floating next arrow creates exactly one dialog form");
    check("true".equals(js("document.querySelectorAll('.next-option').length===2 && document.querySelector('.next-options').textContent.includes('接第 3 章') && document.querySelectorAll('[data-action=copy-next-option]').length===2")),"writer shows two plot suggestions from the latest chapter");
    check("true".equals(js("(()=>{const r=document.querySelector('[data-action=copy-next-option]').getBoundingClientRect();return r.height>=43.5&&r.left>=0&&r.right<=innerWidth})()")),"copy button has a visible mobile touch target");
    tap("[data-action=copy-next-option][data-index='0']");until("document.querySelector('#toast').textContent==='已复制'");
    AtomicReference<String> copied=new AtomicReference<>();runOnMainSync(()->{ClipboardManager clipboard=(ClipboardManager)activity.getSystemService(Context.CLIPBOARD_SERVICE);copied.set(clipboard.hasPrimaryClip()?clipboard.getPrimaryClip().getItemAt(0).coerceToText(activity).toString():"");});
    check("雨后的来信\n一封旧友来信打破平静。两人边做晚饭边商量回信，从不同意见中了解彼此，最后决定一起赴约。".equals(copied.get()),"real touch copies the full suggestion to the Android clipboard; actual="+JSONObject.quote(copied.get()));
    check(studio.db.all("job").isEmpty(),"copying suggestions never submits a generation task");shot("writer-options-night");js("window.StudioTheme.toggle()");until("document.documentElement.dataset.theme==='light'");shot("writer-options-day");js("window.StudioTheme.toggle()");until("document.documentElement.dataset.theme==='dark'");
    js("const f=document.querySelector('#write-form');f.elements.instruction.value='未发送的续写草稿';f.elements.instruction.dispatchEvent(new Event('input',{bubbles:true}));f.elements.illustrate.checked=false;f.elements.imageCount.value='1'");
    click("[data-action=close]");until("!document.querySelector('dialog[open]')");
    check("true".equals(js("!document.querySelector('#write-form')")),"closing removes writer from page rather than returning it above prose");
    click("[data-action=quick-write]");until("!!document.querySelector('#write-form')");
    check("true".equals(js("document.querySelector('#instruction').value==='未发送的续写草稿'&&!document.querySelector('#write-form').elements.illustrate.checked&&document.querySelector('#write-form').elements.imageCount.value==='1'")),"unsubmitted text and illustration options survive close and reopen");
    shot("writer-night");click("[data-action=close]");
    js("window.__oldUiPage=true;location.reload()");until("!window.__oldUiPage && !!document.querySelector('[data-action=theme]')");
    check("true".equals(js("document.documentElement.dataset.theme==='dark'")),"night theme survives webview reload");
    studio.db.put("job",obj("id","live-fixture","bookId","ui-book","type","write","status","running","created",now(),"partial","正在生成第四章的测试正文","params",obj("model","gemini","instruction","fixture only")));
    until("!!document.querySelector('#chapter-select option[value=\"\"]')");
    js("document.querySelector('#chapter-select').value='';document.querySelector('#chapter-select').dispatchEvent(new Event('change',{bubbles:true}))");until("!!document.querySelector('.live-draft')");
    click(".chapter-switch [aria-label=上一章]");until("document.querySelector('#chapter-select').value==='ui-chapter-3'");
    check("true".equals(js("!document.querySelector('.live-draft') && document.querySelector('.chapter h2').textContent==='回家之前' && document.querySelector('.next-chapter-float').disabled")),"reading previous saved chapter while writing keeps live task separate");
    check(studio.db.get("job","live-fixture").optString("status").equals("running"),"navigation does not cancel active writing");
    check("true".equals(js("document.querySelector('#chapter-select option:last-child').textContent.includes('4. 正在续写') && !document.querySelector('.chapter-switch [aria-label=下一章]').disabled")),"the catalogue and next arrow include the live fourth chapter");
    click(".chapter-switch [aria-label=下一章]");until("!!document.querySelector('.live-draft')");
    check("true".equals(js("document.querySelector('.chapter-switch [aria-label=下一章]').disabled")),"live view can be reopened with the toolbar arrow and has no nonexistent next chapter");
    click(".chapter-pagination [aria-label=上一章]");until("document.querySelector('#chapter-select').value==='ui-chapter-3'");
    click(".chapter-pagination [aria-label=下一章]");until("!!document.querySelector('.live-draft')");
    studio.db.remove("job","live-fixture");until("!document.querySelector('.live-draft')");
    click("[data-page=settings]");until("!!document.querySelector('#mobile-panel .latest-sync')");
    check("true".equals(js("document.querySelectorAll('.recent-requests tbody tr').length===5")),"settings shows only five recent requests");
    check("true".equals(js("!/(TTL|Keystore|前缀缓存|请求头|仅同步变化)/.test(document.querySelector('.settings-page').textContent)")),"settings omits technical commentary");
    shot("settings-night");click("[data-action=request-history]");until("document.querySelectorAll('#request-history tbody tr').length===30");
    check("true".equals(js("document.querySelector('.history-pages').textContent.includes('147 条')")),"full history reports all 147 requests");
    check("true".equals(js("document.querySelector('.history-pages').getBoundingClientRect().bottom<=innerHeight && document.querySelector('#dialog').getBoundingClientRect().top>=0")),"history pagination stays inside old-WebView mobile viewport");
    shot("history-night");
    for(int page=1;page<5;page++){click("[data-action=request-history-page][data-index='"+page+"']");until("document.querySelector('.history-pages').textContent.includes('"+(page+1)+" / 5 页')");}
    check("true".equals(js("document.querySelectorAll('#request-history tbody tr').length===27 && document.querySelector('[data-index=\"5\"]').disabled")),"last page has remaining 27 records and disables next");
    click("[data-action=close]");click("[data-action=theme]");until("document.documentElement.dataset.theme==='light'");shot("settings-day");
    check(studio.db.all("job").isEmpty(),"UI interactions did not submit a model job");
    JSONObject imageFailure=studio.db.put("job",obj("id","notice-test","type","images","bookId","ui-book","status","failed","created",now(),"ended",now(),"error","HTTP 503","params",obj("chapterId","ui-chapter-3","count",2),"result",obj("images",arr(obj("id","retained-image","filename","test.png")))));
    click("[data-page=library]");until("!!document.querySelector('[data-action=dismiss-image-notice]')");
    check("true".equals(js("document.querySelector('[data-action=dismiss-image-notice]').getBoundingClientRect().width>=43.5 && document.querySelector('[data-action=dismiss-image-notice]').getBoundingClientRect().height>=43.5")),"failure notice close button has a usable mobile touch target: "+js("JSON.stringify(document.querySelector('[data-action=dismiss-image-notice]').getBoundingClientRect())"));shot("image-notice");
    click("[data-action=dismiss-image-notice]");until("!document.querySelector('.image-job-failure')");Thread.sleep(2300);
    check("true".equals(js("!document.querySelector('.image-job-failure')")),"polling does not restore a dismissed image notice");
    js("window.__oldUiPage=true;location.reload()");until("!window.__oldUiPage && !!document.querySelector('[data-book=ui-book]')");
    check("true".equals(js("!document.querySelector('.image-job-failure')")),"dismissed image notice remains hidden after reload");
    click("[data-action=tasks]");until("!!document.querySelector('dialog[open] [data-action=retry-images][data-id=notice-test]')");
    check(studio.db.get("job","notice-test").toString().equals(imageFailure.toString()),"closing reminder preserves failed task and retained image with its retry entry");click("[data-action=close]");
    click("[data-book=ui-book]");until("!!document.querySelector('.reader-controls')");
    check("true".equals(js("!document.querySelector('.image-job-failure')")),"dismissal also applies to chapter page");
    studio.patch("notice-test",obj("attempts",arr(obj("status","failed","error","HTTP 503")),"ended",now()));
    until("!!document.querySelector('[data-action=dismiss-image-notice]')");
    check(studio.db.get("job","notice-test").optString("status").equals("failed"),"another failed attempt is visible even when status and image count are unchanged");
    click("[data-action=dismiss-image-notice]");until("!document.querySelector('.image-job-failure')");
    click("[data-page=library]");until("!!document.querySelector('[data-book=ui-book]')");check("true".equals(js("!document.querySelector('.image-job-failure')")),"chapter dismissal stays hidden on bookshelf too");
    studio.db.remove("job","notice-test");
    studio.db.put("job",obj("id","saved-draft","type","write","bookId","ui-book","status","failed","created",now(),"error","stream interrupted","partial","已收到但未完成的正文\n\n这段内容应当可以直接阅读，不需要再次请求。","params",obj("model","gemini","instruction","原始要求")));
    click("[data-page=library]");until("!!document.querySelector('[data-action=read-draft]')");click("[data-action=read-draft]");until("!!document.querySelector('.draft-reader')");
    check("true".equals(js("document.querySelector('.draft-reader').textContent.includes('这段内容应当可以直接阅读')&&!!document.querySelector('a[href=\"/api/jobs/saved-draft/export\"]')")),"interrupted text opens as readable prose with export instead of another request");shot("saved-draft");
    check(studio.db.all("job").size()==1&&studio.db.get("job","saved-draft").optString("status").equals("failed"),"opening saved draft leaves original task untouched");
    result.putInt("passed",checks);result.putInt("modelRequests",0);result.putString("result","PASS: real Android WebView chapter navigation, title, live reading, themes, writer and history");
  }catch(Throwable error){code=1;result.putString("result","FAIL: "+clean(error));try{if(activity!=null){result.putString("page",js("document.body.innerText.slice(0,2500)"));shot("failure");}}catch(Exception ignored){}}
  finally{if(studio!=null){studio.sync.setForeground(false);if(previous!=null)studio.db.tx(()->{studio.db.getWritableDatabase().delete("objects",null,null);for(JSONObject row:list(previous))studio.db.putRow(row);});}}
  finish(code,result);}
}
