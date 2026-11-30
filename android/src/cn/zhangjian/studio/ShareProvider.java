package cn.zhangjian.studio;

import android.content.*;
import android.database.*;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.*;

/** Read-only URI grants for a single exported backup, TXT, or verified APK. */
public final class ShareProvider extends ContentProvider {
  public boolean onCreate(){return true;}
  static Uri uri(Context c,File f)throws IOException {String root=c.getFilesDir().getCanonicalPath(),cache=c.getCacheDir().getCanonicalPath(),path=f.getCanonicalPath();String relative;if(path.startsWith(root+"/backups/"))relative="backups/"+f.getName();else if(path.startsWith(cache+"/exports/"))relative="exports/"+f.getName();else if(path.equals(cache+"/updates/update.apk"))relative="updates/update.apk";else throw new IOException("文件不可分享");return new Uri.Builder().scheme("content").authority(c.getPackageName()+".files").path(relative).build();}
  File resolve(Uri uri)throws FileNotFoundException {String path=uri.getPath();if(path==null||!path.matches("/(?:backups/[A-Za-z0-9.-]+\\.zip|exports/[A-Za-z0-9.-]+\\.txt|updates/update\\.apk)"))throw new FileNotFoundException();return new File(path.startsWith("/backups/")?getContext().getFilesDir():getContext().getCacheDir(),path.substring(1));}
  public ParcelFileDescriptor openFile(Uri uri,String mode)throws FileNotFoundException {if(!mode.equals("r"))throw new FileNotFoundException("只读");return ParcelFileDescriptor.open(resolve(uri),ParcelFileDescriptor.MODE_READ_ONLY);}
  public String getType(Uri uri){return uri.getPath().endsWith(".apk")?"application/vnd.android.package-archive":uri.getPath().endsWith(".zip")?"application/zip":"text/plain";}
  public Cursor query(Uri uri,String[] projection,String selection,String[] args,String order){try{File f=resolve(uri);String[] columns=projection==null?new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE}:projection;MatrixCursor c=new MatrixCursor(columns);Object[] row=new Object[columns.length];for(int i=0;i<columns.length;i++)row[i]=columns[i].equals(OpenableColumns.DISPLAY_NAME)?f.getName():columns[i].equals(OpenableColumns.SIZE)?f.length():null;c.addRow(row);return c;}catch(Exception e){return null;}}
  public Uri insert(Uri u,ContentValues v){throw new UnsupportedOperationException();}public int update(Uri u,ContentValues v,String s,String[] a){throw new UnsupportedOperationException();}public int delete(Uri u,String s,String[] a){throw new UnsupportedOperationException();}
}
