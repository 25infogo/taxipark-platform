plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "uz.taxipark.smsgateway"
    compileSdk = 34
    defaultConfig {
        applicationId = "uz.taxipark.smsgateway"
        minSdk = 26           // Android 8.0+
        targetSdk = 34
        versionCode = 3
        versionName = "2.0.1"
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            // подпись: android/key.properties как у приложений водителя/клиента, либо debug-подпись для внутренней раздачи
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    // скриншот экрана в тесте Robolectric (графика Android на JVM, без эмулятора)
    testOptions { unitTests.isIncludeAndroidResources = true }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.socket:socket.io-client:2.1.1") { exclude(group = "org.json", module = "json") }
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("androidx.test:core:1.6.1")
}
