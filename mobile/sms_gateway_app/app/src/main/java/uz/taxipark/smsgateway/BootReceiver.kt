package uz.taxipark.smsgateway

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** После перезагрузки телефона или обновления приложения шлюз запускается сам, если был включён. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val p = Prefs(ctx)
        if (p.configured && p.running) GatewayService.start(ctx)
    }
}
