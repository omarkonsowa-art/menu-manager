package app.crumblabs.sunmiprinter

import android.util.Base64
import com.sunmi.peripheral.printer.InnerPrinterCallback
import com.sunmi.peripheral.printer.InnerPrinterManager
import com.sunmi.peripheral.printer.InnerResultCallback
import com.sunmi.peripheral.printer.SunmiPrinterService
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The built-in receipt printer on SUNMI handhelds (V2 and the like). Binds SUNMI's printer service
 * when the app starts; off SUNMI devices the bind fails and isAvailable() stays false.
 *
 * Jobs are ESC/POS bytes (Crumb draws tickets as raster pictures, so Arabic prints right). They are
 * sent in transaction mode so the callback reports whether the printer really printed them (out of
 * paper, overheated), not only that the service took them.
 */
class SunmiPrinterModule : Module() {
  private var service: SunmiPrinterService? = null

  private val connection = object : InnerPrinterCallback() {
    override fun onConnected(s: SunmiPrinterService) {
      service = s
    }

    override fun onDisconnected() {
      service = null
    }
  }

  override fun definition() = ModuleDefinition {
    Name("CrumbSunmiPrinter")

    OnCreate {
      val context = appContext.reactContext ?: return@OnCreate
      try {
        InnerPrinterManager.getInstance().bindService(context, connection)
      } catch (_: Throwable) {
        // Not a SUNMI device.
      }
    }

    OnDestroy {
      val context = appContext.reactContext ?: return@OnDestroy
      try {
        InnerPrinterManager.getInstance().unBindService(context, connection)
      } catch (_: Throwable) {
      }
    }

    Function("isAvailable") {
      val s = service ?: return@Function false
      try {
        InnerPrinterManager.getInstance().hasPrinter(s)
      } catch (_: Throwable) {
        false
      }
    }

    Function("paperWidth") {
      // getPrinterPaper(): 1 = 58 mm, 2 = 80 mm.
      when (try { service?.printerPaper } catch (_: Throwable) { null }) {
        1 -> 58
        2 -> 80
        else -> 0
      }
    }

    AsyncFunction("printRaw") { base64: String, promise: Promise ->
      val s = service
      if (s == null) {
        promise.reject("ERR_NO_PRINTER", "This device's printer isn't ready. Restart the app, or the device.", null)
        return@AsyncFunction
      }
      val problem = when (try { s.updatePrinterState() } catch (_: Throwable) { 1 }) {
        3 -> "The printer isn't connected properly"
        4 -> "The printer is out of paper"
        5 -> "The printer is too hot. Wait a minute and try again"
        6 -> "The printer's cover is open"
        7 -> "The printer's paper cutter is stuck"
        505 -> "This device has no built-in printer"
        else -> null
      }
      if (problem != null) {
        promise.reject("ERR_PRINTER_STATE", problem, null)
        return@AsyncFunction
      }
      val bytes = try {
        Base64.decode(base64, Base64.DEFAULT)
      } catch (e: IllegalArgumentException) {
        promise.reject("ERR_BAD_JOB", "The print job is unreadable", e)
        return@AsyncFunction
      }
      var answered = false
      val done = object : InnerResultCallback() {
        override fun onRunResult(isSuccess: Boolean) {}
        override fun onReturnString(result: String?) {}
        override fun onRaiseException(code: Int, msg: String?) {
          if (answered) return
          answered = true
          promise.reject("ERR_PRINT", msg ?: "The printer reported a problem ($code)", null)
        }
        override fun onPrintResult(code: Int, msg: String?) {
          if (answered) return
          answered = true
          if (code == 0) promise.resolve(null) else promise.reject("ERR_PRINT", msg ?: "The ticket didn't print", null)
        }
      }
      try {
        s.enterPrinterBuffer(true)
        s.sendRAWData(bytes, null)
        s.exitPrinterBufferWithCallback(true, done)
      } catch (e: Throwable) {
        if (!answered) {
          answered = true
          promise.reject("ERR_PRINT", e.message ?: "The ticket didn't print", e)
        }
      }
    }
  }
}
