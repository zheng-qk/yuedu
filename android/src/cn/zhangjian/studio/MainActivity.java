package cn.zhangjian.studio;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.*;
import android.net.Uri;
import android.os.*;
import android.os.ext.SdkExtensions;
import android.provider.MediaStore;
import android.provider.Settings;
import android.webkit.*;
import android.view.*;
import android.widget.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

public final class MainActivity extends Activity {
  static final String ORIGIN="https://app.zhangjian.local";static final int IMPORT=40,SAVE=41,INSTALL_PERMISSION=42,GALLERY_PERMISSION=51,REFERENCE_PICK=52;
  WebView web;Studio studio;ImageViewer imageViewer;AlertDialog imageActions;
  final ExecutorService bridgePool=Executors.newFixedThreadPool(4);File exporting,installing;boolean destroyed;
  private String galleryPermissionPath;
  private String referenceCharacter;
  @SuppressWarnings("deprecation") public void onCreate(Bundle state){super.onCreate(state);if(state!=null)referenceCharacter=state.getString("referenceCharacter");try{studio=Studio.get(this);}catch(Exception e){new AlertDialog.Builder(this).setTitle("悦读无法启动").setMessage(clean(e)).setPositiveButton("关闭",(d,w)->finish()).setCancelable(false).show();return;}
    web=new WebView(this);web.setBackgroundColor(Color.rgb(246,245,239));WebSettings settings=web.getSettings();settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);settings.setSupportMultipleWindows(false);settings.setJavaScriptCanOpenWindowsAutomatically(false);settings.setMediaPlaybackRequiresUserGesture(true);applyTheme(getSharedPreferences("appearance",0).getString("theme","light"));WebView.setWebContentsDebuggingEnabled(false);CookieManager.getInstance().setAcceptCookie(false);
    web.addJavascriptInterface(new Bridge(),"NativeStudio");web.setWebViewClient(new WebViewClient(){
      public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){Uri uri=request.getUrl();if(!uri.toString().startsWith(ORIGIN+"/")||!request.getMethod().equals("GET"))return blocked();String path=uri.getPath();try{InputStream in;String mime;if(path.matches("/assets/"+Backup.IMAGE)){in=new FileInputStream(new File(getFilesDir(),"images/"+path.substring(8)));mime=imageMime(path);}else if(path.matches("/references/[0-9]+")){JSONObject ref=null;for(JSONObject r:list(studio.cloud.references))if(r.optString("id").equals(path.substring(12)))ref=r;if(ref==null)return blocked();in=studio.cloud.openReference(ref);mime=ref.optString("mime");}else{if(!path.matches("/[A-Za-z0-9._-]*"))return blocked();String name=path.equals("/")?"index.html":path.substring(1);if(!Arrays.asList("index.html","theme.js","chapter-reader.js","chapter-options.js","planning-markdown.js","markdown-it.min.js","mobile.js","mobile.css","app.js","style.css","icon.svg","local-art.js","art-translation.js","cpa-quota.js","api-client.js","job-feedback.js","audio-narrator.js","narration.js","manifest.webmanifest").contains(name))return blocked();in=getAssets().open("web/"+name);mime=name.endsWith(".js")?"text/javascript":name.endsWith(".css")?"text/css":name.endsWith(".svg")?"image/svg+xml":name.endsWith(".html")?"text/html":"application/json";}
        Map<String,String> headers=new HashMap<>();headers.put("Cache-Control","no-store");headers.put("X-Content-Type-Options","nosniff");headers.put("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'");return new WebResourceResponse(mime,"UTF-8",200,"OK",headers,in);
      }catch(Exception e){return blocked();}}
      public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest request){String url=request.getUrl().toString();if(url.equals(ORIGIN+"/"))return false;handleLink(request.getUrl());return true;}
      public void onPageFinished(WebView view,String url){if(!url.equals(ORIGIN+"/"))return;}
      public void onReceivedSslError(WebView v,android.webkit.SslErrorHandler handler,android.net.http.SslError error){handler.cancel();}
    });web.setWebChromeClient(new WebChromeClient());web.setDownloadListener((url,agent,disposition,mime,size)->handleLink(Uri.parse(url)));
    web.setOnLongClickListener(view->imageLongPress(web.getHitTestResult()));setContentView(web);
    if(Build.VERSION.SDK_INT>=35)web.setOnApplyWindowInsetsListener((v,insets)->{android.graphics.Insets bars=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.ime());v.setPadding(bars.left,bars.top,bars.right,bars.bottom);return insets;});web.loadUrl(ORIGIN+"/");
    if(Build.VERSION.SDK_INT>=33&&checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},50);
    if(studio.hasLocalWork())TaskService.start(this);
  }
  public void onResume(){super.onResume();if(studio!=null){studio.sync.setForeground(true);studio.cloud.resumeAuth();bridgePool.execute(()->studio.updates.check(false));}}
  public void onPause(){if(studio!=null)studio.sync.setForeground(false);super.onPause();}
  protected void onSaveInstanceState(Bundle state){super.onSaveInstanceState(state);state.putString("referenceCharacter",referenceCharacter);}
  WebResourceResponse blocked(){return new WebResourceResponse("text/plain","UTF-8",403,"Forbidden",Collections.emptyMap(),new ByteArrayInputStream("不可访问".getBytes(StandardCharsets.UTF_8)));}
  static String imageMime(String path){return path.endsWith(".png")?"image/png":path.endsWith(".webp")?"image/webp":"image/jpeg";}
  void message(String text){runOnUiThread(()->{if(!destroyed)new AlertDialog.Builder(this).setTitle("悦读").setMessage(text).setPositiveButton("知道了",null).show();});}
  void handleLink(Uri uri){if(!uri.toString().startsWith(ORIGIN+"/"))return;String path=uri.getPath();if(path.matches("/api/writing-requests/[A-Za-z0-9-]+/export")){exportWritingRequest(path.split("/")[3]);return;}if(path.matches("/api/books/[^/]+/export")){bridgePool.execute(()->{try{String bookId=path.split("/")[3];JSONObject b=studio.book(bookId);StringBuilder text=new StringBuilder(b.optString("title")+"\n\n");for(JSONObject c:studio.chapters(bookId))text.append(Core.effectiveChapter(c).optString("text")).append("\n\n----------------\n\n");File dir=new File(getCacheDir(),"exports");dir.mkdirs();File result=new File(dir,"novel-"+bookId+".txt");Files.write(result.toPath(),text.toString().getBytes(StandardCharsets.UTF_8));saveAs(result,"text/plain");}catch(Exception e){message(clean(e));}});}else if(path.matches("/api/jobs/[^/]+/export")){bridgePool.execute(()->{try{String id=path.split("/")[3];JSONObject job=studio.db.get("job",id);if(job==null||job.optString("partial").trim().isEmpty())throw new IOException("没有可导出的正文");File dir=new File(getCacheDir(),"exports");dir.mkdirs();File file=new File(dir,"draft-"+id.replaceAll("[^A-Za-z0-9-]","")+".txt");Files.write(file.toPath(),job.optString("partial").getBytes(StandardCharsets.UTF_8));saveAs(file,"text/plain");}catch(Exception e){message(clean(e));}});}else if(path.matches("/assets/"+Backup.IMAGE)||path.matches("/references/[0-9]+")){runOnUiThread(()->showImage(path));}}
  void exportWritingRequest(String id){
    bridgePool.execute(()->{
      try{
        JSONObject request=studio.db.get("write-request",id);
        if(request==null)throw new IOException("续写请求不存在");
        JSONObject body=WritingArchive.read(studio.db,request);
        File directory=new File(getCacheDir(),"exports");directory.mkdirs();
        File file=new File(directory,"request-"+id+".json");
        Files.write(file.toPath(),body.toString().getBytes(StandardCharsets.UTF_8));
        saveAs(file,"application/json");
      }catch(Exception e){message(clean(e));}
    });
  }
  static boolean imagePath(String path){return path!=null&&(path.matches("/assets/"+Backup.IMAGE)||path.matches("/references/[0-9]+"));}
  private String imageFilename(String path)throws IOException {
    if(!imagePath(path))throw new IOException("不可访问图片");
    if(path.startsWith("/assets/"))return path.substring(8);
    for(JSONObject ref:list(studio.cloud.references))if(ref.optString("id").equals(path.substring(12)))return ref.optString("name");
    throw new FileNotFoundException("图片不存在");
  }
  InputStream openImage(String path)throws IOException {
    String name=imageFilename(path);
    return path.startsWith("/assets/")?new FileInputStream(new File(getFilesDir(),"images/"+name)):BundledReferences.open(this,name);
  }
  private boolean imageLongPress(WebView.HitTestResult hit){
    if(hit==null||(hit.getType()!=WebView.HitTestResult.IMAGE_TYPE&&hit.getType()!=WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE))return false;
    String url=hit.getExtra();
    return url!=null&&url.startsWith(ORIGIN+"/")&&showImageActions(Uri.parse(url).getPath());
  }
  boolean showImageActions(String path){
    if(destroyed||isFinishing()||!imagePath(path))return false;
    if(imageActions!=null&&imageActions.isShowing())return true;
    AlertDialog menu=new AlertDialog.Builder(this).setTitle("图片")
      .setItems(new String[]{"保存到图库"},(dialog,index)->saveImage(path)).setNegativeButton("取消",null).create();
    menu.setOnDismissListener(dialog->{if(imageActions==menu)imageActions=null;});
    imageActions=menu;menu.show();return true;
  }
  @SuppressWarnings("deprecation") private void saveImage(String path){
    if(Build.VERSION.SDK_INT<Build.VERSION_CODES.Q&&checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)!=PackageManager.PERMISSION_GRANTED){
      galleryPermissionPath=path;requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},GALLERY_PERMISSION);return;
    }
    bridgePool.execute(()->{
      try{
        String name=imageFilename(path);
        ImageGallery.save(this,name,imageMime(name),()->openImage(path));
        runOnUiThread(()->Toast.makeText(getApplicationContext(),"已保存到图库的「悦读」相册",Toast.LENGTH_SHORT).show());
      }catch(Exception e){message("图片保存失败："+clean(e));}
    });
  }
  void showImage(String path){
    if(destroyed||isFinishing()||!imagePath(path))return;
    if(imageViewer!=null){imageViewer.release();imageViewer.dismiss();}
    ImageViewer viewer=new ImageViewer(this,()->openImage(path),bridgePool,old->{if(imageViewer==old)imageViewer=null;});
    viewer.image.setOnLongClickListener(view->viewer.bitmap!=null&&showImageActions(path));
    imageViewer=viewer;viewer.show();
  }
  @SuppressWarnings("deprecation") void applyTheme(String theme){boolean dark=theme.equals("dark");int color=dark?Color.rgb(21,27,24):Color.rgb(246,244,237);getWindow().setStatusBarColor(color);getWindow().setNavigationBarColor(color);int flags=getWindow().getDecorView().getSystemUiVisibility(),light=View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR|View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;getWindow().getDecorView().setSystemUiVisibility(dark?flags&~light:flags|light);if(web!=null)web.setBackgroundColor(color);}
  private void openReferenceGallery(String character){
    if(destroyed||isFinishing()||referenceCharacter!=null)return;
    referenceCharacter=character;
    boolean hasPhotoPicker=Build.VERSION.SDK_INT>=33||Build.VERSION.SDK_INT>=30&&SdkExtensions.getExtensionVersion(Build.VERSION_CODES.R)>=2;
    if(hasPhotoPicker&&launchReferencePicker(new Intent(MediaStore.ACTION_PICK_IMAGES).setType("image/*")))return;
    if(launchReferencePicker(new Intent(Intent.ACTION_PICK).setType("image/*")))return;
    Intent fallback=new Intent(Intent.ACTION_GET_CONTENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE);
    fallback.putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"image/jpeg","image/png","image/webp"});
    if(launchReferencePicker(fallback))return;
    referenceCharacter=null;message("无法打开系统图库");
  }
  private boolean launchReferencePicker(Intent intent){
    try{startActivityForResult(intent,REFERENCE_PICK);return true;}
    catch(ActivityNotFoundException e){return false;}
  }
  final class Bridge {
    @JavascriptInterface public void pickReference(String character){
      if(!Core.CHARACTER_NAMES.contains(character))return;
      runOnUiThread(()->openReferenceGallery(character));
    }
    @JavascriptInterface public void previewImage(String path){if(imagePath(path))runOnUiThread(()->showImage(path));}
    @JavascriptInterface public boolean copyText(String text){if(destroyed||text==null||text.length()>2*1024*1024)return false;try{((android.content.ClipboardManager)getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("悦读",text));return true;}catch(RuntimeException e){return false;}}
    @JavascriptInterface public void setTheme(String theme){if(!theme.equals("light")&&!theme.equals("dark"))return;getSharedPreferences("appearance",0).edit().putString("theme",theme).apply();runOnUiThread(()->applyTheme(theme));}
    @JavascriptInterface public void request(String id,String method,String path,String body){if(!id.matches("[A-Za-z0-9-]{1,80}")||!path.matches("/api/[A-Za-z0-9/_-]+")||!Arrays.asList("GET","POST").contains(method)||body.length()>4*1024*1024)return;bridgePool.execute(()->{int status=200;Object result;try{JSONObject p=body.isEmpty()?obj():parse(body);
      if(path.equals("/api/state")&&method.equals("GET")){studio.sync.tick();result=studio.state();}
      else if(path.equals("/api/mobile/revision")&&method.equals("GET")){studio.sync.tick();result=obj("revision",studio.uiRevision());}
      else if(path.equals("/api/mobile/status")&&method.equals("GET"))result=obj("mobile",studio.mobileStatus());
      else if(path.equals("/api/jobs")&&method.equals("POST"))result=studio.sync.submit(p);
      else if(path.matches("/api/jobs/[^/]+/(cancel|retry)")&&method.equals("POST")){String[] parts=path.split("/");JSONObject remote=studio.sync.jobAction(parts[3],parts[4],p);result=remote!=null?remote:studio.api(method,path,p);}
      else if(path.equals("/api/mobile/sync/start")&&method.equals("POST"))result=studio.sync.synchronizeLibrary();
      else if(path.equals("/api/mobile/sync/options")&&method.equals("POST")){studio.sync.options(p);result=studio.sync.status();}
      else if(path.equals("/api/mobile/sync/resolve")&&method.equals("POST"))result=studio.sync.resolve(p);
      else if(path.equals("/api/mobile/auth/start")&&method.equals("POST"))result=studio.cloud.startAuth();
      else if(path.equals("/api/mobile/auth/check")&&method.equals("POST")){studio.cloud.resumeAuth();result=studio.cloud.publicAuth();}
      else if(path.equals("/api/mobile/auth/open")&&method.equals("POST")){runOnUiThread(()->{((android.content.ClipboardManager)getSystemService(CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("GPT 设备验证码",studio.cloud.publicAuth().optString("code")));startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(Cloud.AUTH+"/codex/device")));});result=obj("ok",true);}
      else if(path.equals("/api/mobile/update/check")&&method.equals("POST")){studio.updates.check(true);result=studio.updates.status();}
      else if(path.equals("/api/mobile/update/install")&&method.equals("POST")){if(studio.hasLocalWork()||studio.sync.running)throw new IOException("请先等待本机任务或同步结束，再安装更新");Backup.export(MainActivity.this,studio);File apk=studio.updates.download();runOnUiThread(()->install(apk));result=obj("ok",true);}
      else if(path.equals("/api/mobile/backup/export")&&method.equals("POST")){File file=Backup.export(MainActivity.this,studio);saveAs(file,"application/zip");result=obj("ok",true);}
      else if(path.equals("/api/mobile/backup/import")&&method.equals("POST")){runOnUiThread(()->new AlertDialog.Builder(MainActivity.this).setTitle("导入书架备份").setMessage("导入将替换本机书架，系统会先保留当前书架备份。GPT 登录和 Google 配置保持不变。").setNegativeButton("取消",null).setPositiveButton("选择备份",(d,w)->{Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("application/zip").addCategory(Intent.CATEGORY_OPENABLE);startActivityForResult(intent,IMPORT);}).show());result=obj("ok",true);}
      else if(path.equals("/api/mobile/background/settings")&&method.equals("POST")){runOnUiThread(()->Background.settings(MainActivity.this));result=obj("ok",true);}
      else if(path.equals("/api/mobile/network/settings")&&method.equals("POST")){runOnUiThread(()->{try{startActivity(new Intent(Settings.ACTION_VPN_SETTINGS));}catch(ActivityNotFoundException e){startActivity(new Intent(Settings.ACTION_WIRELESS_SETTINGS));}});result=obj("ok",true);}
      else if(path.equals("/api/mobile/tts/settings")&&method.equals("POST")){runOnUiThread(()->{try{startActivity(new Intent("com.android.settings.TTS_SETTINGS"));}catch(Exception e){startActivity(new Intent(Settings.ACTION_SETTINGS));}});result=obj("ok",true);}
      else result=studio.api(method,path,p);
    }catch(Exception e){status=e instanceof Sync.Uncertain?503:400;result=obj("error",clean(e));}final int code=status;final String script="window.__nativeResult("+JSONObject.quote(id)+","+code+","+JSONObject.quote(result.toString())+")";
      runOnUiThread(()->{if(!destroyed&&web!=null)web.evaluateJavascript(script,null);});});}
  }
  void saveAs(File file,String mime){runOnUiThread(()->{exporting=file;Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).setType(mime).addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_TITLE,file.getName());startActivityForResult(intent,SAVE);});}
  void importReference(String character,Uri uri){
    bridgePool.execute(()->{
      try(InputStream in=getContentResolver().openInputStream(uri)){
        if(in==null)throw new IOException("无法读取图片");
        studio.uploadReference(character,Net.read(in,CharacterRefs.LIMIT));
        studio.sync.requestCheck();
        runOnUiThread(()->{if(!destroyed)web.evaluateJavascript("window.dispatchEvent(new Event('character-reference-uploaded'))",null);});
      }catch(Exception e){message("参考图上传失败："+clean(e));}
    });
  }
  void install(File apk){installing=apk;if(Build.VERSION.SDK_INT>=26&&!getPackageManager().canRequestPackageInstalls()){startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+getPackageName())),INSTALL_PERMISSION);return;}try{Intent intent=new Intent(Intent.ACTION_VIEW).setDataAndType(ShareProvider.uri(this,apk),"application/vnd.android.package-archive").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);startActivity(intent);}catch(Exception e){message("无法打开系统安装器："+clean(e));}}
  protected void onActivityResult(int request,int result,Intent data){super.onActivityResult(request,result,data);if(request==REFERENCE_PICK){String character=referenceCharacter;referenceCharacter=null;if(character!=null&&result==RESULT_OK&&data!=null&&data.getData()!=null)importReference(character,data.getData());return;}if(request==INSTALL_PERMISSION){if(getPackageManager().canRequestPackageInstalls()&&installing!=null)install(installing);return;}if(result!=RESULT_OK||data==null||data.getData()==null)return;Uri uri=data.getData();if(request==SAVE&&exporting!=null){File source=exporting;bridgePool.execute(()->{try(OutputStream out=getContentResolver().openOutputStream(uri,"wt")){if(out==null)throw new IOException("无法写入所选位置");Files.copy(source.toPath(),out);message("已导出到你选择的位置。");}catch(Exception e){message("导出失败："+clean(e));}});}if(request==IMPORT)bridgePool.execute(()->{try(InputStream in=getContentResolver().openInputStream(uri)){if(in==null)throw new IOException("无法读取文件");String note=Backup.restore(this,studio,in);runOnUiThread(()->{web.evaluateJavascript("localStorage.removeItem('book');localStorage.removeItem('pending-requests');localStorage.setItem('page','library');location.reload()",null);message(note);});}catch(Exception e){message("导入未完成："+clean(e));}});}
  @SuppressWarnings("deprecation") public void onBackPressed(){if(web!=null){web.evaluateJavascript("(()=>{const d=document.querySelector('dialog[open]');if(d){d.close();return true}const b=document.querySelector('[data-page=library]');if(b&&localStorage.getItem('page')!=='library'){b.click();return true}return false})()",value->{if(!"true".equals(value))moveTaskToBack(true);});}else super.onBackPressed();}
  public void onRequestPermissionsResult(int request,String[] permissions,int[] grants){
    super.onRequestPermissionsResult(request,permissions,grants);
    if(request!=GALLERY_PERMISSION||galleryPermissionPath==null)return;
    String path=galleryPermissionPath;galleryPermissionPath=null;
    if(grants.length>0&&grants[0]==PackageManager.PERMISSION_GRANTED)saveImage(path);
    else message("未授权保存到图库");
  }
  public void onDestroy(){destroyed=true;if(imageActions!=null)imageActions.dismiss();if(imageViewer!=null){imageViewer.release();imageViewer.dismiss();}if(web!=null){web.removeJavascriptInterface("NativeStudio");web.destroy();}bridgePool.shutdown();super.onDestroy();}
}
