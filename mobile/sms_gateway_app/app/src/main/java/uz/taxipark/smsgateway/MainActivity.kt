package uz.taxipark.smsgateway

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions

/** Экран шлюза: подключение по QR из панели, запуск/остановка, состояние и подсказки по настройке телефона. */
class MainActivity : AppCompatActivity() {
    private lateinit var prefs: Prefs
    private lateinit var status: TextView
    private lateinit var details: TextView
    private lateinit var toggle: Button
    private lateinit var battery: Button

    private val scan = registerForActivityResult(ScanContract()) { r ->
        val raw = r.contents ?: return@registerForActivityResult
        if (prefs.applyQr(raw)) { requestPermissionsThenStart() } else alert("Это не QR-код SMS-шлюза TaxiPark. Откройте в панели «SMS-шлюз» → «Добавить телефон».")
    }
    private val perms = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { res ->
        if (res[Manifest.permission.SEND_SMS] == true) { GatewayService.start(this); refresh() }
        else alert("Без разрешения на отправку SMS шлюз работать не может. Разрешите его в настройках приложения.")
    }
    private val statusReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) { refresh(i.getStringExtra("status")) }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        prefs = Prefs(this)
        status = findViewById(R.id.status)
        details = findViewById(R.id.details)
        toggle = findViewById(R.id.toggle)
        battery = findViewById(R.id.battery)
        findViewById<Button>(R.id.scan).setOnClickListener {
            scan.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("Наведите на QR-код в панели: «SMS-шлюз» → «Добавить телефон»")
                .setBeepEnabled(false).setOrientationLocked(true))
        }
        findViewById<Button>(R.id.manual).setOnClickListener { manualDialog() }
        toggle.setOnClickListener {
            if (prefs.running) { prefs.running = false; GatewayService.stop(this) } else requestPermissionsThenStart()
            toggle.postDelayed({ refresh() }, 300)
        }
        battery.setOnClickListener { askIgnoreBattery() }
        findViewById<Button>(R.id.forget).setOnClickListener {
            AlertDialog.Builder(this).setMessage("Отключить телефон от сервера? Для повторного подключения понадобится новый QR-код.")
                .setPositiveButton("Отключить") { _, _ -> GatewayService.stop(this); prefs.clear(); refresh() }
                .setNegativeButton("Отмена", null).show()
        }
    }

    override fun onResume() {
        super.onResume()
        ContextCompat.registerReceiver(this, statusReceiver, IntentFilter(GatewayService.ACTION_STATUS), ContextCompat.RECEIVER_NOT_EXPORTED)
        refresh()
    }

    override fun onPause() { unregisterReceiver(statusReceiver); super.onPause() }

    private fun requestPermissionsThenStart() {
        if (!prefs.configured) { alert("Сначала отсканируйте QR-код подключения."); return }
        val need = mutableListOf(Manifest.permission.SEND_SMS, Manifest.permission.READ_PHONE_STATE)
        if (Build.VERSION.SDK_INT >= 33) need += Manifest.permission.POST_NOTIFICATIONS
        val missing = need.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isEmpty()) { GatewayService.start(this); refresh() } else perms.launch(missing.toTypedArray())
    }

    @SuppressLint("BatteryLife")
    private fun askIgnoreBattery() {
        startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
    }

    private fun refresh(live: String? = null) {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        val batteryOk = pm.isIgnoringBatteryOptimizations(packageName)
        battery.visibility = if (batteryOk) android.view.View.GONE else android.view.View.VISIBLE
        status.text = when {
            !prefs.configured -> "Не подключён"
            prefs.running -> live ?: "Работает"
            else -> "Остановлен"
        }
        status.setTextColor(getColor(if (prefs.running) R.color.ok else R.color.danger))
        toggle.text = if (prefs.running) "Остановить шлюз" else "Запустить шлюз"
        toggle.isEnabled = prefs.configured
        details.text = buildString {
            if (prefs.configured) {
                appendLine("Сервер: ${prefs.url}")
                if (prefs.name.isNotBlank()) appendLine("Имя в панели: ${prefs.name}")
                appendLine("Отправлено сегодня: ${prefs.sentToday()}")
            }
            if (prefs.lastError.isNotBlank()) appendLine("Последняя ошибка: ${prefs.lastError}")
            if (!batteryOk) appendLine("\n⚠ Включена экономия батареи — Android может остановить шлюз. Нажмите «Отключить экономию батареи».")
            appendLine("\nСоветы: держите телефон на зарядке и в зоне хорошей сети, используйте SIM с безлимитным пакетом SMS.")
        }
    }

    private fun manualDialog() {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(48, 16, 48, 0) }
        val url = EditText(this).apply { hint = "https://api.ваш-домен.uz"; setText(prefs.url) }
        val token = EditText(this).apply { hint = "gw_…" }
        box.addView(url); box.addView(token)
        AlertDialog.Builder(this).setTitle("Подключение вручную").setView(box)
            .setPositiveButton("Подключить") { _, _ ->
                prefs.url = url.text.toString().trim(); prefs.token = token.text.toString().trim(); prefs.lastError = ""
                if (prefs.configured) requestPermissionsThenStart() else alert("Адрес и токен (начинается с gw_) — из панели, раздел «SMS-шлюз».")
            }.setNegativeButton("Отмена", null).show()
    }

    private fun alert(msg: String) { AlertDialog.Builder(this).setMessage(msg).setPositiveButton("OK", null).show() }
}
