import UIKit
import Flutter
import YandexMapsMobile
import GoogleMaps

@main
@objc class AppDelegate: FlutterAppDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    YMKMapKit.setLocale("ru_RU")
    YMKMapKit.setApiKey("YOUR_YANDEX_MAPKIT_API_KEY")
    // Google Maps SDK (нужен только при картах Google и сборке с --dart-define=GOOGLE_MAPS=1)
    let googleKey = "YOUR_GOOGLE_MAPS_IOS_KEY"
    if !googleKey.hasPrefix("YOUR_") { GMSServices.provideAPIKey(googleKey) }
    GeneratedPluginRegistrant.register(with: self)
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
