package uz.taxipark.smsgateway

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class UnauthorizedException : Exception("Токен шлюза недействителен — отсканируйте новый QR-код в панели")

/** HTTP-часть протокола шлюза: состояние, забор заданий, отчёты. Заголовок X-Gateway-Token. */
class Api(private val prefs: Prefs) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()
    private val json = "application/json; charset=utf-8".toMediaType()

    private fun req(path: String) = Request.Builder().url("${prefs.url}/api$path").header("X-Gateway-Token", prefs.token)

    private fun exec(r: Request): JSONObject {
        val (code, body) = http.newCall(r).execute().use { res -> res.code to res.body?.string().orEmpty() }
        if (code == 401) throw UnauthorizedException()
        if (code !in 200..299) throw Exception("Сервер ответил $code: ${body.take(200)}")
        return if (body.isBlank()) JSONObject() else JSONObject(body)
    }

    fun heartbeat(state: JSONObject): JSONObject = exec(req("/sms-gateway/heartbeat").post(state.toString().toRequestBody(json)).build())

    fun pull(): List<SmsJob> {
        val arr = exec(req("/sms-gateway/pull").get().build()).optJSONArray("messages") ?: return emptyList()
        return (0 until arr.length()).map { SmsJob.from(arr.getJSONObject(it)) }
    }

    fun report(id: String, status: String, error: String? = null) {
        val b = JSONObject().put("id", id).put("status", status)
        if (error != null) b.put("error", error.take(290))
        exec(req("/sms-gateway/report").post(b.toString().toRequestBody(json)).build())
    }
}

/** Задание на отправку. kind: OTP — код входа, NOTICE — уведомление, TEST — проверка из панели (сервер 2026-12+). */
data class SmsJob(val id: String, val phone: String, val text: String, val simSlot: Int?, val kind: String = "NOTICE") {
    /** Отправка с этого телефона кнопкой «Проверить SMS» — без отчёта серверу. */
    val local get() = id.startsWith(LOCAL_PREFIX)

    companion object {
        const val LOCAL_PREFIX = "local-"
        fun from(j: JSONObject) = SmsJob(
            j.getString("id"), j.getString("phone"), j.getString("text"),
            if (j.isNull("simSlot") || !j.has("simSlot")) null else j.getInt("simSlot"),
            j.optString("kind", "NOTICE").ifBlank { "NOTICE" },
        )
    }
}
