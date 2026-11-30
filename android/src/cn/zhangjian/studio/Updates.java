package cn.zhangjian.studio;

import android.content.*;
import android.content.pm.*;
import android.os.Build;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

final class Updates {
  static final String GITHUB="https://github.com/zheng-qk/yuedu/releases";
  final Context context;
  final String computer;
  volatile JSONObject state=obj("status","idle","message","可通过 GitHub 检查更新。");
  private Candidate candidate;
  private long lastCheck;

  private static final class Candidate {
    final JSONObject manifest;
    final boolean github;
    Candidate(JSONObject manifest,boolean github){this.manifest=manifest;this.github=github;}
    int version(){return manifest.optInt("versionCode");}
  }

  Updates(Context c){context=c;computer=computerBase(c);}
  static String computerBase(Context context){
    SharedPreferences settings=context.getSharedPreferences("update-sources",0);
    if(!BuildInfo.COMPUTER_URL.isEmpty()&&!BuildInfo.COMPUTER_URL.equals(settings.getString("computer",""))){
      if(!settings.edit().putString("computer",BuildInfo.COMPUTER_URL).commit())throw new IllegalStateException("无法保存电脑连接地址");
    }
    return settings.getString("computer","");
  }
  JSONObject status(){return merge(state,obj("current",BuildInfo.VERSION_NAME,"currentCode",BuildInfo.VERSION_CODE));}

  synchronized void check(boolean manual){
    if(!manual&&System.currentTimeMillis()-lastCheck<6*3600000L)return;
    lastCheck=System.currentTimeMillis();
    state=obj("status","checking","message","正在检查更新…");
    Candidate github=checkSource(true),local=computer.isEmpty()?null:checkSource(false);
    candidate=local!=null&&(github==null||local.version()>=github.version())?local:github;
    if(candidate==null){state=obj("status","offline","message","暂时无法连接 GitHub 或电脑更新服务。");return;}
    JSONObject m=candidate.manifest;boolean next=candidate.version()>BuildInfo.VERSION_CODE;
    state=obj("status",next?"available":"current",
      "message",next?"新版本 "+m.optString("versionName")+" 已就绪。":"已是最新版本。",
      "source",candidate.github?"GitHub":"电脑", "versionName",m.optString("versionName"),
      "versionCode",candidate.version(),"notes",m.optString("notes",""));
  }
  private Candidate checkSource(boolean github){
    HttpURLConnection connection=null;
    try{
      connection=github?openGitHub(GITHUB+"/latest/download/manifest.json",8000):openComputer("/manifest.json",8000);
      try(InputStream in=connection.getInputStream()){
        JSONObject manifest=parse(new String(Net.read(in,32768),StandardCharsets.UTF_8));
        validateManifest(manifest);return new Candidate(manifest,github);
      }
    }catch(Exception error){return null;}
    finally{if(connection!=null)connection.disconnect();}
  }
  static void validateManifest(JSONObject m)throws Exception {
    String name=m.optString("versionName");int code=m.optInt("versionCode");
    if(!m.optString("applicationId").equals("cn.zhangjian.studio")||!name.matches("[0-9]+(?:\\.[0-9]+){1,3}")||
      code<1||!m.optString("apk").equals("zhangjian-"+name+"-"+code+".apk")||
      !m.optString("sha256").matches("[a-f0-9]{64}")||!BuildInfo.SIGNER_SHA256.equals(m.optString("signerSha256"))||
      m.optLong("size")<1000||m.optLong("size")>150*1024*1024)throw new IOException("更新清单无效");
  }
  private HttpURLConnection openComputer(String path,int timeout)throws Exception {
    HttpURLConnection connection=Net.connect(computer+path,"GET",Net.headers(),null,new Net.Cancel(),true);
    connection.setReadTimeout(timeout);return connection;
  }
  static boolean githubUrl(URI url){
    if(!"https".equals(url.getScheme())||url.getUserInfo()!=null||url.getFragment()!=null||url.getPort()!=-1)return false;
    String host=url.getHost();
    return "release-assets.githubusercontent.com".equals(host)||"objects.githubusercontent.com".equals(host)||
      "github.com".equals(host)&&url.getPath().startsWith("/zheng-qk/yuedu/releases/");
  }
  private static HttpURLConnection openGitHub(String address,int timeout)throws Exception {
    URI uri=URI.create(address);
    for(int redirects=0;redirects<5;redirects++){
      if(!githubUrl(uri))throw new IOException("GitHub 更新跳转地址无效");
      HttpURLConnection connection=(HttpURLConnection)uri.toURL().openConnection();
      connection.setInstanceFollowRedirects(false);connection.setConnectTimeout(5000);connection.setReadTimeout(timeout);
      boolean keep=false;
      try{
        int status=connection.getResponseCode();
        if(status==200){keep=true;return connection;}
        String location=connection.getHeaderField("Location");
        if((status!=301&&status!=302&&status!=303&&status!=307&&status!=308)||location==null)throw new IOException("GitHub 更新地址返回 HTTP "+status);
        try{uri=uri.resolve(location);}catch(IllegalArgumentException e){throw new IOException("GitHub 更新跳转地址无效");}
      }finally{if(!keep)connection.disconnect();}
    }
    throw new IOException("GitHub 更新跳转次数过多");
  }
  synchronized File download()throws Exception {
    Candidate next=candidate;
    if(next==null||next.version()<=BuildInfo.VERSION_CODE)throw new IOException("请先检查新版本");
    JSONObject m=next.manifest;validateManifest(m);
    state=obj("status","downloading","message","正在下载并校验安装包…");
    File dir=new File(context.getCacheDir(),"updates");dir.mkdirs();
    File temp=new File(dir,"update.apk.part"),apk=new File(dir,"update.apk");
    HttpURLConnection connection=null;
    try{
      String name=m.optString("apk"),version=m.optString("versionName");
      connection=next.github?openGitHub(GITHUB+"/download/v"+version+"/"+name,30000):openComputer("/"+name,30000);
      long expected=m.optLong("size"),count=0;MessageDigest digest=MessageDigest.getInstance("SHA-256");
      try(InputStream in=connection.getInputStream();OutputStream out=new FileOutputStream(temp)){
        byte[] block=new byte[32768];int n;
        while((n=in.read(block))>=0){count+=n;if(count>expected)throw new IOException("安装包大小超出清单");out.write(block,0,n);digest.update(block,0,n);}
      }
      if(count!=expected||!hex(digest.digest()).equals(m.optString("sha256")))throw new IOException("安装包校验失败");
      verifyApk(temp,next.version());
      Files.move(temp.toPath(),apk.toPath(),StandardCopyOption.REPLACE_EXISTING,StandardCopyOption.ATOMIC_MOVE);
      state=obj("status","ready","message","校验完成，请由系统确认安装。","versionName",version);
      return apk;
    }catch(Exception e){temp.delete();state=obj("status","error","message",clean(e));throw e;}
    finally{if(connection!=null)connection.disconnect();}
  }
  @SuppressWarnings("deprecation") void verifyApk(File file,int version)throws Exception {PackageInfo info=context.getPackageManager().getPackageArchiveInfo(file.getAbsolutePath(),Build.VERSION.SDK_INT>=28?PackageManager.GET_SIGNING_CERTIFICATES:PackageManager.GET_SIGNATURES);if(info==null||!context.getPackageName().equals(info.packageName))throw new IOException("安装包身份不匹配");long code=Build.VERSION.SDK_INT>=28?info.getLongVersionCode():info.versionCode;if(code!=version||code<=BuildInfo.VERSION_CODE)throw new IOException("安装包版本不匹配或尝试降级");android.content.pm.Signature[] signatures=Build.VERSION.SDK_INT>=28?info.signingInfo.getApkContentsSigners():info.signatures;if(signatures==null||signatures.length!=1||!hex(MessageDigest.getInstance("SHA-256").digest(signatures[0].toByteArray())).equals(BuildInfo.SIGNER_SHA256))throw new IOException("安装包签名不属于悦读，已拒绝安装");}
  static String hex(byte[] bytes){StringBuilder out=new StringBuilder();for(byte b:bytes)out.append(String.format(Locale.ROOT,"%02x",b&255));return out.toString();}
}
