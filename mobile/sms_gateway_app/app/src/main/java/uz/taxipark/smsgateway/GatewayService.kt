package uz.taxipark.smsgateway

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.telephony.TelephonyManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import io.socket.client.IO
import io.socket.client.Socket
import org.json.JSONObject
import java.util.concurrent.LinkedBlockingQueue

/**
 * Круглосуточная служба шлюза.
 *  — Socket.IO (auth.gatewayToken): задания приходят мгновенно событием sms:send;
 *  — каждые 30 с состояние (батарея, сигнал, оператор) — по нему панель видит, что телефон на связи;
 *  — если сокет отключён, каждые 15 с задания забираются HTTP-опросом;
 *  — SMS отправляются по одной с паузой 1,5 с, чтобы оператор не принял поток за спам.
 */
class GatewayService : Service() {
    private lateinit var prefs: Prefs
    private lateinit var api: Api
    private lateinit var sender: SmsSender
    private lateinit var journal: Journal
    private var socket: Socket? = null
    private val worker = HandlerThread("gateway").apply { start() }
    private val h = Handler(worker.looper)
    private val queue = LinkedBlockingQueue<SmsJob>()
    private val seen = object : LinkedHashMap<String, Boolean>(512, 0.75f, true) {
        override fun removeEldestEntry(e: MutableMap.MutableEntry<String, Boolean>) = size > 1000
    }
    private var sendThread: Thread? = null
    private var wake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        api = Api(prefs)
        journal = Journal(this)
        sender = SmsSender(this) { id, status, err -> h.post { report(id, status, err) } }
        sender.register()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP || !prefs.configured) { stopAll(); return START_NOT_STICKY }
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        ServiceCompat.startForeground(this, NOTIF_ID, notification("Подключение…"), type)
        prefs.running = true
        if (wake == null) wake = (getSystemService(POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "taxipark:gateway").apply { acquire() }
        connect()
        h.removeCallbacksAndMessages(null)
        h.post(heartbeat)
        h.postDelayed(poll, 5_000)
        if (sendThread == null) sendThread = Thread(::sendLoop, "sms-send").apply { start() }
        watchNetwork()
        return START_STICKY
    }

    private fun connect() {
        socket?.disconnect()
        val opts = IO.Options().apply {
            transports = arrayOf("websocket")
            auth = mapOf("gatewayToken" to prefs.token)
            reconnection = true
            reconnectionDelay = 2_000L
            reconnectionDelayMax = 30_000L
        }
        socket = IO.socket(prefs.url, opts).apply {
            on(Socket.EVENT_CONNECT) { update("На связи · мгновенная доставка"); h.post(heartbeat) }
            on(Socket.EVENT_DISCONNECT) { update("Нет соединения — переподключение…") }
            on("sms:send") { args -> (args.firstOrNull() as? JSONObject)?.let { enqueue(SmsJob.from(it)) } }
            on("gateway:config") { args -> (args.firstOrNull() as? JSONObject)?.let { prefs.name = it.optString("name", prefs.name) } }
            on("error") { args -> if ((args.firstOrNull() as? JSONObject)?.optString("message") == "unauthorized") unauthorized() }
            connect()
        }
    }

    private fun enqueue(job: SmsJob) {
        val duplicate = synchronized(seen) { seen.put(job.id, true) != null } // одно сообщение — одна отправка
        if (duplicate) return
        journal.queued(job)
        queue.offer(job)
        queued = queue.size
        update(null)
    }

    // сеть вернулась (Wi-Fi ↔ мобильный интернет) — переподключаемся сразу, не дожидаясь таймера
    private var netCallback: ConnectivityManager.NetworkCallback? = null
    private fun watchNetwork() {
        if (netCallback != null) return
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        netCallback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                h.post { if (socket?.connected() != true) socket?.connect(); heartbeat.run() }
            }
        }.also { runCatching { cm.registerDefaultNetworkCallback(it) } }
    }

    private fun sendLoop() {
        while (!Thread.currentThread().isInterrupted) {
            try {
                val job = queue.take()
                queued = queue.size
                sender.send(job)
                Thread.sleep(1_500)
            } catch (e: InterruptedException) { return }
        }
    }

    private fun report(id: String, status: String, err: String?) {
        journal.result(id, status, err)
        if (status == "SENT") prefs.incSent()
        update(null)
        if (status == "FAILED") synchronized(seen) { seen.remove(id) } // сервер может прислать повтор — разрешаем
        if (err != null) prefs.lastError = err
        // до 3 попыток: при плохой сети отчёт не должен потеряться, иначе сервер повторит отправку
        for (attempt in 1..3) {
            try { api.report(id, status, err); return }
            catch (e: UnauthorizedException) { unauthorized(); return }
            catch (e: Exception) { Thread.sleep(2_000L * attempt) }
        }
    }

    private val heartbeat: Runnable = object : Runnable {
        override fun run() {
            h.removeCallbacks(this)
            try {
                val cfg = api.heartbeat(state())
                prefs.name = cfg.optString("name", prefs.name)
                if (socket?.connected() != true) update("На связи · опрос каждые 15 с")
            } catch (e: UnauthorizedException) { unauthorized(); return }
            catch (e: Exception) { prefs.lastError = e.message ?: "Нет связи с сервером"; update("Нет связи с сервером") }
            h.postDelayed(this, 30_000)
        }
    }

    private val poll = object : Runnable {
        override fun run() {
            if (socket?.connected() != true) {
                try { api.pull().forEach(::enqueue) }
                catch (e: UnauthorizedException) { unauthorized(); return }
                catch (e: Exception) { /* нет связи — повторим через 15 с */ }
            }
            h.postDelayed(this, 15_000)
        }
    }

    private fun state(): JSONObject {
        val bm = getSystemService(BATTERY_SERVICE) as BatteryManager
        val bat = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val plugged = (bat?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0
        val tm = getSystemService(TELEPHONY_SERVICE) as TelephonyManager
        val signal = if (Build.VERSION.SDK_INT >= 28) runCatching { tm.signalStrength?.level }.getOrNull() else null
        return JSONObject()
            .put("battery", bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY))
            .put("charging", plugged)
            .apply { if (signal != null) put("signal", signal.coerceIn(0, 4)) }
            .put("simOperator", tm.networkOperatorName.ifBlank { tm.simOperatorName }.take(60))
            .put("phoneModel", "${Build.MANUFACTURER} ${Build.MODEL}".take(80))
            .put("appVersion", BuildConfigVersion.name(this))
            .apply { if (prefs.lastError.isNotBlank()) put("lastError", prefs.lastError.take(290)) }
    }

    private fun unauthorized() {
        prefs.lastError = UnauthorizedException().message!!
        prefs.running = false
        stopAll()
    }

    private fun stopAll() {
        h.removeCallbacksAndMessages(null)
        netCallback?.let { cb -> runCatching { getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(cb) } }
        netCallback = null
        queued = 0
        socket?.disconnect(); socket = null
        sendThread?.interrupt(); sendThread = null
        wake?.let { if (it.isHeld) it.release() }; wake = null
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() { sender.unregister(); worker.quitSafely(); super.onDestroy() }

    // ---- уведомление (обязательно для фоновой службы)
    private fun createChannel() {
        val ch = NotificationChannel(CHANNEL, "SMS-шлюз", NotificationManager.IMPORTANCE_LOW)
        getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
    }

    private fun update(status: String?) {
        if (status != null) lastStatus = status
        getSystemService(NotificationManager::class.java).notify(NOTIF_ID, notification(lastStatus))
        sendBroadcast(Intent(ACTION_STATUS).setPackage(packageName).putExtra("status", lastStatus))
    }

    private fun notification(status: String): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notify)
            .setColor(0xFF22C55E.toInt())
            .setContentTitle("SuperTaxi SMS-шлюз${if (prefs.name.isNotBlank()) " · ${prefs.name}" else ""}")
            .setContentText("$status · отправлено сегодня ${journal.today("sent")}${if (queued > 0) " · в очереди $queued" else ""}")
            .setOngoing(true).setContentIntent(open).build()
    }

    companion object {
        const val CHANNEL = "gateway"
        const val NOTIF_ID = 1
        const val ACTION_STOP = "uz.taxipark.smsgateway.STOP"
        const val ACTION_STATUS = "uz.taxipark.smsgateway.STATUS"

        /** Для экрана приложения: последнее состояние службы и размер очереди. */
        @Volatile var lastStatus = "Подключение…"
        @Volatile var queued = 0

        fun start(ctx: Context) = androidx.core.content.ContextCompat.startForegroundService(ctx, Intent(ctx, GatewayService::class.java))
        fun stop(ctx: Context) = ctx.startService(Intent(ctx, GatewayService::class.java).setAction(ACTION_STOP))
    }
}

object BuildConfigVersion {
    fun name(ctx: Context): String = runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull() ?: "?"
}
