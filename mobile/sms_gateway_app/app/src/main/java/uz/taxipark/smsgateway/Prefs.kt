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

    /** localhost / 127.0.0.1 — для телефона это он сам, а не компьютер с сервером. */
    val urlIsLocal get() = isLocal(url)

    /** Отправлено сегодня (сбрасывается в полночь). */
    fun sentToday(): Int = if (p.getString("day", "") == today()) p.getInt("sent", 0) else 0
    fun incSent() { p.edit().putString("day", today()).putInt("sent", sentToday() + 1).apply() }
    private fun today() = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date())

    /** QR из панели: {"taxipark_sms_gateway":1,"url":"https://…","token":"gw_…"}. Ответ: null — принят, иначе причина отказа. */
    fun applyQr(raw: String): String? = try {
        val j = JSONObject(raw)
        when {
            j.optInt("taxipark_sms_gateway") != 1 -> "Это не QR-код SMS-шлюза. Откройте в панели «SMS-шлюз» → «Добавить телефон» и отсканируйте код оттуда."
            isLocal(j.getString("url")) -> LOCAL_HINT
            else -> { url = j.getString("url"); token = j.getString("token"); lastError = ""; null }
        }
    } catch (e: Exception) { "Не удалось прочитать QR-код. Попробуйте ещё раз." }

    companion object {
        private val LOCAL = Regex("//(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0)(:|/|$)", RegexOption.IGNORE_CASE)
        fun isLocal(u: String) = LOCAL.containsMatchIn(u)
        const val LOCAL_HINT = "В QR-коде адрес сервера localhost — телефон по нему не подключится: для телефона localhost — это он сам.\n\n" +
            "В панели в окне QR-кода впишите адрес компьютера с сервером, например http://192.168.1.5:3000 (IP — команда ipconfig на компьютере), " +
            "и отсканируйте новый код. Телефон должен быть в той же Wi-Fi сети."
    }

    fun clear() = p.edit().remove("url").remove("token").remove("name").putBoolean("running", false).apply()
}
