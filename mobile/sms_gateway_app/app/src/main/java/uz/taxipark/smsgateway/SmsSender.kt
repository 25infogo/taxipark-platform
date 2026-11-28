package uz.taxipark.smsgateway

import android.annotation.SuppressLint
import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.telephony.SmsManager
import android.telephony.SubscriptionManager
import androidx.core.content.ContextCompat
import java.util.concurrent.ConcurrentHashMap

/**
 * Отправка SMS через SmsManager с подтверждением отправки и доставки.
 * Длинный текст делится на части; сообщение считается отправленным, когда отправлены все части,
 * ошибочным — если хотя бы одна часть не ушла. onResult(id, "SENT" | "DELIVERED" | "FAILED", ошибка).
 */
class SmsSender(private val ctx: Context, private val onResult: (String, String, String?) -> Unit) {
    private class Pending(var parts: Int, var failed: String? = null, var delivered: Int = 0)
    private val pending = ConcurrentHashMap<String, Pending>()

    private val sentReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            val id = i.getStringExtra("id") ?: return
            val p = pending[id] ?: return
            if (resultCode != Activity.RESULT_OK && p.failed == null) p.failed = errorName(resultCode)
            p.parts--
            if (p.parts == 0) {
                if (p.failed != null) { pending.remove(id); onResult(id, "FAILED", p.failed) }
                else onResult(id, "SENT", null)
            }
        }
    }
    private val deliveredReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            val id = i.getStringExtra("id") ?: return
            val total = i.getIntExtra("total", 1)
            val p = pending[id] ?: return
            if (++p.delivered >= total) { pending.remove(id); onResult(id, "DELIVERED", null) }
        }
    }

    fun register() {
        ContextCompat.registerReceiver(ctx, sentReceiver, IntentFilter(ACTION_SENT), ContextCompat.RECEIVER_NOT_EXPORTED)
        ContextCompat.registerReceiver(ctx, deliveredReceiver, IntentFilter(ACTION_DELIVERED), ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    fun unregister() {
        runCatching { ctx.unregisterReceiver(sentReceiver) }
        runCatching { ctx.unregisterReceiver(deliveredReceiver) }
    }

    @SuppressLint("MissingPermission")
    fun send(job: SmsJob) {
        try {
            val sms = manager(job.simSlot)
            val parts = sms.divideMessage(job.text)
            pending[job.id] = Pending(parts.size)
            val sent = ArrayList<PendingIntent>()
            val delivered = ArrayList<PendingIntent>()
            parts.indices.forEach { n ->
                sent += pi(ACTION_SENT, job.id, n, parts.size)
                delivered += pi(ACTION_DELIVERED, job.id, n, parts.size)
            }
            if (parts.size == 1) sms.sendTextMessage(job.phone, null, job.text, sent[0], delivered[0])
            else sms.sendMultipartTextMessage(job.phone, null, parts, sent, delivered)
        } catch (e: Exception) {
            pending.remove(job.id)
            onResult(job.id, "FAILED", e.message ?: e.javaClass.simpleName)
        }
    }

    private fun pi(action: String, id: String, part: Int, total: Int): PendingIntent {
        val i = Intent(action).setPackage(ctx.packageName).putExtra("id", id).putExtra("part", part).putExtra("total", total)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(ctx, (id + action + part).hashCode(), i, flags)
    }

    /** SIM-карта: слот из панели (0 — SIM 1, 1 — SIM 2) или SIM по умолчанию для SMS. */
    @SuppressLint("MissingPermission")
    private fun manager(slot: Int?): SmsManager {
        val subId = if (slot != null) {
            val sm = ctx.getSystemService(SubscriptionManager::class.java)
            sm?.getActiveSubscriptionInfoForSimSlotIndex(slot)?.subscriptionId
                ?: throw IllegalStateException("В слоте SIM ${slot + 1} нет активной SIM-карты")
        } else SubscriptionManager.getDefaultSmsSubscriptionId()
        return if (Build.VERSION.SDK_INT >= 31) {
            val base = ctx.getSystemService(SmsManager::class.java)
            if (subId != SubscriptionManager.INVALID_SUBSCRIPTION_ID) base.createForSubscriptionId(subId) else base
        } else {
            @Suppress("DEPRECATION")
            if (subId != SubscriptionManager.INVALID_SUBSCRIPTION_ID) SmsManager.getSmsManagerForSubscriptionId(subId) else SmsManager.getDefault()
        }
    }

    private fun errorName(code: Int) = when (code) {
        SmsManager.RESULT_ERROR_GENERIC_FAILURE -> "Ошибка отправки (GENERIC_FAILURE): нет баланса или оператор заблокировал"
        SmsManager.RESULT_ERROR_NO_SERVICE -> "Нет сети оператора (NO_SERVICE)"
        SmsManager.RESULT_ERROR_RADIO_OFF -> "Радиомодуль выключен — режим полёта? (RADIO_OFF)"
        SmsManager.RESULT_ERROR_NULL_PDU -> "Ошибка формирования SMS (NULL_PDU)"
        SmsManager.RESULT_ERROR_LIMIT_EXCEEDED -> "Превышен лимит отправки SMS Android (LIMIT_EXCEEDED)"
        else -> "Ошибка отправки, код $code"
    }

    companion object {
        const val ACTION_SENT = "uz.taxipark.smsgateway.SENT"
        const val ACTION_DELIVERED = "uz.taxipark.smsgateway.DELIVERED"
    }
}
