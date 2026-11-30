package cn.zhangjian.studio;

import android.app.Instrumentation;
import android.content.Context;
import android.os.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.json.*;

/** Run only on the test emulator, first with the private build, then after a generic upgrade. */
public final class DeviceUpdateChecks extends Instrumentation {
  private Bundle options;
  public void onCreate(Bundle args){options=args;start();}
  public void onStart(){
    Bundle result=new Bundle();
    try{
      if(!Build.FINGERPRINT.contains("generic")&&!Build.MODEL.contains("sdk"))throw new IllegalStateException("Emulator only");
      Context context=getTargetContext();
      boolean generic="generic".equals(options.getString("build"));
      final String catalog;
      try(InputStream in=context.getAssets().open("references.json")){catalog=new String(Net.read(in,32768),StandardCharsets.UTF_8);}
      if((new JSONArray(catalog).length()==0)!=generic)throw new IOException("Unexpected distribution profile");
      JSONArray references=BundledReferences.load(context,catalog);
      String name=references.getJSONObject(0).getString("name");
      byte[] bytes;
      try(InputStream in=BundledReferences.open(context,name)){bytes=Net.read(in,8*1024*1024);}
      if(bytes.length<100||Updates.computerBase(context).isEmpty())throw new IOException("Reference or computer configuration was lost");
      File digest=new File(context.getFilesDir(),"test-reference.sha256");
      if(generic){
        try(InputStream in=new FileInputStream(digest)){
          if(!Arrays.equals(Net.read(in,64),Core.sha256(bytes).getBytes(StandardCharsets.UTF_8)))throw new IOException("Reference bytes changed after upgrade");
        }
      }else try(OutputStream out=new FileOutputStream(digest)){out.write(Core.sha256(bytes).getBytes(StandardCharsets.UTF_8));}
      result.putString("result","PASS: reference bytes and computer address remain available");
      finish(0,result);
    }catch(Exception e){result.putString("result","FAIL: "+Json.clean(e));finish(1,result);}
  }
}
