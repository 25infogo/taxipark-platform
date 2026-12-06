/// Конфигурация окружения. Значения передаются при сборке:
///   flutter run --dart-define=API_URL=https://api.example.uz --dart-define=APP_ROLE=CLIENT
class AppConfig {
  /// Адрес сервера. Задаётся при сборке; приложение оператора может заменить его на адрес,
  /// введённый при входе (сервер в офисе), — до создания Api и Realtime.
  static String apiUrl = const String.fromEnvironment('API_URL', defaultValue: 'http://10.0.2.2:3000');

  /// Город по умолчанию — центр карты до получения геопозиции (Бухара).
  static const defaultLat = 39.7747;
  static const defaultLng = 64.4286;

  /// Ограничение поиска адресов прямоугольником области (юго-запад / северо-восток).
  static const searchBoxSw = [39.40, 63.80];
  static const searchBoxNe = [40.20, 65.20];

  static const supportPhone = '+998900000000';
}
