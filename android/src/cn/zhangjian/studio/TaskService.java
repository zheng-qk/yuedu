package cn.zhangjian.studio;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.os.*;

/** User-started work owns the service, independently of the WebView or activity. */
public final class TaskService extends Service {
  static volatile TaskService instance;static final String CHANNEL="studio-tasks";final Handler handler=new Handler(Looper.getMainLooper());Studio studio;PowerManager.WakeLock wake;long renewedAt;
  static void start(Context c){Intent intent=new Intent(c,TaskService.class);if(Build.VERSION.SDK_INT>=26)c.startForegroundService(intent);else c.startService(intent);}
  static void changed(Context c){TaskService service=instance;if(service!=null)service.handler.post(service::refresh);}
  public void onCreate(){super.onCreate();instance=this;NotificationManager manager=getSystemService(NotificationManager.class);manager.createNotificationChannel(new NotificationChannel(CHANNEL,"小说任务与朗读",NotificationManager.IMPORTANCE_LOW));studio=Studio.get(this);wake=((PowerManager)getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"悦读:任务");wake.setReferenceCounted(false);}
  public int onStartCommand(Intent intent,int flags,int id){show();if(intent!=null&&"pause".equals(intent.getAction()))studio.narration.pause();if(intent!=null&&"play".equals(intent.getAction()))studio.narration.play();studio.pump();handler.removeCallbacks(tick);handler.postDelayed(tick,2000);return START_STICKY;}
  Notification notification(){PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);Notification.Builder b=new Notification.Builder(this,CHANNEL).setSmallIcon(cn.zhangjian.studio.R.drawable.icon_notification).setContentTitle(studio.narration.active()?"悦读 · "+studio.narration.title:"悦读 · 正在处理小说任务").setContentText(studio.narration.active()?studio.narration.status.equals("preparing")?"正在合成离线中文语音":"正在朗读；点击返回工作室":"进度和草稿会自动保存在本机").setContentIntent(open).setOnlyAlertOnce(true).setOngoing(true).setVisibility(Notification.VISIBILITY_PRIVATE);
    if(studio.narration.session!=null&&!studio.narration.chapterId.isEmpty()){String action=studio.narration.status.equals("playing")?"pause":"play";PendingIntent control=PendingIntent.getService(this,1,new Intent(this,TaskService.class).setAction(action),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);b.addAction(new Notification.Action.Builder(null,action.equals("pause")?"暂停":"播放",control).build());b.setStyle(new Notification.MediaStyle().setMediaSession(studio.narration.session.getSessionToken()).setShowActionsInCompactView(0));}return b.build();}
  private String shown;
  private String notificationKey(){return studio.narration.status+":"+studio.narration.chapterId+":"+studio.narration.title;}
  void show(){shown=notificationKey();int types=ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC;if(studio.narration.active())types|=ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK;if(Build.VERSION.SDK_INT>=29)startForeground(1,notification(),types);else startForeground(1,notification());renewWake();}
  void renewWake(){long now=SystemClock.elapsedRealtime();if(!wake.isHeld()||now-renewedAt>=10*60*1000L){wake.acquire(15*60*1000L);renewedAt=now;}}
  void refresh(){if(!studio.hasLocalWork()&&!studio.narration.active()){if(wake.isHeld())wake.release();stopForeground(STOP_FOREGROUND_REMOVE);shown=null;stopSelf();return;}if(notificationKey().equals(shown))renewWake();else show();}
  final Runnable tick=new Runnable(){public void run(){refresh();if(instance!=null)handler.postDelayed(this,5000);}};
  public void onTaskRemoved(Intent rootIntent){if(studio.hasLocalWork()||studio.narration.active()){show();handler.removeCallbacks(tick);handler.postDelayed(tick,2000);}super.onTaskRemoved(rootIntent);}
  public void onTimeout(int startId,int fgsType){studio.cancelAll();studio.narration.stop();stopSelf();}
  public void onDestroy(){handler.removeCallbacksAndMessages(null);if(wake!=null&&wake.isHeld())wake.release();instance=null;super.onDestroy();}
  public IBinder onBind(Intent intent){return null;}
}
