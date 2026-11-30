package cn.zhangjian.studio;

import android.content.Context;
import android.graphics.*;
import android.view.*;
import android.widget.ImageView;

/** Local image gestures; never changes the reader WebView's zoom or scroll. */
final class ZoomImageView extends ImageView {
  static final float MAX_ZOOM=8f;
  final Matrix transform=new Matrix();
  final GestureDetector taps;
  final ScaleGestureDetector pinch;
  float zoom=1f,fit=1f,left,top,focusX,focusY;
  int imageWidth,imageHeight;
  boolean multiTouch,longPressed;
  Runnable changed=()->{};

  ZoomImageView(Context context){
    super(context);setScaleType(ScaleType.MATRIX);setBackgroundColor(Color.BLACK);
    setContentDescription("图片，可双指缩放、拖动，双击放大或还原，长按打开保存菜单");
    pinch=new ScaleGestureDetector(context,new ScaleGestureDetector.SimpleOnScaleGestureListener(){
      public boolean onScaleBegin(ScaleGestureDetector detector){focusX=detector.getFocusX();focusY=detector.getFocusY();return imageWidth>0;}
      public boolean onScale(ScaleGestureDetector detector){
        float next=Math.max(1f,Math.min(MAX_ZOOM,zoom*detector.getScaleFactor())),ratio=next/zoom;
        left=detector.getFocusX()-(focusX-left)*ratio;top=detector.getFocusY()-(focusY-top)*ratio;
        focusX=detector.getFocusX();focusY=detector.getFocusY();zoom=next;apply();return true;
      }
    });
    pinch.setQuickScaleEnabled(false);
    taps=new GestureDetector(context,new GestureDetector.SimpleOnGestureListener(){
      public boolean onDown(android.view.MotionEvent e){return true;}
      public boolean onSingleTapConfirmed(android.view.MotionEvent e){return performClick();}
      public boolean onDoubleTap(android.view.MotionEvent e){if(zoom>1.05f)reset();else zoomTo(3f,e.getX(),e.getY());return true;}
      public void onLongPress(MotionEvent e){
        if(multiTouch||pinch.isInProgress())return;
        float x=e.getX(),y=e.getY(),scale=fit*zoom;
        longPressed=x>=left&&y>=top&&x<left+imageWidth*scale&&y<top+imageHeight*scale;
      }
      public boolean onScroll(android.view.MotionEvent first,android.view.MotionEvent current,float dx,float dy){
        if(!multiTouch&&!pinch.isInProgress()&&zoom>1f){left-=dx;top-=dy;apply();}return true;
      }
    });
  }
  void setPicture(Bitmap bitmap){setImageBitmap(bitmap);imageWidth=bitmap==null?0:getDrawable().getIntrinsicWidth();imageHeight=bitmap==null?0:getDrawable().getIntrinsicHeight();zoom=1f;fitPicture();}
  void reset(){zoom=1f;fitPicture();}
  void zoomBy(float factor){zoomTo(zoom*factor,getWidth()/2f,getHeight()/2f);}
  void zoomTo(float value,float x,float y){
    if(imageWidth==0||getWidth()==0||!Float.isFinite(value))return;
    float next=Math.max(1f,Math.min(MAX_ZOOM,value)),ratio=next/zoom;
    left=x-(x-left)*ratio;top=y-(y-top)*ratio;zoom=next;apply();
  }
  void fitPicture(){
    if(imageWidth==0||imageHeight==0||getWidth()==0||getHeight()==0)return;
    fit=Math.min((float)getWidth()/imageWidth,(float)getHeight()/imageHeight);
    left=(getWidth()-imageWidth*fit*zoom)/2f;top=(getHeight()-imageHeight*fit*zoom)/2f;apply();
  }
  protected void onSizeChanged(int w,int h,int oldW,int oldH){
    super.onSizeChanged(w,h,oldW,oldH);
    if(imageWidth==0||w==0||h==0)return;
    if(oldW==0||oldH==0){fitPicture();return;}
    float centerX=(oldW/2f-left)/(fit*zoom),centerY=(oldH/2f-top)/(fit*zoom);
    fit=Math.min((float)w/imageWidth,(float)h/imageHeight);
    left=w/2f-centerX*fit*zoom;top=h/2f-centerY*fit*zoom;apply();
  }
  void apply(){
    float width=imageWidth*fit*zoom,height=imageHeight*fit*zoom;
    left=width<=getWidth()?(getWidth()-width)/2f:Math.min(0f,Math.max(getWidth()-width,left));
    top=height<=getHeight()?(getHeight()-height)/2f:Math.min(0f,Math.max(getHeight()-height,top));
    transform.setScale(fit*zoom,fit*zoom);transform.postTranslate(left,top);setImageMatrix(transform);changed.run();
  }
  public boolean onTouchEvent(MotionEvent event){
    if(imageWidth==0)return true;
    int action=event.getActionMasked();
    if(action==MotionEvent.ACTION_DOWN){multiTouch=false;longPressed=false;}
    if(event.getPointerCount()>1)multiTouch=true;
    pinch.onTouchEvent(event);taps.onTouchEvent(event);
    if(action==MotionEvent.ACTION_UP||action==MotionEvent.ACTION_CANCEL){
      boolean openMenu=action==MotionEvent.ACTION_UP&&longPressed&&!multiTouch;
      multiTouch=false;longPressed=false;
      // Opening a dialog changes window focus, so finish the touch gesture first.
      if(openMenu)performLongClick(event.getX(),event.getY());
    }
    return true;
  }
  public boolean performClick(){super.performClick();return true;}
}
