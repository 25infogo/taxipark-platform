import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';
import 'package:taxi_core/taxi_core.dart';

/// Состояние приложения «SuperTaxi Маршрут»: анкета, профиль, рейсы межгорода, проход по линии, геопозиция.
///
/// Логика:
/// * анкета водителя общая с такси (/driver/register), но с услугами INTERCITY / LINE и числом мест;
/// * после допуска оператором работаем только с /route-driver/*;
/// * геопозиция отправляется, пока есть рейс в пути или проход по линии — сервер по ней показывает машину
///   пассажирам и сам отмечает прибытие на остановки линии (радиус 70 м);
/// * события сокета: route:booking (новая/отменённая бронь), request:new / request:taken (заявки межгорода).
class RouteState extends ChangeNotifier {
  final Api api;
  final Realtime rt;
  final Session session;
  RouteState(this.api, this.rt, this.session);

  bool loading = true;
  Map<String, dynamic>? me;      // /me (пользователь + анкета водителя)
  Map<String, dynamic>? profile; // /route-driver/me (услуги, линия, баланс)
  String? profileError;          // 403 от сервера: услуга не подключена, лицензия и т.п.
  List<Map<String, dynamic>> trips = [];
  List<Map<String, dynamic>> requests = [];
  Map<String, dynamic>? line;    // текущий проход по линии (null — не на линии)
  String? lastEvent;             // текст последнего уведомления (показывается баннером)

  final _subs = <StreamSubscription>[];
  StreamSubscription<Position>? _gps;
  Timer? _poll;
  Position? _lastSent;
  DateTime _lastSentAt = DateTime.fromMillisecondsSinceEpoch(0);

  Map<String, dynamic>? get driver => me?['driver'] as Map<String, dynamic>?;
  String get driverStatus => driver?['status'] ?? 'NONE';
  List<String> get services => List<String>.from(profile?['services'] ?? driver?['services'] ?? const []);
  bool get intercity => services.contains('INTERCITY');
  bool get lineWork => services.contains('LINE');
  Map<String, dynamic>? get myLine => profile?['line'] as Map<String, dynamic>?;
  int get balance => (profile?['balance'] as num?)?.toInt() ?? 0;

  /// Рейс межгорода в работе: в пути, посадка или выезд в ближайший час (водитель собирает пассажиров) —
  /// для него включаем геопозицию, чтобы пассажиры видели подъезжающую машину.
  bool get hasActiveTrip => trips.any((t) {
        if (t['kind'] != 'INTERCITY') return false;
        if (['BOARDING', 'ON_ROUTE'].contains(t['status'])) return true;
        final at = DateTime.tryParse('${t['departAt']}');
        return t['status'] == 'SCHEDULED' && at != null && at.difference(DateTime.now()).inMinutes < 60;
      });

  Future<void> init() async {
    loading = true;
    notifyListeners();
    try {
      me = await api.me();
      if (driverStatus == 'APPROVED') {
        await refreshProfile();
        rt.connect();
        _listen();
        await refreshAll();
      }
    } finally {
      loading = false;
      notifyListeners();
    }
  }

  Future<void> refreshProfile() async {
    try {
      profile = Map<String, dynamic>.from(await api.get('/route-driver/me'));
      profileError = null;
    } on ApiException catch (e) {
      // например: «Межгород не подключён — обратитесь к оператору» или лицензия
      profileError = e.message;
    }
    notifyListeners();
  }

  Future<void> refreshAll() async {
    if (profile == null) return;
    await Future.wait([
      if (intercity) refreshTrips(),
      if (intercity) refreshRequests(),
      if (lineWork) refreshLine(),
    ]);
    _syncGps();
  }

  Future<void> refreshTrips() async {
    trips = ((await api.get('/route-driver/trips')) as List).map((e) => Map<String, dynamic>.from(e)).toList();
    notifyListeners();
  }

  Future<void> refreshRequests() async {
    requests = ((await api.get('/route-driver/requests')) as List).map((e) => Map<String, dynamic>.from(e)).toList();
    notifyListeners();
  }

  Future<void> refreshLine() async {
    final r = await api.get('/route-driver/line');
    line = r == null ? null : Map<String, dynamic>.from(r);
    notifyListeners();
  }

  void _listen() {
    for (final s in _subs) {
      s.cancel();
    }
    _subs.clear();
    // заявки межгорода приходят в комнату routes:intercity; подписка повторяется после каждого переподключения
    rt.connected.removeListener(_subscribe);
    rt.connected.addListener(_subscribe);
    _subscribe();
    _subs
      ..add(rt.on('route:booking').listen((d) {
        lastEvent = (d is Map ? d['message'] : null)?.toString();
        refreshAll();
      }))
      ..add(rt.on('request:new').listen((d) {
        lastEvent = t('Новая заявка: {p0}', {'p0': d is Map ? d['direction'] : ''});
        refreshRequests();
      }))
      ..add(rt.on('request:taken').listen((_) => refreshRequests()))
      ..add(rt.on('balance:update').listen((_) => refreshProfile()))
      ..add(rt.on('driver:status').listen((_) => init()));
    // страховка на случай пропущенного события (сеть за городом нестабильна)
    _poll?.cancel();
    _poll = Timer.periodic(const Duration(seconds: 45), (_) => refreshAll().catchError((_) {}));
  }

  void _subscribe() {
    if (rt.connected.value && intercity) rt.emit('routes:subscribe', {});
  }

  void clearEvent() {
    lastEvent = null;
    notifyListeners();
  }

  // ---------------------------------------------------------------- анкета

  Future<void> register(Map<String, dynamic> body) async {
    final r = await api.post('/driver/register', body);
    await session.save(r['accessToken'], r['refreshToken']); // новый токен содержит driverId
    rt.reconnect();
    await init();
  }

  // ---------------------------------------------------------------- межгород

  Future<List<Map<String, dynamic>>> directions() async =>
      ((await api.get('/route-driver/directions')) as List).map((e) => Map<String, dynamic>.from(e)).toList();

  Future<Map<String, dynamic>> createTrip(Map<String, dynamic> body) async {
    final r = Map<String, dynamic>.from(await api.post('/route-driver/trips', body));
    await refreshTrips();
    return r;
  }

  Future<Map<String, dynamic>> trip(String id) async => Map<String, dynamic>.from(await api.get('/route-driver/trips/$id'));

  Future<void> tripAction(String id, String action, [Map<String, dynamic>? body]) async {
    await api.post('/route-driver/trips/$id/$action', body);
    await refreshTrips();
    _syncGps();
  }

  Future<void> board(String bookingId, {bool noShow = false}) async {
    await api.post('/route-driver/bookings/$bookingId/${noShow ? 'no-show' : 'board'}');
    await refreshTrips();
  }

  Future<Map<String, dynamic>> takeRequest(String id, {DateTime? departAt}) async {
    final r = Map<String, dynamic>.from(await api.post('/route-driver/requests/$id/take', {
      if (departAt != null) 'departAt': departAt.toUtc().toIso8601String(),
    }));
    await Future.wait([refreshTrips(), refreshRequests()]);
    return r;
  }

  // ---------------------------------------------------------------- линия

  Future<void> startLine(bool forward) async {
    if (!await _ensurePermission()) throw ApiException(0, t('Разрешите доступ к геопозиции — без неё пассажиры не увидят машину'));
    line = Map<String, dynamic>.from(await api.post('/route-driver/line/start', {'forward': forward}));
    notifyListeners();
    _syncGps();
  }

  Future<void> arrive(int stopIdx) async {
    final r = await api.post('/route-driver/line/stop', {'stopIdx': stopIdx});
    // на конечной сервер сам завершает проход
    line = r == null || (r is Map && r['status'] == 'FINISHED') ? null : Map<String, dynamic>.from(r);
    notifyListeners();
    if (line == null) {
      await refreshProfile();
      _syncGps();
    }
  }

  Future<void> walkIn(int toStop, int count) async {
    await api.post('/route-driver/line/walk-in', {'toStop': toStop, 'count': count}); // ответ — бронь, сам проход перечитываем
    await refreshLine();
  }

  Future<void> finishLine() async {
    await api.post('/route-driver/line/finish');
    line = null;
    await refreshProfile();
    notifyListeners();
    _syncGps();
  }

  // ---------------------------------------------------------------- геопозиция

  Future<bool> _ensurePermission() async {
    if (!await Geolocator.isLocationServiceEnabled()) throw ApiException(0, t('Включите геолокацию на телефоне'));
    var p = await Geolocator.checkPermission();
    if (p == LocationPermission.denied) p = await Geolocator.requestPermission();
    return p == LocationPermission.always || p == LocationPermission.whileInUse;
  }

  /// Геопозиция включена, только пока машина в работе: экономия батареи и ничего лишнего на сервере.
  void _syncGps() {
    final need = line != null || hasActiveTrip;
    if (need && _gps == null) {
      _gps = Geolocator.getPositionStream(
        locationSettings: const LocationSettings(accuracy: LocationAccuracy.high, distanceFilter: 15),
      ).listen(_send, onError: (_) {});
    } else if (!need && _gps != null) {
      _gps!.cancel();
      _gps = null;
    }
  }

  Future<void> _send(Position p) async {
    // не чаще раза в 4 секунды и только при сдвиге — сервер всё равно хранит последнюю точку
    final now = DateTime.now();
    if (now.difference(_lastSentAt).inSeconds < 4) return;
    if (_lastSent != null && Geolocator.distanceBetween(_lastSent!.latitude, _lastSent!.longitude, p.latitude, p.longitude) < 10) return;
    _lastSent = p;
    _lastSentAt = now;
    lastPosition = p;
    try {
      await api.post('/route-driver/location', {'lat': p.latitude, 'lng': p.longitude, 'heading': p.heading});
      if (line != null) await refreshLine(); // остановка могла отметиться автоматически
    } catch (_) {/* следующая точка уйдёт при восстановлении сети */}
  }

  Position? lastPosition;

  // ---------------------------------------------------------------- прочее

  Future<List<Map<String, dynamic>>> transactions() async =>
      ((await api.get('/driver/transactions', {'limit': 100})) as List).map((e) => Map<String, dynamic>.from(e)).toList();

  Future<String> telegramLink() async => (await api.post('/driver/telegram/link'))['url'];

  Future<void> logout() async {
    _dispose();
    rt.disconnect();
    await session.logout();
  }

  void _dispose() {
    rt.connected.removeListener(_subscribe);
    for (final s in _subs) {
      s.cancel();
    }
    _subs.clear();
    _gps?.cancel();
    _gps = null;
    _poll?.cancel();
  }

  @override
  void dispose() {
    _dispose();
    super.dispose();
  }
}
