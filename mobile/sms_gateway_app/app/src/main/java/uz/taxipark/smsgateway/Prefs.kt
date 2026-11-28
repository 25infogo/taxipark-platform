package uz.taxipark.smsgateway

import android.content.Context
import org.json.JSONObject

/** Настройки подключения и счётчики. Токен хранится только на этом телефоне. */
class Prefs(ctx: Context) {
    private val p = ctx.getSharedPreferences("gateway", Context.MODE_PRIVATE)

    var url: String
        get() = p.getString("url", "") ?: ""
        set(v) = p.edit().putString("url", v.trimEnd('/')).apply()
    var token: String
        get() = p.getString("token", "") ?: ""
        set(v) = p.edit().putString("token", v.trim()).apply()
    var name: String
        get() = p.getString("name", "") ?: ""
        set(v) = p.edit().putString("name", v).apply()
    var running: Boolean
        get() = p.getBoolean("running", false)
        set(v) = p.edit().putBoolean("running", v).apply()
    var lastError: String
        get() = p.getString("lastError", "") ?: ""
        set(v) = p.edit().putString("lastError", v).apply()

    val configured get() = url.isNotBlank() && token.startsWith("gw_")

    /** Отправлено сегодня (сбрасывается в полночь). */
    fun sentToday(): Int = if (p.getString("day", "") == today()) p.getInt("sent", 0) else 0
    fun incSent() { p.edit().putString("day", today()).putInt("sent", sentToday() + 1).apply() }
    private fun today() = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date())

    /** QR из панели: {"taxipark_sms_gateway":1,"url":"https://…","token":"gw_…"} */
    fun applyQr(raw: String): Boolean = try {
        val j = JSONObject(raw)
        if (j.optInt("taxipark_sms_gateway") != 1) false
        else { url = j.getString("url"); token = j.getString("token"); lastError = ""; true }
    } catch (e: Exception) { false }

    fun clear() = p.edit().remove("url").remove("token").remove("name").putBoolean("running", false).apply()
}
