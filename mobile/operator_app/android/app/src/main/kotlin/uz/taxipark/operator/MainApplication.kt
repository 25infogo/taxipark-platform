package uz.taxipark.operator

import android.app.Application
import android.util.Log

class MainApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        // MapKit подключён внутри плагина yandex_mapkit и не виден коду приложения при компиляции,
        // поэтому вызываем его через рефлексию: версия SDK не зашивается в сборку приложения.
        // Ключ — из кабинета developer.tech.yandex.ru, продукт «MapKit — мобильный SDK»
        // (в CI подставляется из секрета YANDEX_MAPKIT_KEY). Для такси требуется коммерческая лицензия MapKit.
        val key = "YOUR_YANDEX_MAPKIT_API_KEY"
        try {
            val factory = Class.forName("com.yandex.mapkit.MapKitFactory")
            factory.getMethod("setLocale", String::class.java).invoke(null, "ru_RU")
            factory.getMethod("setApiKey", String::class.java).invoke(null, key)
        } catch (e: Exception) {
            Log.w("SuperTaxi", "MapKit не инициализирован: ${e.message}")
        }
    }
}
