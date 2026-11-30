package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.*;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.*;
import android.provider.MediaStore;
import android.view.*;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.*;
import java.nio.file.Files;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** Dedicated offline emulator: real image click, window and multitouch events. */
public final class DeviceImageViewerChecks extends Instrumentation {
  MainActivity activity;Studio studio;JSONArray previous;int checks;File fixture,invalid,uploaded;ExecutorService slowPool;
  public void onCreate(Bundle args){start();}
  void check(boolean ok,String label){if(!ok)throw new AssertionError(label);checks++;}
  void until(BooleanSupplier ready)throws Exception{long end=System.currentTimeMillis()+15000;while(!ready.getAsBoolean()){if(System.currentTimeMillis()>end)throw new AssertionError("Native viewer timed out");Thread.sleep(50);}}
  String js(String script)throws Exception{CountDownLatch done=new CountDownLatch(1);AtomicReference<String> result=new AtomicReference<>();runOnMainSync(()->activity.web.evaluateJavascript(script,v->{result.set(v);done.countDown();}));if(!done.await(8,TimeUnit.SECONDS))throw new AssertionError("WebView timeout");return result.get();}
  void untilJs(String script)throws Exception{long end=System.currentTimeMillis()+15000;while(!"true".equals(js(script))){if(System.currentTimeMillis()>end)throw new AssertionError("WebView did not settle: "+script);Thread.sleep(70);}}
  void click(String selector)throws Exception{js("document.querySelector("+JSONObject.quote(selector)+").click()");}
  void point(long down,int action,float x,float y){MotionEvent event=MotionEvent.obtain(down,SystemClock.uptimeMillis(),action,x,y,0);event.setSource(InputDevice.SOURCE_TOUCHSCREEN);sendPointerSync(event);event.recycle();}
  void tap(float x,float y){long down=SystemClock.uptimeMillis();point(down,MotionEvent.ACTION_DOWN,x,y);SystemClock.sleep(35);point(down,MotionEvent.ACTION_UP,x,y);}
  void tap(View view){int[] location=new int[2];runOnMainSync(()->view.getLocationOnScreen(location));tap(location[0]+view.getWidth()/2f,location[1]+view.getHeight()/2f);}
  void longPress(float x,float y){long down=SystemClock.uptimeMillis();point(down,MotionEvent.ACTION_DOWN,x,y);SystemClock.sleep(ViewConfiguration.getLongPressTimeout()+300);point(down,MotionEvent.ACTION_UP,x,y);}
  void longPress(View view){int[] location=new int[2];runOnMainSync(()->view.getLocationOnScreen(location));longPress(location[0]+view.getWidth()/2f,location[1]+view.getHeight()/2f);}
  void chooseSave()throws Exception{
    until(()->activity.imageActions!=null&&activity.imageActions.getListView().getChildCount()>0);
    check("保存到图库".equals(activity.imageActions.getListView().getAdapter().getItem(0)),"long press opens the gallery save option");
    tap(activity.imageActions.getListView().getChildAt(0));until(()->activity.imageActions==null);
  }
  List<Uri> galleryImages(String prefix,boolean includePending){
    ContentResolver resolver=getTargetContext().getContentResolver();Uri collection=MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
    Bundle query=new Bundle();query.putString(ContentResolver.QUERY_ARG_SQL_SELECTION,MediaStore.MediaColumns.DISPLAY_NAME+" LIKE ?");
    query.putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS,new String[]{prefix+"%"});
    if(includePending)query.putInt(MediaStore.QUERY_ARG_MATCH_PENDING,MediaStore.MATCH_INCLUDE);
    List<Uri> result=new ArrayList<>();
    try(Cursor cursor=resolver.query(collection,new String[]{MediaStore.MediaColumns._ID},query,null)){
      while(cursor!=null&&cursor.moveToNext())result.add(ContentUris.withAppendedId(collection,cursor.getLong(0)));
    }
    return result;
  }
  void verifySavedImage(Uri image)throws Exception{
    ContentResolver resolver=getTargetContext().getContentResolver();
    try(Cursor cursor=resolver.query(image,new String[]{MediaStore.MediaColumns.MIME_TYPE,MediaStore.MediaColumns.RELATIVE_PATH,MediaStore.MediaColumns.IS_PENDING},null,null,null)){
      check(cursor!=null&&cursor.moveToFirst()&&cursor.getString(0).equals("image/png")&&cursor.getString(1).equals("Pictures/悦读/")&&cursor.getInt(2)==0,"saved original is visible in the 悦读 album with the correct file type");
    }
    try(InputStream input=resolver.openInputStream(image)){
      check(Arrays.equals(Net.read(input,32*1024*1024),Files.readAllBytes(fixture.toPath())),"gallery save preserves the original image bytes");
    }
  }
  void queuePoint(long down,int action,float x,float y){
    MotionEvent event=MotionEvent.obtain(down,SystemClock.uptimeMillis(),action,x,y,0);event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
    try{if(!getUiAutomation().injectInputEvent(event,false))throw new AssertionError("Could not inject a test tap");}finally{event.recycle();}
  }
  void doubleTap(ZoomImageView image){
    int[] location=new int[2];runOnMainSync(()->image.getLocationOnScreen(location));
    float x=location[0]+image.getWidth()/2f,y=location[1]+image.getHeight()/2f;
    // A synchronous injection may wait for the previous dialog animation and stretch a tap past the long-press timeout.
    for(int i=0;i<2;i++){
      long down=SystemClock.uptimeMillis();queuePoint(down,MotionEvent.ACTION_DOWN,x,y);SystemClock.sleep(35);queuePoint(down,MotionEvent.ACTION_UP,x,y);
      if(i==0)SystemClock.sleep(85);
    }
    SystemClock.sleep(350);waitForIdleSync();
  }
  void drag(ZoomImageView image,float dx,float dy){int[] location=new int[2];runOnMainSync(()->image.getLocationOnScreen(location));float x=location[0]+image.getWidth()/2f,y=location[1]+image.getHeight()/2f;long down=SystemClock.uptimeMillis();point(down,MotionEvent.ACTION_DOWN,x,y);for(int i=1;i<=8;i++){SystemClock.sleep(20);point(down,MotionEvent.ACTION_MOVE,x+dx*i/8,y+dy*i/8);}point(down,MotionEvent.ACTION_UP,x+dx,y+dy);SystemClock.sleep(80);}
  void fingers(long down,int action,float x,float y,float span,int count){
    MotionEvent.PointerProperties[] props=new MotionEvent.PointerProperties[count];MotionEvent.PointerCoords[] coords=new MotionEvent.PointerCoords[count];
    for(int i=0;i<count;i++){props[i]=new MotionEvent.PointerProperties();props[i].id=i;props[i].toolType=MotionEvent.TOOL_TYPE_FINGER;coords[i]=new MotionEvent.PointerCoords();coords[i].x=x+(i==0?-span:span)/2;coords[i].y=y;coords[i].pressure=1;coords[i].size=1;}
    MotionEvent event=MotionEvent.obtain(down,SystemClock.uptimeMillis(),action,count,props,coords,0,0,1,1,0,0,InputDevice.SOURCE_TOUCHSCREEN,0);sendPointerSync(event);event.recycle();
  }
  void pinch(ZoomImageView image){int[] location=new int[2];runOnMainSync(()->image.getLocationOnScreen(location));float x=location[0]+image.getWidth()/2f,y=location[1]+image.getHeight()/2f;long down=SystemClock.uptimeMillis();fingers(down,MotionEvent.ACTION_DOWN,x,y,220,1);SystemClock.sleep(40);fingers(down,MotionEvent.ACTION_POINTER_DOWN|(1<<MotionEvent.ACTION_POINTER_INDEX_SHIFT),x,y,220,2);for(int i=1;i<=12;i++){SystemClock.sleep(25);fingers(down,MotionEvent.ACTION_MOVE,x,y,220+i*15,2);}fingers(down,MotionEvent.ACTION_POINTER_UP|(1<<MotionEvent.ACTION_POINTER_INDEX_SHIFT),x,y,400,2);fingers(down,MotionEvent.ACTION_UP,x,y,400,1);SystemClock.sleep(250);}
  void save(Bitmap bitmap,File file,Bitmap.CompressFormat format)throws Exception{try(OutputStream out=new FileOutputStream(file)){bitmap.compress(format,95,out);}bitmap.recycle();}
  void shot(String name)throws Exception{Thread.sleep(250);File dir=new File(getTargetContext().getExternalFilesDir(null),"image-viewer-checks");dir.mkdirs();save(getUiAutomation().takeScreenshot(),new File(dir,name+".png"),Bitmap.CompressFormat.PNG);}
  ImageViewer opened()throws Exception{until(()->activity.imageViewer!=null&&activity.imageViewer.bitmap!=null&&activity.imageViewer.image.getWidth()>0);return activity.imageViewer;}
  public void onStart(){Bundle result=new Bundle();int code=0;try{
    if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator only");
    getTargetContext().getSharedPreferences("computer-sync",0).edit().putBoolean("enabled",false).putString("mode","phone").commit();studio=Studio.get(getTargetContext());studio.sync.setForeground(false);previous=studio.db.exportAll();studio.db.importAll(arr());studio.initialize();
    File images=new File(getTargetContext().getFilesDir(),"images");images.mkdirs();String filename=id()+".png";fixture=new File(images,filename);invalid=new File(images,id()+".jpg");try(OutputStream out=new FileOutputStream(invalid)){out.write(new byte[]{1,2,3,4});}
    Bitmap pattern=Bitmap.createBitmap(2400,1800,Bitmap.Config.ARGB_8888);Canvas canvas=new Canvas(pattern);Paint paint=new Paint();
    for(int y=0;y<6;y++)for(int x=0;x<8;x++){paint.setColor((x+y)%2==0?Color.rgb(60,112,134):Color.rgb(220,193,141));canvas.drawRect(x*300,y*300,(x+1)*300,(y+1)*300,paint);}paint.setColor(Color.WHITE);paint.setTextSize(160);canvas.drawText("ZOOM TEST",650,940,paint);save(pattern,fixture,Bitmap.CompressFormat.PNG);
    studio.db.put("book",obj("id","image-book","title","图片查看测试","stage","writing","premise","用于验证缩放手势","epoch","fixture"));StringBuilder prose=new StringBuilder("测试章节\n\n");for(int i=0;i<30;i++)prose.append("一段用于验证返回位置的测试正文。\n\n");
    studio.db.put("chapter",obj("id","image-chapter","bookId","image-book","number",1,"title","测试章节","text",prose.toString(),"model","gemini","images",arr(obj("filename",filename,"title","缩放测试图"))));
    activity=(MainActivity)startActivitySync(new Intent(getTargetContext(),MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));untilJs("!!document.querySelector('[data-page=library]')");js("window.__oldPage=true;localStorage.setItem('page','library');localStorage.removeItem('book');location.reload()");untilJs("!window.__oldPage && !!document.querySelector('[data-book=image-book]')");click("[data-book=image-book]");untilJs("document.querySelector('.chapter-images img')?.complete");js("document.querySelector('.chapter-images').scrollIntoView({block:'center'});window.__imageScroll=scrollY");
    String galleryPrefix=filename.substring(0,filename.length()-4);
    JSONArray center=new JSONArray(js("(()=>{const r=document.querySelector('.chapter-images img').getBoundingClientRect();return [(r.left+r.right)/2,(Math.max(r.top,0)+Math.min(r.bottom,innerHeight))/2,devicePixelRatio]})()"));
    int[] webPosition=new int[2];runOnMainSync(()->activity.web.getLocationOnScreen(webPosition));
    longPress(webPosition[0]+(float)(center.getDouble(0)*center.getDouble(2)),webPosition[1]+(float)(center.getDouble(1)*center.getDouble(2)));
    chooseSave();until(()->galleryImages(galleryPrefix,false).size()==1);
    check(activity.imageViewer==null,"inline long press does not open the preview");
    Uri firstSave=galleryImages(galleryPrefix,false).get(0);verifySavedImage(firstSave);
    click(".chapter-images img");ImageViewer viewer=opened();
    check(viewer.image.zoom==1f&&viewer.bitmap.getWidth()==2400&&viewer.bitmap.getHeight()==1800,"chapter image opens at fit scale without unnecessary downsampling");
    RectF fitted=new RectF(0,0,viewer.image.getDrawable().getIntrinsicWidth(),viewer.image.getDrawable().getIntrinsicHeight());viewer.image.getImageMatrix().mapRect(fitted);check(fitted.left>=-.5f&&fitted.top>=-.5f&&fitted.right<=viewer.image.getWidth()+.5f&&fitted.bottom<=viewer.image.getHeight()+.5f,"fit transform keeps the whole image visible at the device density");
    check(viewer.getWindow().getDecorView().getWidth()>=activity.web.getWidth(),"image uses a full width window");
    check(viewer.close.getWidth()>=44*getTargetContext().getResources().getDisplayMetrics().density,"close touch target is accessible");shot("fit");
    doubleTap(viewer.image);check(viewer.image.zoom>2.9f&&viewer.image.zoom<3.1f,"real double tap magnifies image");float before=viewer.image.left;drag(viewer.image,80,50);check(Math.abs(viewer.image.left-before)>20,"real drag pans enlarged image");shot("zoomed");
    longPress(viewer.image);chooseSave();until(()->galleryImages(galleryPrefix,false).size()==2);
    verifySavedImage(galleryImages(galleryPrefix,false).stream().filter(uri->!uri.equals(firstSave)).findFirst().get());
    check(activity.imageViewer==viewer&&viewer.image.zoom>2.9f,"saving from the zoomed preview keeps the viewer and scale");
    boolean failed=false;
    try{
      ImageGallery.save(getTargetContext(),galleryPrefix+"-failed.png","image/png",()->new FilterInputStream(new ByteArrayInputStream(new byte[]{1,2,3})){
        public int read(byte[] bytes,int offset,int length)throws IOException{int read=super.read(bytes,offset,length);if(read<0)throw new IOException("synthetic read failure");return read;}
      });
    }catch(IOException e){failed=e.getMessage().equals("synthetic read failure");}
    check(failed&&galleryImages(galleryPrefix+"-failed",true).isEmpty(),"failed image copying leaves no incomplete MediaStore entry");
    until(()->viewer.getWindow().getDecorView().hasWindowFocus());
    getUiAutomation().waitForIdle(750,5000);
    doubleTap(viewer.image);
    check(Math.abs(viewer.image.zoom-1f)<.01f,"second double tap restores fit after saving, got "+viewer.image.zoom);pinch(viewer.image);result.putFloat("pinchZoom",viewer.image.zoom);check(viewer.image.zoom>1.5f&&viewer.image.zoom<=8f,"real two-finger pinch magnifies image");
    runOnMainSync(()->{for(int i=0;i<20;i++)viewer.larger.performClick();});check(Math.abs(viewer.image.zoom-8f)<.01f&&!viewer.larger.isEnabled(),"button zoom is capped and signals maximum");
    runOnMainSync(()->{for(int i=0;i<20;i++)viewer.smaller.performClick();});check(Math.abs(viewer.image.zoom-1f)<.01f&&!viewer.smaller.isEnabled(),"button zoom never shrinks past fit");
    runOnMainSync(()->viewer.larger.performClick());tap(viewer.reset);check(Math.abs(viewer.image.zoom-1f)<.01f,"restore button resets the transform");Bitmap first=viewer.bitmap;tap(viewer.close);until(()->activity.imageViewer==null);check(first.isRecycled()&&viewer.disposed,"close releases the decoded bitmap");
    Thread.sleep(200);result.putString("readingReturn",js("JSON.stringify({before:window.__imageScroll,after:scrollY,chapter:document.querySelector('#chapter-select').value})"));check("true".equals(js("Math.abs(scrollY-window.__imageScroll)<2 && document.querySelector('#chapter-select').value==='image-chapter'")),"close returns to same chapter and reading position");
    click(".chapter-images img");ImageViewer reopened=opened();check(reopened!=viewer&&reopened.image.zoom==1f,"reopening starts a fresh viewer at fit");sendKeyDownUpSync(KeyEvent.KEYCODE_BACK);until(()->activity.imageViewer==null);check("true".equals(js("localStorage.getItem('page')==='book'")),"system back closes image instead of leaving the book");
    click("[data-page=memory]");untilJs("!!document.querySelector('.character-head img')");click(".character-head img");ImageViewer reference=opened();check(reference.bitmap.getWidth()>0,"reference portrait also opens through the image click handler");tap(reference.close);until(()->activity.imageViewer==null);
    click("[data-page=library]");untilJs("!!document.querySelector('[data-book=image-book]')");click("[data-book=image-book]");untilJs("!!document.querySelector('.next-chapter-float')");click("[data-action=quick-write]");untilJs("!!document.querySelector('#write-form .ref-thumb input')");js("document.querySelector('.reference-options').open=true;window.__referenceChecked=document.querySelector('#write-form .ref-thumb input').checked");click("#write-form .ref-thumb img");untilJs("document.querySelector('#write-form .ref-thumb input').checked!==window.__referenceChecked");check(activity.imageViewer==null,"reference selection thumbnails still select rather than open the viewer");click("[data-action=close]");
    runOnMainSync(()->activity.showImage("/assets/../../credentials.json"));check(activity.imageViewer==null,"viewer refuses unrelated paths");
    runOnMainSync(()->activity.showImage("/assets/"+invalid.getName()));until(()->activity.imageViewer!=null&&activity.imageViewer.status.getVisibility()==View.VISIBLE);check(activity.imageViewer.bitmap==null,"invalid image shows a dismissible error without crashing");runOnMainSync(()->activity.imageViewer.close.performClick());until(()->activity.imageViewer==null);
    File large=new File(getTargetContext().getCacheDir(),"image-large.png");save(Bitmap.createBitmap(4096,3072,Bitmap.Config.ARGB_8888),large,Bitmap.CompressFormat.PNG);Bitmap bounded=ImageViewer.decode(()->new FileInputStream(large));check((long)bounded.getWidth()*bounded.getHeight()<=ImageViewer.MAX_PIXELS&&Math.max(bounded.getWidth(),bounded.getHeight())<=ImageViewer.MAX_EDGE,"large image decoding respects memory and dimension limits");bounded.recycle();large.delete();
    File rotated=new File(getTargetContext().getCacheDir(),"image-rotated.jpg");save(Bitmap.createBitmap(640,320,Bitmap.Config.ARGB_8888),rotated,Bitmap.CompressFormat.JPEG);ExifInterface exif=new ExifInterface(rotated.getPath());exif.setAttribute(ExifInterface.TAG_ORIENTATION,String.valueOf(ExifInterface.ORIENTATION_ROTATE_90));exif.saveAttributes();Bitmap oriented=ImageViewer.decode(()->new FileInputStream(rotated));check(oriented.getWidth()==320&&oriented.getHeight()==640,"JPEG orientation is honored");oriented.recycle();rotated.delete();
    CountDownLatch loading=new CountDownLatch(1),gate=new CountDownLatch(1);AtomicReference<ImageViewer> slow=new AtomicReference<>();AtomicReference<Boolean> background=new AtomicReference<>(false);slowPool=Executors.newSingleThreadExecutor();
    runOnMainSync(()->{ImageViewer pending=new ImageViewer(activity,()->{background.set(Looper.myLooper()!=Looper.getMainLooper());loading.countDown();try{gate.await(3,TimeUnit.SECONDS);}catch(InterruptedException e){throw new IOException(e);}return new FileInputStream(fixture);},slowPool,v->{});slow.set(pending);pending.show();});check(loading.await(2,TimeUnit.SECONDS)&&background.get(),"decoding never blocks the main UI thread");runOnMainSync(()->slow.get().dismiss());gate.countDown();Thread.sleep(250);check(slow.get().disposed&&slow.get().bitmap==null&&!slow.get().isShowing(),"closing during load never resurrects the image");
    check(studio.db.all("job").isEmpty()&&studio.chapters("image-book").size()==1,"image gestures do not submit models or modify chapters");
    click("[data-page=memory]");
    untilJs("!!document.querySelector('[data-character=德拉科妮娅马尔福]')");
    check("true".equals(js("document.querySelector('[data-ref-list=丫丫]').querySelectorAll('img').length===5 && document.querySelector('[data-ref-list=邦邦]').querySelectorAll('img').length===1")),"bundled photos are linked to the correct cards");
    click("[data-character=德拉科妮娅马尔福]");
    until(()->{
      AccessibilityNodeInfo root=getUiAutomation().getRootInActiveWindow();
      if(root==null||root.getPackageName()==null)return false;
      String packageName=root.getPackageName().toString();
      return packageName.contains("providers.media")||packageName.equals("com.android.gallery3d");
    });
    checks++;
    // Gallery3D renders its thumbnails in a GL surface. Exercise the app's actual result callback with the synthetic gallery URI.
    runOnMainSync(()->activity.onActivityResult(MainActivity.REFERENCE_PICK,android.app.Activity.RESULT_OK,new Intent().setData(firstSave)));
    getUiAutomation().injectInputEvent(new KeyEvent(KeyEvent.ACTION_DOWN,KeyEvent.KEYCODE_BACK),false);
    getUiAutomation().injectInputEvent(new KeyEvent(KeyEvent.ACTION_UP,KeyEvent.KEYCODE_BACK),false);
    untilJs("document.querySelector('[data-ref-list=德拉科妮娅马尔福] img')?.naturalWidth===2400");
    String name=CharacterRefs.names(studio.memory()).iterator().next();
    uploaded=new File(fixture.getParentFile(),name);
    check(Arrays.equals(Files.readAllBytes(fixture.toPath()),Files.readAllBytes(uploaded.toPath())),"Android picker stores original reference under the chosen character card");
    click("[data-page=library]");untilJs("!!document.querySelector('[data-action=new-book]')");click("[data-action=new-book]");
    js("document.querySelectorAll('#cast-form input[name=cast]').forEach(el=>el.checked=el.value==='德拉科妮娅马尔福')");click("#cast-form button[type=submit]");
    untilJs("document.querySelector('[data-action=choose-cast]')?.textContent.includes('德拉科妮娅马尔福')");
    JSONObject chosen=studio.db.all("book").stream().filter(book->book.has("cast")).findFirst().get();
    check(Core.same(Core.cardsFor(chosen,studio.memory()),arr(object(parse(studio.cloud.asset("characters.json")),"draconia"))),"a new book stores the selected cast and includes only that role card");
    JSONArray candidates=CharacterRefs.forBook(studio.references(),chosen);
    JSONArray refs=CharacterRefs.forScene(candidates,obj("characters",arr(Core.DRACONIA)),Core.cardsFor(chosen,studio.memory()),true,true);
    check(refs.length()==1&&refs.optJSONObject(0).optString("name").equals(name),"native scene uses the uploaded reference for its selected role");
    check(studio.db.all("job").isEmpty(),"choosing a cast and uploading a reference do not call models");
    runOnMainSync(()->activity.showImage("/assets/"+fixture.getName()));ImageViewer closing=opened();Bitmap last=closing.bitmap;runOnMainSync(()->activity.finish());until(()->activity.destroyed);waitForIdleSync();check(closing.disposed&&last.isRecycled(),"activity destruction releases the open image");
    result.putInt("passed",checks);result.putInt("modelRequests",0);result.putString("result","PASS: both long-press save paths, original MediaStore bytes, incomplete-copy cleanup, and preview/zoom regression checks");
  }catch(Throwable error){code=1;result.putInt("passedBeforeFailure",checks);result.putString("result","FAIL: "+clean(error));}
  finally{if(activity!=null)runOnMainSync(()->{if(activity.imageActions!=null)activity.imageActions.dismiss();if(activity.imageViewer!=null)activity.imageViewer.dismiss();});if(slowPool!=null)slowPool.shutdownNow();if(studio!=null){studio.sync.setForeground(false);if(previous!=null)studio.db.tx(()->{studio.db.getWritableDatabase().delete("objects",null,null);for(JSONObject row:list(previous))studio.db.putRow(row);});}if(uploaded!=null)uploaded.delete();if(fixture!=null){for(Uri image:galleryImages(fixture.getName().replace(".png",""),true))getTargetContext().getContentResolver().delete(image,null,null);fixture.delete();}if(invalid!=null)invalid.delete();}
  finish(code,result);}
}
