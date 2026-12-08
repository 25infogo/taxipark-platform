package uz.taxipark.smsgateway

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Журнал последних 50 SMS на этом телефоне и счётчики за сегодня.
 * Текст сообщений не хранится (в них коды входа), номер — частично скрыт: +998 90 *** 45 67.
 */
class Journal(ctx: Context) {
    private val p = ctx.getSharedPreferences("journal", Context.MODE_PRIVATE)

    data class Entry(val id: String, val phone: String, val kind: String, val status: String, val error: String?, val at: Long)

    @Synchronized
    fun entries(): List<Entry> {
        val arr = runCatching { JSONArray(p.getString("items", "[]")) }.getOrElse { JSONArray() }
        return (0 until arr.length()).map { arr.getJSONObject(it) }.map {
            Entry(it.getString("id"), it.getString("phone"), it.optString("kind", "NOTICE"), it.getString("status"),
                it.optString("error").ifBlank { null }, it.getLong("at"))
        }
    }

    @Synchronized
    private fun save(list: List<Entry>) {
        val arr = JSONArray()
        list.take(MAX).forEach { e ->
            arr.put(JSONObject().put("id", e.id).put("phone", e.phone).put("kind", e.kind).put("status", e.status)
                .put("error", e.error ?: "").put("at", e.at))
        }
        p.edit().putString("items", arr.toString()).apply()
    }

    /** Новое задание принято в очередь. */
    @Synchronized
    fun queued(job: SmsJob) {
        val list = entries().filterNot { it.id == job.id }
        save(listOf(Entry(job.id, mask(job.phone), if (job.local) "LOCAL" else job.kind, "QUEUED", null, System.currentTimeMillis())) + list)
    }

    /** Результат отправки: SENT, DELIVERED или FAILED (более ранний статус не перетирает поздний). */
    @Synchronized
    fun result(id: String, status: String, error: String?) {
        val list = entries().map { if (it.id == id && rank(status) >= rank(it.status)) it.copy(status = status, error = error, at = System.currentTimeMillis()) else it }
        save(list)
        when (status) {
            "SENT" -> inc("sent")
            "DELIVERED" -> inc("delivered")
            "FAILED" -> inc("failed")
        }
    }

    fun today(key: String): Int = if (p.getString("day", "") == day()) p.getInt(key, 0) else 0

    @Synchronized
    private fun inc(key: String) {
        val e = p.edit()
        if (p.getString("day", "") != day()) e.putString("day", day()).putInt("sent", 0).putInt("delivered", 0).putInt("failed", 0)
        e.putInt(key, today(key) + 1).apply()
    }

    private fun rank(s: String) = when (s) { "QUEUED" -> 0; "SENT" -> 1; "FAILED" -> 1; "DELIVERED" -> 2; else -> 0 }
    private fun day() = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date())

    companion object {
        const val MAX = 50

        /** +998901234567 → +998 90 *** 45 67 */
        fun mask(phone: String): String {
            val d = phone.filter { it.isDigit() }
            if (d.length < 7) return "***"
            return if (d.startsWith("998") && d.length == 12) "+998 ${d.substring(3, 5)} *** ${d.substring(8, 10)} ${d.substring(10)}"
            else "+${d.take(d.length - 4).dropLast(3)}*** ${d.takeLast(4)}"
        }
    }
}
