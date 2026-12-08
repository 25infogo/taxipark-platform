import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

import 'config.dart';
import 'i18n.dart';

/// Ошибка API с понятным пользователю текстом из ответа сервера.
class ApiException implements Exception {
  final int? status;
  final String message;
  /// Тело ответа сервера с ошибкой — например, code и action у отказа в выходе на линию.
  final Map<String, dynamic>? data;
  ApiException(this.status, this.message, [this.data]);
  @override
  String toString() => message;
}

/// Сессия: хранение токенов в защищённом хранилище (Keychain / EncryptedSharedPreferences).
class Session extends ChangeNotifier {
  final String appRole; // CLIENT или DRIVER
  final _storage = const FlutterSecureStorage();
  String? accessToken;
  String? refreshToken;
  bool ready = false;

  Session(this.appRole);

  bool get isLoggedIn => accessToken != null;

  Future<void> load() async {
    accessToken = await _storage.read(key: '${appRole}_access');
    refreshToken = await _storage.read(key: '${appRole}_refresh');
    ready = true;
    notifyListeners();
  }

  Future<void> save(String access, String refresh) async {
    accessToken = access;
    refreshToken = refresh;
    await _storage.write(key: '${appRole}_access', value: access);
    await _storage.write(key: '${appRole}_refresh', value: refresh);
    notifyListeners();
  }

  Future<void> logout() async {
    accessToken = null;
    refreshToken = null;
    await _storage.delete(key: '${appRole}_access');
    await _storage.delete(key: '${appRole}_refresh');
    notifyListeners();
  }
}

/// Заголовки X-App-Version / X-App-Build / X-App-Platform (заполняются UpdateService при старте).
final Map<String, String> appHeaders = {};

/// HTTP-клиент с автоматическим обновлением access-токена.
class Api {
  final Session session;
  late final Dio dio;
  Future<bool>? _refreshing;

  Api(this.session) {
    dio = Dio(BaseOptions(
      baseUrl: '${AppConfig.apiUrl}/api',
      connectTimeout: const Duration(seconds: 10),
      receiveTimeout: const Duration(seconds: 20),
      contentType: 'application/json',
    ));
    dio.interceptors.add(QueuedInterceptorsWrapper(
      onRequest: (o, h) {
        final t = session.accessToken;
        if (t != null) o.headers['Authorization'] = 'Bearer $t';
        // версия приложения — сервер видит, кто не обновился, и может потребовать обновление
        o.headers.addAll(appHeaders);
        o.headers['Accept-Language'] = Lang.code;
        h.next(o);
      },
      onError: (e, h) async {
        final isAuthCall = e.requestOptions.path.startsWith('/auth/');
        if (e.response?.statusCode == 401 && !isAuthCall && session.refreshToken != null) {
          if (await _refresh()) {
            final req = e.requestOptions..headers['Authorization'] = 'Bearer ${session.accessToken}';
            try {
              return h.resolve(await dio.fetch(req));
            } on DioException catch (e2) {
              return h.next(e2);
            }
          }
          await session.logout();
        }
        h.next(e);
      },
    ));
  }

  Future<bool> _refresh() {
    return _refreshing ??= () async {
      try {
        final r = await Dio(BaseOptions(baseUrl: dio.options.baseUrl))
            .post('/auth/refresh', data: {'refreshToken': session.refreshToken});
        await session.save(r.data['accessToken'], r.data['refreshToken']);
        return true;
      } catch (_) {
        return false;
      } finally {
        _refreshing = null;
      }
    }();
  }

  /// Адрес сервера сменился в настройках — дальнейшие запросы идут на новый адрес.
  void rebase() => dio.options.baseUrl = '${AppConfig.apiUrl}/api';

  Future<dynamic> _wrap(Future<Response> f) async {
    try {
      return (await f).data;
    } on DioException catch (e) {
      final data = e.response?.data;
      var msg = '${t('Нет соединения с сервером')} (${AppConfig.apiUrl})';
      if (data is Map && data['message'] != null) {
        msg = data['message'] is List ? (data['message'] as List).join('\n') : data['message'].toString();
      } else if (e.response != null) {
        msg = t('Ошибка сервера ({p0})', {'p0': e.response!.statusCode});
      }
      throw ApiException(e.response?.statusCode, msg, data is Map ? Map<String, dynamic>.from(data) : null);
    }
  }

  /// Ошибка сети (нет ответа сервера) — действие можно повторить позже.
  static bool isNetworkError(Object e) => e is ApiException && e.status == null;

  Future<dynamic> get(String path, [Map<String, dynamic>? q]) => _wrap(dio.get(path, queryParameters: q));
  Future<dynamic> post(String path, [Object? body]) => _wrap(dio.post(path, data: body ?? {}));
  Future<dynamic> patch(String path, [Object? body]) => _wrap(dio.patch(path, data: body ?? {}));
  Future<dynamic> delete(String path) => _wrap(dio.delete(path));

  /// Загрузка файла (фото документов): multipart/form-data, поле file.
  Future<dynamic> upload(String path, String filePath) async =>
      _wrap(dio.post(path, data: FormData.fromMap({'file': await MultipartFile.fromFile(filePath)})));

  /// multipart-форма: поля + необязательный файл (например, лицензия: номер, срок, фото).
  Future<dynamic> multipart(String path, Map<String, String> fields, {String? filePath}) async =>
      _wrap(dio.post(path, data: FormData.fromMap({
        ...fields,
        if (filePath != null) 'file': await MultipartFile.fromFile(filePath),
      })));

  // ---- авторизация (общая для обоих приложений)
  Future<Map<String, dynamic>> requestOtp(String phone) async =>
      Map<String, dynamic>.from(await post('/auth/otp/request', {'phone': phone}));

  Future<bool> verifyOtp(String phone, String code, {String? referralCode}) async {
    final r = await post('/auth/otp/verify', {
      'phone': phone, 'code': code, 'app': session.appRole,
      if (referralCode != null && referralCode.isNotEmpty) 'referralCode': referralCode,
    });
    await session.save(r['accessToken'], r['refreshToken']);
    return r['isNew'] == true;
  }

  /// Вход через Telegram-бота: ссылка на бота + одноразовый секрет этого устройства.
  Future<Map<String, dynamic>> telegramStart() async =>
      Map<String, dynamic>.from(await post('/auth/telegram/start', {'app': session.appRole}));

  /// Проверка подтверждения в боте. true — вход выполнен (токены сохранены), false — ещё ждём.
  Future<bool> telegramCheck(String loginId, String secret, {String? referralCode}) async {
    final r = await post('/auth/telegram/check', {
      'loginId': loginId, 'secret': secret,
      if (referralCode != null && referralCode.isNotEmpty) 'referralCode': referralCode,
    });
    if (r['status'] != 'CONFIRMED') return false;
    await session.save(r['accessToken'], r['refreshToken']);
    return true;
  }

  Future<Map<String, dynamic>> me() async => Map<String, dynamic>.from(await get('/me'));
  Future<void> updateMe(Map<String, dynamic> patch) => this.patch('/me', patch);
}

/// Realtime-соединение (Socket.IO). Переподключается автоматически, токен берётся из сессии.
class Realtime {
  final Session session;
  io.Socket? _socket;
  final _controllers = <String, StreamController<dynamic>>{};
  final connected = ValueNotifier<bool>(false);

  Realtime(this.session);

  static const _events = [
    'order:update', 'offer:new', 'offer:cancelled', 'driver:location', 'chat:message', 'driver:status',
    'air:changed', 'dispatch:mode', 'support:message', 'broadcast', 'balance:update', 'withdrawal:update',
    'documents:update', 'bonus:update', 'app:update', 'radio:message',
    // приложение оператора: сигнал «нет машины» и его снятие
    'order:alert', 'order:alert:closed',
    // межгород и линии
    'route:booking', 'request:new', 'request:taken', 'booking:update',
  ];

  void connect() {
    if (_socket != null || session.accessToken == null) return;
    final s = io.io(
      AppConfig.apiUrl,
      io.OptionBuilder()
          .setTransports(['websocket'])
          .setAuth({'token': session.accessToken})
          .enableReconnection()
          .setReconnectionDelay(1000)
          .setReconnectionDelayMax(5000)
          .disableAutoConnect()
          .build(),
    );
    s.onConnect((_) => connected.value = true);
    s.onDisconnect((_) => connected.value = false);
    // перед повторным подключением подставляем свежий токен (мог обновиться через refresh)
    s.onReconnectAttempt((_) => s.auth = {'token': session.accessToken});
    for (final ev in _events) {
      s.on(ev, (data) => _controllers[ev]?.add(data));
    }
    s.connect();
    _socket = s;
  }

  void disconnect() {
    _socket?.dispose();
    _socket = null;
    connected.value = false;
  }

  /// Переподключение с новым токеном (например, после регистрации водителя).
  void reconnect() {
    disconnect();
    connect();
  }

  Stream<dynamic> on(String event) => (_controllers[event] ??= StreamController.broadcast()).stream;

  void emit(String event, Object data) => _socket?.emit(event, data);
  bool get isConnected => _socket?.connected ?? false;
}
