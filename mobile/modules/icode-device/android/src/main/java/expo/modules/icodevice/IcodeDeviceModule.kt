package expo.modules.icodevice

import android.Manifest
import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import com.journeyapps.barcodescanner.ScanIntentResult
import com.journeyapps.barcodescanner.ScanOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

private const val CHANNEL_ID = "attention"
private const val EXTRA_NOTIFICATION_DATA = "expo.modules.icodevice.NOTIFICATION_DATA"
private const val SCAN_REQUEST_CODE = 47121

class IcodeDeviceModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private var scanPromise: Promise? = null
  private var pendingNotification: Map<String, String>? = null

  private fun parseNotificationData(intent: Intent?): Map<String, String>? {
    if (intent == null) return null
    val raw = intent.getStringExtra(EXTRA_NOTIFICATION_DATA) ?: return null
    intent.removeExtra(EXTRA_NOTIFICATION_DATA)
    return try {
      val json = JSONObject(raw)
      val data = mutableMapOf<String, String>()
      val keys = json.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        val value = json.optString(key, "")
        if (value.isNotEmpty()) data[key] = value
      }
      data
    } catch (_: Throwable) {
      null
    }
  }

  private fun handleNotificationIntent(intent: Intent?) {
    val data = parseNotificationData(intent) ?: return
    pendingNotification = data
    val payload = HashMap<String, Any?>()
    for ((key, value) in data) payload[key] = value
    sendEvent("onNotification", payload)
  }

  override fun definition() = ModuleDefinition {
    Name("IcodeDevice")
    Events("onNotification")

    AsyncFunction("showNotification") { title: String, body: String, data: Map<String, Any?>, promise: Promise ->
      try {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          if (manager.getNotificationChannel(CHANNEL_ID) == null) {
            manager.createNotificationChannel(
              NotificationChannel(CHANNEL_ID, "Attention", NotificationManager.IMPORTANCE_DEFAULT)
            )
          }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
          context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
          promise.resolve(null)
          return@AsyncFunction
        }
        val payload = JSONObject()
        for ((key, value) in data) payload.put(key, value?.toString() ?: "")
        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()
        // Start a fresh task with the notification intent. If Android killed the
        // process while the task stayed in recents, SINGLE_TOP/CLEAR_TOP can bring
        // the old task back with its original launcher intent and drop our extras.
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        launchIntent.putExtra(EXTRA_NOTIFICATION_DATA, payload.toString())
        val requestCode = (System.currentTimeMillis() and 0x7fffffff).toInt()
        val pendingIntent = PendingIntent.getActivity(
          context,
          requestCode,
          launchIntent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
          .setSmallIcon(android.R.drawable.ic_dialog_info)
          .setContentTitle(title)
          .setContentText(body)
          .setStyle(NotificationCompat.BigTextStyle().bigText(body))
          .setAutoCancel(true)
          .setContentIntent(pendingIntent)
          .build()
        manager.notify(requestCode, notification)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.reject("ERR_NOTIFICATION", error.message ?: "Could not show notification", error)
      }
    }

    AsyncFunction("getInitialNotification") { promise: Promise ->
      // On a cold start the module may not have received an
      // OnActivityEntersForeground callback yet, so read the activity intent
      // that launched the process before reporting no initial notification.
      if (pendingNotification == null) {
        val fromIntent = parseNotificationData(appContext.currentActivity?.intent)
        if (fromIntent != null) pendingNotification = fromIntent
      }
      val data = pendingNotification
      pendingNotification = null
      if (data == null) {
        promise.resolve(null)
      } else {
        val payload = HashMap<String, Any?>()
        for ((key, value) in data) payload[key] = value
        promise.resolve(payload)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("scanQr") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("ERR_SCAN", "No foreground activity", null)
        return@AsyncFunction
      }
      if (scanPromise != null) {
        promise.reject("ERR_SCAN", "A QR scan is already in progress", null)
        return@AsyncFunction
      }
      try {
        val options = ScanOptions()
          .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
          .setPrompt("Scan the iCode pairing QR code")
          .setBeepEnabled(false)
          .setOrientationLocked(false)
        scanPromise = promise
        activity.startActivityForResult(options.createScanIntent(activity), SCAN_REQUEST_CODE)
      } catch (error: Throwable) {
        scanPromise = null
        promise.reject("ERR_SCAN", error.message ?: "Could not open the QR scanner", error)
      }
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, payload ->
      if (payload.requestCode != SCAN_REQUEST_CODE) return@OnActivityResult
      val promise = scanPromise ?: return@OnActivityResult
      scanPromise = null
      val result = ScanIntentResult.parseActivityResult(payload.resultCode, payload.data)
      val contents: String? = result.contents
      if (payload.resultCode == Activity.RESULT_OK && contents != null && contents.isNotBlank()) {
        promise.resolve(contents)
      } else {
        promise.resolve(null)
      }
    }

    OnNewIntent { intent ->
      handleNotificationIntent(intent)
    }

    OnActivityEntersForeground {
      handleNotificationIntent(appContext.currentActivity?.intent)
    }
  }
}
