# MapKit вызывается через рефлексию (MainApplication.kt) — R8 не должен удалять или переименовывать его классы
-keep class com.yandex.mapkit.** { *; }
-keep class com.yandex.runtime.** { *; }
-dontwarn com.yandex.**
