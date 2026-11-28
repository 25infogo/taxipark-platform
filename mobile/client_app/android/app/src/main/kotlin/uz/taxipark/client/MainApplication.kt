package uz.taxipark.client

import android.app.Application
import com.yandex.mapkit.MapKitFactory

class MainApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        MapKitFactory.setLocale("ru_RU")
        // Ключ из кабинета разработчика Яндекса (developer.tech.yandex.ru), продукт «MapKit — мобильный SDK».
        // Для такси требуется коммерческая лицензия MapKit.
        MapKitFactory.setApiKey("YOUR_YANDEX_MAPKIT_API_KEY")
    }
}
