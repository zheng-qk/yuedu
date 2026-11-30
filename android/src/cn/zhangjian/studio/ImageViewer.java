package cn.zhangjian.studio;

import android.app.*;
import android.graphics.*;
import android.graphics.drawable.ColorDrawable;
import android.media.ExifInterface;
import android.os.*;
import android.view.*;
import android.widget.*;
import java.io.*;
import java.util.concurrent.*;
import java.util.function.Consumer;

/** Full-screen local viewer with bounded background decoding and one owner. */
final class ImageViewer extends Dialog {
  interface Source {InputStream open()throws IOException;}
  static final long MAX_PIXELS=8L*1024*1024;
  static final int MAX_EDGE=4096;
  final ZoomImageView image;
  final TextView status,percentage;
  final Button close,smaller,larger,reset;
  final ProgressBar loading;
  final Source source;
  final ExecutorService executor;
  final Handler main=new Handler(Looper.getMainLooper());
  Bitmap bitmap;Future<?> decoding;boolean disposed,started;

  @SuppressWarnings("deprecation") ImageViewer(Activity activity,Source input,ExecutorService pool,Consumer<ImageViewer> onClosed){
    super(activity,android.R.style.Theme_Material_NoActionBar);source=input;executor=pool;
    LinearLayout root=new LinearLayout(activity);root.setOrientation(LinearLayout.VERTICAL);root.setBackgroundColor(Color.BLACK);
    root.setOnApplyWindowInsetsListener((view,insets)->{view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());return insets;});
    LinearLayout header=new LinearLayout(activity);header.setGravity(Gravity.CENTER_VERTICAL);header.setPadding(dp(12),0,dp(8),0);
    TextView title=label("查看图片",16);header.addView(title,new LinearLayout.LayoutParams(0,dp(56),1));title.setGravity(Gravity.CENTER_VERTICAL);
    close=button("×","关闭图片",()->dismiss());header.addView(close,new LinearLayout.LayoutParams(dp(52),dp(52)));root.addView(header);
    FrameLayout canvas=new FrameLayout(activity);image=new ZoomImageView(activity);canvas.addView(image,new FrameLayout.LayoutParams(-1,-1));
    loading=new ProgressBar(activity);FrameLayout.LayoutParams spinner=new FrameLayout.LayoutParams(dp(44),dp(44),Gravity.CENTER);canvas.addView(loading,spinner);
    status=label("",15);status.setGravity(Gravity.CENTER);status.setPadding(dp(24),0,dp(24),0);status.setVisibility(View.GONE);canvas.addView(status,new FrameLayout.LayoutParams(-1,-1));
    root.addView(canvas,new LinearLayout.LayoutParams(-1,0,1));
    TextView hint=label("双指缩放 · 双击放大或还原 · 长按保存",12);hint.setTextColor(0xffbbbbbb);hint.setGravity(Gravity.CENTER);root.addView(hint,new LinearLayout.LayoutParams(-1,dp(32)));
    LinearLayout controls=new LinearLayout(activity);controls.setGravity(Gravity.CENTER);
    smaller=button("−","缩小图片",()->image.zoomBy(1f/1.5f));larger=button("＋","放大图片",()->image.zoomBy(1.5f));reset=button("还原","还原图片大小",()->image.reset());percentage=label("100%",14);percentage.setGravity(Gravity.CENTER);
    controls.addView(smaller,new LinearLayout.LayoutParams(dp(56),dp(52)));controls.addView(percentage,new LinearLayout.LayoutParams(dp(72),dp(52)));controls.addView(larger,new LinearLayout.LayoutParams(dp(56),dp(52)));controls.addView(reset,new LinearLayout.LayoutParams(dp(76),dp(52)));root.addView(controls,new LinearLayout.LayoutParams(-1,dp(60)));
    image.changed=()->{percentage.setText(Math.round(image.zoom*100)+"%");smaller.setEnabled(bitmap!=null&&image.zoom>1.01f);larger.setEnabled(bitmap!=null&&image.zoom<ZoomImageView.MAX_ZOOM-.01f);reset.setEnabled(bitmap!=null&&image.zoom>1.01f);};image.changed.run();
    setContentView(root);setCancelable(true);setCanceledOnTouchOutside(false);
    Window window=getWindow();if(window!=null){window.setBackgroundDrawable(new ColorDrawable(Color.BLACK));window.setNavigationBarColor(Color.BLACK);window.setStatusBarColor(Color.BLACK);window.getDecorView().setSystemUiVisibility(0);window.setDimAmount(0);}
    setOnDismissListener(dialog->{release();onClosed.accept(this);});
  }
  int dp(int value){return Math.round(value*getContext().getResources().getDisplayMetrics().density);}
  TextView label(String text,int size){TextView view=new TextView(getContext());view.setText(text);view.setTextSize(size);view.setTextColor(Color.WHITE);return view;}
  Button button(String text,String description,Runnable action){Button view=new Button(getContext());view.setText(text);view.setTextSize(text.equals("还原")?14:24);view.setTextColor(Color.WHITE);view.setBackgroundColor(Color.TRANSPARENT);view.setPadding(0,0,0,0);view.setContentDescription(description);view.setOnClickListener(v->action.run());return view;}
  protected void onStart(){super.onStart();getWindow().setLayout(-1,-1);if(started)return;started=true;
    try{decoding=executor.submit(()->{Bitmap decoded=null;try{decoded=decode(source);Bitmap ready=decoded;main.post(()->{if(disposed){ready.recycle();return;}bitmap=ready;loading.setVisibility(View.GONE);image.setPicture(ready);});}catch(Exception|OutOfMemoryError error){if(decoded!=null)decoded.recycle();main.post(()->{if(!disposed){loading.setVisibility(View.GONE);status.setText("图片加载失败，请关闭后重试");status.setVisibility(View.VISIBLE);}});}});}catch(RejectedExecutionException error){loading.setVisibility(View.GONE);status.setText("图片暂时无法打开");status.setVisibility(View.VISIBLE);}
  }
  static Bitmap decode(Source source)throws IOException {
    BitmapFactory.Options options=new BitmapFactory.Options();options.inJustDecodeBounds=true;
    try(InputStream input=source.open()){BitmapFactory.decodeStream(input,null,options);}
    if(options.outWidth<=0||options.outHeight<=0)throw new IOException("Invalid image");
    int sample=1;while((((long)options.outWidth+sample-1)/sample)*(((long)options.outHeight+sample-1)/sample)>MAX_PIXELS||((long)Math.max(options.outWidth,options.outHeight)+sample-1)/sample>MAX_EDGE)sample*=2;
    int orientation=ExifInterface.ORIENTATION_NORMAL;try(InputStream input=source.open()){orientation=new ExifInterface(input).getAttributeInt(ExifInterface.TAG_ORIENTATION,ExifInterface.ORIENTATION_NORMAL);}catch(IOException ignored){}
    options.inSampleSize=sample;options.inJustDecodeBounds=false;options.inPreferredConfig=Bitmap.Config.ARGB_8888;Bitmap decoded;
    try(InputStream input=source.open()){decoded=BitmapFactory.decodeStream(input,null,options);}
    if(decoded==null)throw new IOException("Invalid image");
    Matrix transform=new Matrix();switch(orientation){
      case ExifInterface.ORIENTATION_FLIP_HORIZONTAL:transform.setScale(-1,1);break;
      case ExifInterface.ORIENTATION_ROTATE_180:transform.setRotate(180);break;
      case ExifInterface.ORIENTATION_FLIP_VERTICAL:transform.setScale(1,-1);break;
      case ExifInterface.ORIENTATION_TRANSPOSE:transform.setRotate(90);transform.postScale(-1,1);break;
      case ExifInterface.ORIENTATION_ROTATE_90:transform.setRotate(90);break;
      case ExifInterface.ORIENTATION_TRANSVERSE:transform.setRotate(-90);transform.postScale(-1,1);break;
      case ExifInterface.ORIENTATION_ROTATE_270:transform.setRotate(-90);break;
    }
    if(transform.isIdentity())return decoded;
    try{Bitmap oriented=Bitmap.createBitmap(decoded,0,0,decoded.getWidth(),decoded.getHeight(),transform,true);if(oriented!=decoded)decoded.recycle();return oriented;}catch(RuntimeException|OutOfMemoryError error){decoded.recycle();throw error;}
  }
  void release(){if(disposed)return;disposed=true;if(decoding!=null)decoding.cancel(true);image.setPicture(null);if(bitmap!=null){bitmap.recycle();bitmap=null;}}
}
