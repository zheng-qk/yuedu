package cn.zhangjian.studio;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import java.io.*;
import java.nio.file.Files;
import java.util.UUID;

final class ImageGallery {
  static final String ALBUM="悦读";

  static void save(Context context,String filename,String mime,ImageViewer.Source source)throws IOException {
    try(InputStream input=source.open()){
      if(Build.VERSION.SDK_INT>=Build.VERSION_CODES.Q)saveToMediaStore(context.getContentResolver(),filename,mime,input);
      else saveToPictures(context,filename,mime,input);
    }
  }

  private static void saveToMediaStore(ContentResolver resolver,String filename,String mime,InputStream input)throws IOException {
    ContentValues values=new ContentValues();
    values.put(MediaStore.MediaColumns.DISPLAY_NAME,filename);
    values.put(MediaStore.MediaColumns.MIME_TYPE,mime);
    values.put(MediaStore.MediaColumns.RELATIVE_PATH,Environment.DIRECTORY_PICTURES+"/"+ALBUM);
    values.put(MediaStore.MediaColumns.IS_PENDING,1);
    Uri target=resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),values);
    if(target==null)throw new IOException("无法在图库中创建图片");
    try{
      try(OutputStream output=resolver.openOutputStream(target,"w")){
        if(output==null)throw new IOException("无法写入图库");
        copy(input,output);
      }
      values.clear();values.put(MediaStore.MediaColumns.IS_PENDING,0);
      if(resolver.update(target,values,null,null)!=1)throw new IOException("图库未能确认保存结果");
    }catch(IOException|RuntimeException error){
      try{resolver.delete(target,null,null);}catch(RuntimeException cleanup){error.addSuppressed(cleanup);}
      throw error;
    }
  }

  @SuppressWarnings("deprecation") private static void saveToPictures(Context context,String filename,String mime,InputStream input)throws IOException {
    File album=new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),ALBUM);
    if(!album.isDirectory()&&!album.mkdirs()&&!album.isDirectory())throw new IOException("无法创建悦读相册");
    File destination=new File(album,filename);
    if(destination.exists()){
      int dot=filename.lastIndexOf('.');
      destination=new File(album,filename.substring(0,dot)+"-"+UUID.randomUUID().toString().substring(0,8)+filename.substring(dot));
    }
    File temp=File.createTempFile(".saving-",".tmp",album);
    try{
      try(OutputStream output=new FileOutputStream(temp)){copy(input,output);}
      Files.move(temp.toPath(),destination.toPath());
    }finally{Files.deleteIfExists(temp.toPath());}
    MediaScannerConnection.scanFile(context,new String[]{destination.getAbsolutePath()},new String[]{mime},null);
  }

  private static void copy(InputStream input,OutputStream output)throws IOException {
    byte[] buffer=new byte[64*1024];boolean hadData=false;
    for(int count;(count=input.read(buffer))!=-1;){
      output.write(buffer,0,count);hadData|=count>0;
    }
    if(!hadData)throw new IOException("图片文件为空");
  }
}
