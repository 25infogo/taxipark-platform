package uz.taxipark.smsgateway

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.widget.ScrollView
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.io.FileOutputStream

/**
 * Скриншот главного экрана шлюза с тестовыми данными (для проверки дизайна в CI).
 * Файл: app/build/screens/gateway_main.png. Ничего не отправляет и к серверу не подключается.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w390dp-h844dp-xxhdpi")
class ScreenshotTest {
    @Test
    fun mainScreen() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        ctx.getSharedPreferences("gateway", Context.MODE_PRIVATE).edit()
            .putString("url", "https://taxi.green-it-service.uz").putString("token", "gw_demo").putString("name", "Beeline · касса")
            .putBoolean("running", true).apply()
        GatewayService.lastStatus = "На связи · мгновенная доставка"
        GatewayService.queued = 1
        val j = Journal(ctx)
        listOf(
            Triple("a1", "OTP", "DELIVERED"), Triple("a2", "NOTICE", "DELIVERED"), Triple("a3", "OTP", "SENT"),
            Triple("a4", "NOTICE", "FAILED"), Triple("a5", "OTP", "QUEUED"),
        ).forEachIndexed { i, (id, kind, st) ->
            j.queued(SmsJob(id, "+99890${1234560 + i * 1111}", "x", null, kind))
            if (st != "QUEUED") j.result(id, if (st == "DELIVERED") "SENT" else st, if (st == "FAILED") "Нет сети оператора (NO_SERVICE)" else null)
            if (st == "DELIVERED") j.result(id, "DELIVERED", null)
        }

        ActivityScenario.launch(MainActivity::class.java).use { sc ->
            sc.onActivity { a ->
                val content = a.findViewById<ScrollView>(R.id.scroll).getChildAt(0)
                val w = a.window.decorView.width.takeIf { it > 0 } ?: (390 * a.resources.displayMetrics.density).toInt()
                content.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
                content.layout(0, 0, content.measuredWidth, content.measuredHeight)
                val bmp = Bitmap.createBitmap(content.measuredWidth, content.measuredHeight, Bitmap.Config.ARGB_8888)
                Canvas(bmp).apply { drawColor(a.getColor(R.color.bg)); content.draw(this) }
                val out = File("build/screens").apply { mkdirs() }
                FileOutputStream(File(out, "gateway_main.png")).use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
            }
        }
    }
}
