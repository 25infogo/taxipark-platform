package uz.taxipark.smsgateway

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.button.MaterialButton
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Экран SuperTaxi SMS-шлюза: подключение по QR из панели, запуск/остановка, счётчики за сегодня,
 * состояние телефона и SIM, проверка настроек Android, журнал последних SMS и пробная отправка.
 */
class MainActivity : AppCompatActivity() {
    private lateinit var prefs: Prefs
    private lateinit var journal: Journal
    private lateinit var testSender: SmsSender
    private val ui = Handler(Looper.getMainLooper())
    private var pendingAfterPerms: (() -> Unit)? = null

    private val scan = registerForActivityResult(ScanContract()) { r ->
        val raw = r.contents ?: return@registerForActivityResult
        val err = prefs.applyQr(raw)
        if (err == null) requestPermissionsThen { startGateway() } else alert(err)
    }
    private val perms = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { res ->
        if (res[Manifest.permission.SEND_SMS] == true || granted(Manifest.permission.SEND_SMS)) pendingAfterPerms?.invoke()
        else alert("Без разрешения на отправку SMS шлюз работать не может. Разрешите его: Настройки → Приложения → SuperTaxi SMS-шлюз → Разрешения.")
        pendingAfterPerms = null
        refresh()
    }
    private val statusReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) { refresh() }
    }
    private val ticker = object : Runnable {
        override fun run() { refresh(); ui.postDelayed(this, 2_000) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        prefs = Prefs(this)
        journal = Journal(this)
        testSender = SmsSender(this) { id, status, err -> journal.result(id, status, err); ui.post { refresh(); if (status == "FAILED") alert("Пробная SMS не отправлена: $err") } }
        testSender.register()

        findViewById<TextView>(R.id.version).text = "v${BuildConfigVersion.name(this)}"
        findViewById<Button>(R.id.toggle).setOnClickListener {
            if (prefs.running) { prefs.running = false; GatewayService.stop(this) } else requestPermissionsThen { startGateway() }
            ui.postDelayed({ refresh() }, 300)
        }
        findViewById<Button>(R.id.scan).setOnClickListener {
            scan.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                .setPrompt("Наведите на QR-код в панели: «SMS-шлюз» → «Добавить телефон»").setBeepEnabled(false).setOrientationLocked(true))
        }
        findViewById<Button>(R.id.manual).setOnClickListener { manualDialog() }
        findViewById<Button>(R.id.test).setOnClickListener { requestPermissionsThen { testDialog() } }
        findViewById<Button>(R.id.forget).setOnClickListener {
            AlertDialog.Builder(this).setMessage("Отключить телефон от сервера? Для повторного подключения понадобится новый QR-код из панели.")
                .setPositiveButton("Отключить") { _, _ -> GatewayService.stop(this); prefs.clear(); refresh() }
                .setNegativeButton("Отмена", null).show()
        }
    }

    override fun onResume() {
        super.onResume()
        ContextCompat.registerReceiver(this, statusReceiver, IntentFilter(GatewayService.ACTION_STATUS), ContextCompat.RECEIVER_NOT_EXPORTED)
        ui.post(ticker)
    }

    override fun onPause() {
        ui.removeCallbacks(ticker)
        runCatching { unregisterReceiver(statusReceiver) }
        super.onPause()
    }

    override fun onDestroy() { testSender.unregister(); super.onDestroy() }

    // ------------------------------------------------------------------ запуск и разрешения

    private fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    private fun requestPermissionsThen(action: () -> Unit) {
        val need = mutableListOf(Manifest.permission.SEND_SMS, Manifest.permission.READ_PHONE_STATE)
        if (Build.VERSION.SDK_INT >= 33) need += Manifest.permission.POST_NOTIFICATIONS
        val missing = need.filterNot(::granted)
        if (missing.isEmpty()) action() else { pendingAfterPerms = action; perms.launch(missing.toTypedArray()) }
    }

    private fun startGateway() {
        if (!prefs.configured) { alert("Сначала подключите телефон: отсканируйте QR-код в панели «SMS-шлюз» → «Добавить телефон»."); return }
        GatewayService.start(this)
        refresh()
    }

    @SuppressLint("BatteryLife")
    private fun askIgnoreBattery() {
        runCatching { startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))) }
            .onFailure { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) }
    }

    private fun openAppSettings() = startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))

    // ------------------------------------------------------------------ экран

    private fun refresh() {
        val running = prefs.running
        val configured = prefs.configured
        val live = GatewayService.lastStatus
        val online = running && (live.startsWith("На связи"))
        val color = when {
            !configured -> R.color.muted
            !running -> R.color.danger
            online -> R.color.ok
            else -> R.color.warn
        }
        findViewById<View>(R.id.statusDot).backgroundTintList = ColorStateList.valueOf(getColor(color))
        findViewById<TextView>(R.id.status).text = when {
            !configured -> "Не подключён к серверу"
            !running -> "Шлюз остановлен"
            else -> live
        }
        findViewById<TextView>(R.id.statusSub).text = when {
            !configured -> "Панель SuperTaxi → «SMS-шлюз» → «Добавить телефон» → отсканируйте QR-код кнопкой ниже."
            else -> buildString {
                append("Сервер: ${prefs.url}")
                if (prefs.name.isNotBlank()) append("\nИмя в панели: ${prefs.name}")
            }
        }
        findViewById<TextView>(R.id.lastError).apply {
            val msg = when {
                configured && prefs.urlIsLocal -> Prefs.LOCAL_HINT + "\n\nИли нажмите «Подключить вручную» и измените только адрес."
                prefs.lastError.isNotBlank() -> "Последняя ошибка: ${prefs.lastError}" +
                    (if (NET_ERR.containsMatchIn(prefs.lastError))
                        "\nПроверьте: компьютер с сервером включён, телефон в той же сети, порт 3000 открыт в брандмауэре Windows." else "")
                else -> ""
            }
            text = msg
            visibility = if (msg.isNotBlank()) View.VISIBLE else View.GONE
        }
        findViewById<TextView>(R.id.statSent).text = journal.today("sent").toString()
        findViewById<TextView>(R.id.statDelivered).text = journal.today("delivered").toString()
        findViewById<TextView>(R.id.statFailed).apply {
            val n = journal.today("failed"); text = n.toString(); setTextColor(getColor(if (n > 0) R.color.danger else R.color.text))
        }
        findViewById<TextView>(R.id.statQueue).text = (if (running) GatewayService.queued else 0).toString()
        (findViewById<Button>(R.id.toggle) as MaterialButton).apply {
            text = if (running) "Остановить шлюз" else "Запустить шлюз"
            isEnabled = configured
            backgroundTintList = ColorStateList.valueOf(getColor(if (running) R.color.line else R.color.ok))
        }
        findViewById<View>(R.id.forget).visibility = if (configured) View.VISIBLE else View.GONE
        findViewById<TextView>(R.id.phone).text = phoneInfo()
        renderChecks()
        renderJournal()
    }

    @SuppressLint("MissingPermission")
    private fun phoneInfo(): String = buildString {
        val bm = getSystemService(BATTERY_SERVICE) as BatteryManager
        val bat = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val plugged = (bat?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
        val level = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        append("Батарея: ${if (level in 0..100) "$level%" else "—"}${if (plugged) " · заряжается" else " · не на зарядке"}")
        val tm = getSystemService(TELEPHONY_SERVICE) as TelephonyManager
        if (Build.VERSION.SDK_INT >= 28) runCatching { tm.signalStrength?.level }.getOrNull()?.let { lvl ->
            append("\nСигнал: ${"▮".repeat(lvl.coerceIn(0, 4))}${"▯".repeat(4 - lvl.coerceIn(0, 4))}")
        }
        if (granted(Manifest.permission.READ_PHONE_STATE)) {
            val subs = runCatching { getSystemService(SubscriptionManager::class.java)?.activeSubscriptionInfoList }.getOrNull().orEmpty()
            if (subs.isEmpty()) append("\nSIM-карта: не найдена")
            subs.sortedBy { it.simSlotIndex }.forEach { s ->
                append("\nSIM ${s.simSlotIndex + 1}: ${s.carrierName ?: s.displayName ?: "—"}")
            }
            val def = SubscriptionManager.getDefaultSmsSubscriptionId()
            subs.firstOrNull { it.subscriptionId == def }?.let { append("\nSMS по умолчанию: SIM ${it.simSlotIndex + 1} (другую можно выбрать в панели)") }
        } else append("\nSIM-карты: разрешите доступ к телефону, чтобы увидеть")
        append("\n${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE}")
    }

    /** Проверка настроек телефона: каждое правило — галочка или кнопка «Исправить». */
    private fun renderChecks() {
        val box = findViewById<LinearLayout>(R.id.checks)
        while (box.childCount > 1) box.removeViewAt(1)
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        fun row(ok: Boolean, title: String, hint: String?, fix: String? = null, onFix: (() -> Unit)? = null) {
            val r = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL; setPadding(0, dp(6), 0, dp(6)) }
            r.addView(TextView(this).apply {
                text = if (ok) "✓" else "!"; textSize = 15f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER
                setTextColor(getColor(if (ok) R.color.ok else R.color.warn))
                layoutParams = LinearLayout.LayoutParams(dp(24), LinearLayout.LayoutParams.WRAP_CONTENT)
            })
            r.addView(LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                addView(TextView(context).apply { text = title; textSize = 14f; setTextColor(getColor(R.color.text)) })
                if (hint != null) addView(TextView(context).apply { text = hint; textSize = 12f; setTextColor(getColor(R.color.muted)) })
            })
            if (!ok && fix != null && onFix != null) r.addView(MaterialButton(this).apply {
                text = fix; isAllCaps = false; letterSpacing = 0f; textSize = 13f; insetTop = 0; insetBottom = 0; cornerRadius = dp(12)
                backgroundTintList = ColorStateList.valueOf(getColor(R.color.line)); setTextColor(getColor(R.color.accent))
                setOnClickListener { onFix() }
            })
            box.addView(r)
        }
        row(granted(Manifest.permission.SEND_SMS), "Отправка SMS разрешена", null, "Разрешить") { requestPermissionsThen { refresh() } }
        if (Build.VERSION.SDK_INT >= 33) row(granted(Manifest.permission.POST_NOTIFICATIONS), "Уведомления разрешены",
            "без них Android может остановить шлюз", "Разрешить") { requestPermissionsThen { refresh() } }
        row(pm.isIgnoringBatteryOptimizations(packageName), "Экономия батареи отключена",
            "иначе Android усыпит шлюз ночью", "Отключить") { askIgnoreBattery() }
        val bat = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        row((bat?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0, "Телефон на зарядке", "шлюз работает круглосуточно")
        val brand = Build.MANUFACTURER.lowercase(Locale.ROOT)
        if (brand in listOf("xiaomi", "redmi", "poco", "huawei", "honor", "oppo", "vivo", "realme", "samsung", "tecno", "infinix"))
            row(false, "Автозапуск для ${Build.MANUFACTURER}", "Настройки → Приложения → SuperTaxi SMS-шлюз: «Автозапуск» вкл., «Без ограничений» для батареи",
                "Открыть") { openAppSettings() }
        row(true, "Лимит Android: 30 SMS за 30 минут",
            "при большем потоке Android спросит подтверждение. Снять лимит (компьютер, USB-отладка):\nadb shell settings put global sms_outgoing_check_max_count 10000")
    }

    private fun renderJournal() {
        val box = findViewById<LinearLayout>(R.id.journal)
        while (box.childCount > 1) box.removeViewAt(1)
        val items = journal.entries().take(15)
        if (items.isEmpty()) {
            box.addView(TextView(this).apply { text = "Пока пусто. Здесь будут коды входа и уведомления, которые отправил этот телефон."; textSize = 13f; setTextColor(getColor(R.color.muted)) })
            return
        }
        val fmt = SimpleDateFormat("HH:mm:ss", Locale.getDefault())
        items.forEach { e ->
            val r = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL; setPadding(0, dp(7), 0, dp(7)) }
            r.addView(LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                addView(TextView(context).apply { text = "${e.phone}  ·  ${kindName(e.kind)}"; textSize = 14f; setTextColor(getColor(R.color.text)) })
                addView(TextView(context).apply {
                    text = fmt.format(Date(e.at)) + (e.error?.let { " · $it" } ?: ""); textSize = 12f
                    setTextColor(getColor(if (e.error != null) R.color.danger else R.color.muted))
                })
            })
            val (label, c) = when (e.status) {
                "DELIVERED" -> "доставлено" to R.color.ok
                "SENT" -> "отправлено" to R.color.info
                "FAILED" -> "ошибка" to R.color.danger
                else -> "в очереди" to R.color.warn
            }
            r.addView(TextView(this).apply {
                text = label; textSize = 12f; typeface = Typeface.DEFAULT_BOLD; setTextColor(getColor(R.color.ink))
                setBackgroundResource(R.drawable.bg_chip); backgroundTintList = ColorStateList.valueOf(getColor(c))
                setPadding(dp(8), dp(3), dp(8), dp(3))
            })
            box.addView(r)
        }
    }

    private fun kindName(k: String) = when (k) {
        "OTP" -> "код входа"
        "TEST" -> "проверка из панели"
        "LOCAL" -> "пробная с телефона"
        else -> "уведомление"
    }

    // ------------------------------------------------------------------ диалоги

    /** Пробная SMS прямо с этого телефона — проверить SIM и баланс, не трогая сервер. */
    @SuppressLint("MissingPermission")
    private fun testDialog() {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(22), dp(8), dp(22), 0) }
        val phone = EditText(this).apply {
            hint = "+998 90 123 45 67"; inputType = InputType.TYPE_CLASS_PHONE
            setText(getSharedPreferences("gateway", MODE_PRIVATE).getString("testPhone", "+998"))
        }
        box.addView(phone)
        val subs = if (granted(Manifest.permission.READ_PHONE_STATE))
            runCatching { getSystemService(SubscriptionManager::class.java)?.activeSubscriptionInfoList }.getOrNull().orEmpty().sortedBy { it.simSlotIndex }
        else emptyList()
        val group = RadioGroup(this)
        if (subs.size > 1) {
            subs.forEach { s ->
                group.addView(RadioButton(this).apply { id = View.generateViewId(); tag = s.simSlotIndex; text = "SIM ${s.simSlotIndex + 1}: ${s.carrierName ?: ""}" })
            }
            (group.getChildAt(0) as RadioButton).isChecked = true
            box.addView(group)
        }
        AlertDialog.Builder(this).setTitle("Проверить отправку SMS").setMessage("На этот номер уйдёт короткое пробное сообщение с SIM-карты телефона.")
            .setView(box)
            .setPositiveButton("Отправить") { _, _ ->
                val num = phone.text.toString().filter { it.isDigit() || it == '+' }
                if (num.count { it.isDigit() } < 9) { alert("Введите номер полностью, например +998901234567"); return@setPositiveButton }
                getSharedPreferences("gateway", MODE_PRIVATE).edit().putString("testPhone", num).apply()
                val slot = group.findViewById<RadioButton>(group.checkedRadioButtonId)?.tag as? Int
                val job = SmsJob("${SmsJob.LOCAL_PREFIX}${System.currentTimeMillis()}", num,
                    "SuperTaxi: проверка SMS-шлюза ${SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date())}", slot, "LOCAL")
                journal.queued(job)
                testSender.send(job)
                refresh()
            }.setNegativeButton("Отмена", null).show()
    }

    private fun manualDialog() {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(22), dp(8), dp(22), 0) }
        val url = EditText(this).apply {
            hint = "http://192.168.1.5:3000"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(if (prefs.urlIsLocal || prefs.url.isBlank()) "http://" else prefs.url)
        }
        val hasToken = prefs.token.startsWith("gw_")
        val token = EditText(this).apply { hint = if (hasToken) "gw_… (пусто — оставить текущий)" else "gw_…" }
        box.addView(url); box.addView(token)
        AlertDialog.Builder(this).setTitle("Подключение вручную")
            .setMessage("Адрес компьютера с сервером в вашей Wi-Fi сети (например http://192.168.1.5:3000) или https://ваш-домен. Токен — в панели, окно QR-кода.")
            .setView(box)
            .setPositiveButton("Подключить") { _, _ ->
                val u = url.text.toString().trim().trimEnd('/')
                if (!URL_OK.containsMatchIn(u)) { alert("Адрес должен начинаться с http:// или https://"); return@setPositiveButton }
                if (Prefs.isLocal(u)) { alert(Prefs.LOCAL_HINT); return@setPositiveButton }
                val t = token.text.toString().trim()
                if (prefs.running) GatewayService.stop(this)
                prefs.url = u
                if (t.isNotEmpty()) prefs.token = t
                prefs.lastError = ""
                if (prefs.configured) requestPermissionsThen { startGateway() }
                else alert("Нужен токен подключения (начинается с gw_) — в панели, раздел «SMS-шлюз», окно QR-кода.")
            }.setNegativeButton("Отмена", null).show()
    }

    private companion object {
        val NET_ERR = Regex("Failed to connect|timeout|Unable to resolve|ECONNREFUSED", RegexOption.IGNORE_CASE)
        val URL_OK = Regex("^https?://[^\\s/]+")
    }

    private fun alert(msg: String) { AlertDialog.Builder(this).setMessage(msg).setPositiveButton("OK", null).show() }
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
}
