package cn.zhangjian.studio;

import android.content.Context;
import android.security.keystore.*;
import java.security.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.Base64;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

final class Vault {
  private final java.io.File file;
  Vault(Context context){this(new java.io.File(context.getFilesDir(),"credentials.enc"));}
  Vault(java.io.File target){file=target;}
  private SecretKey key()throws Exception{KeyStore ks=KeyStore.getInstance("AndroidKeyStore");ks.load(null);String alias="zhangjian.credentials.v1";if(!ks.containsAlias(alias)){KeyGenerator g=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");g.init(new KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());g.generateKey();}return (SecretKey)ks.getKey(alias,null);}
  synchronized JSONObject read(){if(!file.isFile())return obj();try{JSONObject e=parse(new String(Files.readAllBytes(file.toPath()),StandardCharsets.UTF_8));Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.getDecoder().decode(e.optString("iv"))));return parse(new String(c.doFinal(Base64.getDecoder().decode(e.optString("data"))),StandardCharsets.UTF_8));}catch(Exception e){throw new IllegalStateException("无法解密本机登录凭据，请在设置中重新配置",e);}}
  volatile long revision;
  synchronized void write(JSONObject v){try{Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.ENCRYPT_MODE,key());byte[] bytes=c.doFinal(v.toString().getBytes(StandardCharsets.UTF_8));Path temp=new java.io.File(file.getParentFile(),"credentials.enc.new").toPath();Files.write(temp,obj("iv",Base64.getEncoder().encodeToString(c.getIV()),"data",Base64.getEncoder().encodeToString(bytes)).toString().getBytes(StandardCharsets.UTF_8));Files.move(temp,file.toPath(),StandardCopyOption.REPLACE_EXISTING,StandardCopyOption.ATOMIC_MOVE);revision++;}catch(Exception e){throw new IllegalStateException("无法保存登录凭据",e);}}
  synchronized void put(String key,JSONObject value){write(set(read(),key,value));}
  synchronized void putAll(JSONObject values){write(merge(read(),values));}
}
