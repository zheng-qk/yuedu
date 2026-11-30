package cn.zhangjian.studio;

import android.app.*;
import android.content.*;
import android.net.*;
import android.os.*;
import android.provider.Settings;
import java.util.*;
import org.json.*;
import static cn.zhangjian.studio.Json.*;

/** App-specific power settings and content-free interruption diagnostics. */
final class Background {
  static JSONObject status(Context c){PowerManager pm=c.getSystemService(PowerManager.class);ActivityManager am=c.getSystemService(ActivityManager.class);return obj("batteryExempt",pm.isIgnoringBatteryOptimizations(c.getPackageName()),"restricted",Build.VERSION.SDK_INT>=28&&am.isBackgroundRestricted(),"notifications",c.getSystemService(NotificationManager.class).areNotificationsEnabled(),"huawei",Build.MANUFACTURER.equalsIgnoreCase("HUAWEI")||Build.MANUFACTURER.equalsIgnoreCase("HONOR"));}
  static String networkStatus(Context context){
    try{
      ConnectivityManager manager=context.getSystemService(ConnectivityManager.class);
      Network network=manager.getActiveNetwork();
      if(network==null)return "offline";
      NetworkCapabilities capabilities=manager.getNetworkCapabilities(network);
      if(capabilities==null)return "unknown";
      if(!capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN))return "direct";
      LinkProperties links=manager.getLinkProperties(network);
      if(links==null)return "vpn";
      for(RouteInfo route:links.getRoutes())if(route.isDefaultRoute())return "vpn";
      return "split-vpn";
    }catch(SecurityException e){return "unknown";}
  }
  static JSONObject snapshot(Context c){JSONObject out=status(c);PowerManager pm=c.getSystemService(PowerManager.class);ConnectivityManager cm=c.getSystemService(ConnectivityManager.class);NetworkCapabilities network=cm.getNetworkCapabilities(cm.getActiveNetwork());set(out,"networkAvailable",network!=null&&network.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET));set(out,"screenOn",pm.isInteractive());set(out,"deviceIdle",pm.isDeviceIdleMode());set(out,"serviceRunning",TaskService.instance!=null);set(out,"at",now());return out;}
  static JSONObject lastExit(Context c){if(Build.VERSION.SDK_INT<30)return obj();try{List<ApplicationExitInfo> exits=c.getSystemService(ActivityManager.class).getHistoricalProcessExitReasons(c.getPackageName(),0,1);if(exits.isEmpty())return obj();ApplicationExitInfo e=exits.get(0);return obj("reason",e.getReason(),"at",e.getTimestamp(),"importance",e.getImportance());}catch(Exception ignored){return obj();}}
  static void settings(Activity a){JSONObject s=status(a);boolean huawei=s.optBoolean("huawei");String text="写作或配图时，悦读需要在锁屏后继续接收结果。请允许悦读在后台运行，并保留任务通知。"+(huawei?"\n\n华为手机还需在「应用启动管理」中关闭悦读的自动管理，允许后台活动；在「电池 → 更多电池设置」开启「休眠时始终保持网络连接」。":"");new AlertDialog.Builder(a).setTitle("允许后台完成任务").setMessage(text).setPositiveButton(s.optBoolean("batteryExempt")?"应用设置":"允许后台运行",(d,w)->{try{Intent intent=s.optBoolean("batteryExempt")?new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+a.getPackageName())):new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,Uri.parse("package:"+a.getPackageName()));a.startActivity(intent);}catch(Exception e){a.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));}}).setNeutralButton("通知设置",(d,w)->a.startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE,a.getPackageName()))).setNegativeButton("稍后",null).show();}
}
