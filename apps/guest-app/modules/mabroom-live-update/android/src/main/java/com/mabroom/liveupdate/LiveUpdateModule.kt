package com.mabroom.liveupdate

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * One live notification per order, drawn from the same props as the iOS Live Activity
 * (src/live/props.ts, liveProps() in apps/api/src/customer-push.ts).
 *
 * Android 16+ (API 36): a Live Update. It is a promoted ongoing notification with ProgressStyle (one
 * segment per step of the order) and a status bar chip showing the latest arrival time. Older
 * versions get an ongoing notification with a plain progress bar. Once the order is delivered, failed
 * or cancelled, the notification stops being ongoing and can be swiped away.
 */
class LiveUpdateModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val manager: NotificationManager
    get() = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  override fun definition() = ModuleDefinition {
    Name("MabroomLiveUpdate")

    /** Whether this phone shows promoted Live Updates (Android 16+, and the guest hasn't turned them off). */
    Function("canPromote") {
      Build.VERSION.SDK_INT >= API_36 && manager.canPostPromotedNotifications()
    }

    /** Draws or redraws the order's notification. False when notifications are off. */
    AsyncFunction("show") { props: Map<String, Any?> ->
      show(props)
    }

    AsyncFunction("cancel") { number: String ->
      manager.cancel(number, NOTIFICATION_ID)
    }
  }

  private fun show(props: Map<String, Any?>): Boolean {
    if (!manager.areNotificationsEnabled()) return false
    val number = props.string("number") ?: return false
    ensureChannel()

    val title = props.string("title") ?: number
    val body = props.string("body") ?: ""
    val steps = props.int("steps").coerceAtLeast(1)
    val step = props.int("step").coerceIn(0, steps)
    val final = props["final"] == true
    val failed = props["failed"] == true
    val loud = props["loud"] == true
    val pin = props.string("pin")

    val text = if (pin != null && !final) "$body\nPIN $pin".trim() else body
    val builder = Notification.Builder(context, CHANNEL)
      .setSmallIcon(smallIcon())
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(Notification.BigTextStyle().bigText(text))
      .setColor(BRAND)
      .setCategory(Notification.CATEGORY_PROGRESS)
      .setShowWhen(false)
      .setOnlyAlertOnce(!loud)
      .setOngoing(!final)
      .setAutoCancel(final)
      .setContentIntent(openIntent(props.string("url"), number))

    if (Build.VERSION.SDK_INT >= API_36 && !final) {
      promote(builder, step, steps, props.string("etaLatest"), props["rtl"] == true)
    } else if (!final || !failed) {
      builder.setProgress(steps, if (final) steps else step, false)
    }

    manager.notify(number, NOTIFICATION_ID, builder.build())
    return true
  }

  /** Android 16 Live Update: segmented progress, the arrival time in the status bar chip, and promotion. */
  private fun promote(builder: Notification.Builder, step: Int, steps: Int, etaLatest: String?, rtl: Boolean) {
    if (Build.VERSION.SDK_INT < API_36) return
    val style = Notification.ProgressStyle()
      .setStyledByProgress(true)
      .setProgressSegments(List(steps) { Notification.ProgressStyle.Segment(1).setColor(BRAND) })
      .setProgress(step)
    builder.setStyle(style)
    builder.setRequestPromotedOngoing(true)
    clock(etaLatest, rtl)?.let { builder.setShortCriticalText(it) }
  }

  /** The order's latest arrival time on the phone's clock, short enough for the status bar chip. */
  private fun clock(iso: String?, rtl: Boolean): String? {
    if (iso == null) return null
    return try {
      val locale = if (rtl) Locale.forLanguageTag("ar-EG") else Locale.forLanguageTag("en-GB")
      DateTimeFormatter.ofPattern("h:mm", locale).withZone(ZoneId.systemDefault()).format(Instant.parse(iso))
    } catch (e: Exception) {
      null
    }
  }

  /** Tapping opens the order in the app (mabroom://order/<number>). */
  private fun openIntent(url: String?, number: String): PendingIntent {
    val uri = Uri.parse(url ?: "mabroom://order/${Uri.encode(number)}")
    val intent = Intent(Intent.ACTION_VIEW, uri).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(context, number.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  /** The app sets the channel up when it asks for notifications; a push can arrive before that, so make sure. */
  private fun ensureChannel() {
    if (manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, "Order updates", NotificationManager.IMPORTANCE_DEFAULT))
    }
  }

  /** expo-notifications' icon when the app has one, else the app's own icon. */
  private fun smallIcon(): Int {
    val id = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
    return if (id != 0) id else context.applicationInfo.icon
  }

  private fun Map<String, Any?>.string(key: String): String? = (this[key] as? String)?.takeIf { it.isNotBlank() }

  private fun Map<String, Any?>.int(key: String): Int = (this[key] as? Number)?.toInt() ?: 0

  companion object {
    /** Android 16 (Baklava): Live Updates, ProgressStyle and the status bar chip. */
    private const val API_36 = 36
    /** Same channel as expo-notifications' default (app.json) and push.ts. */
    private const val CHANNEL = "order-live"
    /** One notification per order: tagged with the order number, always this id. */
    private const val NOTIFICATION_ID = 7301
    private val BRAND = Color.parseColor("#F96015")
  }
}
