// Состояние приложения оператора: показатели дня, водители на линии, активные заказы, сигналы «нет машины», рация.
// Данные — те же API панели оператора (/api/admin/*), обновления — по Socket.IO (комната admins).
import 'dart:async';
import 'dart:math';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:taxi_core/taxi_core.dart';

const activeStatuses = 'SEARCHING,SCHEDULED,NO_DRIVERS,ASSIGNED,ARRIVED,IN_PROGRESS';

/// Подписи статусов заказа.
String orderStatusLabel(String s) => switch (s) {
      'SEARCHING' => t('Поиск'),
      'SCHEDULED' => t('Предзаказ'),
      'NO_DRIVERS' => t('Нет машин'),
      'ASSIGNED' => t('Водитель едет'),
      'ARRIVED' => t('На месте'),
      'IN_PROGRESS' => t('В пути'),
      'COMPLETED' => t('Завершён'),
      'CANCELLED' => t('Отменён'),
      _ => s,
    };

/// Статус водителя на линии: свободен / на заказе / в пути / перерыв.
enum DriverKind { free, busy, road, pause, offline }

class OpState extends ChangeNotifier {
  final Api api;
  final Realtime rt;
  final Session session;
  OpState(this.api, this.rt, this.session);

  Map<String, dynamic>? me;
  Map<String, dynamic>? dash;
  Map<String, Map<String, dynamic>> online = {}; // driverId → позиция и статус
  List<Map<String, dynamic>> drivers = []; // одобренные водители
  List<Map<String, dynamic>> orders = []; // активные заказы
  List<Map<String, dynamic>> waiting = []; // сигнал «нет машины»
  String? notice; // короткое сообщение (снэкбар) — забирает экран
  bool loading = true;
  String? error;

  final _subs = <StreamSubscription>[];
  Timer? _timer, _debounce;

  // ---------------------------------------------------------------- запуск
  Future<void> init() async {
    rt.connect();
    _subs
      ..add(rt.on('order:update').listen((_) => _soon()))
      ..add(rt.on('driver:location').listen((d) => _onLocation(Map<String, dynamic>.from(d))))
      ..add(rt.on('driver:status').listen((d) => _onStatus(Map<String, dynamic>.from(d))))
      ..add(rt.on('order:alert').listen((d) => _onAlert(Map<String, dynamic>.from(d))))
      ..add(rt.on('order:alert:closed').listen((d) {
        waiting.removeWhere((w) => w['orderId'] == (d as Map)['orderId']);
        notifyListeners();
      }))
      ..add(rt.on('radio:message').listen((d) => _onRadio(Map<String, dynamic>.from(d))));
    final prefs = await SharedPreferences.getInstance();
    radioAuto = prefs.getBool('radio_auto') ?? true;
    await refreshAll();
    // статусы и время до клиента считает сервер — обновляем список водителей раз в 15 секунд
    _timer = Timer.periodic(const Duration(seconds: 15), (_) => _loadOnline().then((_) => notifyListeners()).catchError((_) {}));
  }

  Future<void> refreshAll() async {
    try {
      final r = await Future.wait([
        api.get('/me'),
        api.get('/admin/dashboard'),
        api.get('/admin/drivers', {'status': 'APPROVED'}),
        api.get('/admin/orders', {'status': activeStatuses, 'limit': 150}),
        api.get('/admin/orders-waiting'),
      ]);
      me = Map<String, dynamic>.from(r[0]);
      dash = Map<String, dynamic>.from(r[1]);
      drivers = [for (final x in r[2] as List) Map<String, dynamic>.from(x)];
      orders = [for (final x in r[3] as List) Map<String, dynamic>.from(x)];
      waiting = [for (final x in r[4] as List) Map<String, dynamic>.from(x)..['_at'] = DateTime.now().millisecondsSinceEpoch];
      await _loadOnline();
      error = null;
    } catch (e) {
      error = e.toString();
    }
    loading = false;
    notifyListeners();
  }

  Future<void> _loadOnline() async {
    final list = await api.get('/admin/drivers/online') as List;
    online = {for (final x in list) (x as Map)['driverId'] as String: Map<String, dynamic>.from(x)};
  }

  /// Много событий подряд (заказ поменял статус несколько раз) — один запрос через секунду.
  void _soon() {
    _debounce?.cancel();
    _debounce = Timer(const Duration(seconds: 1), () async {
      try {
        final r = await Future.wait([
          api.get('/admin/orders', {'status': activeStatuses, 'limit': 150}),
          api.get('/admin/dashboard'),
        ]);
        orders = [for (final x in r[0] as List) Map<String, dynamic>.from(x)];
        dash = Map<String, dynamic>.from(r[1]);
        final ids = orders.map((o) => o['id']).toSet();
        waiting.removeWhere((w) => !ids.contains(w['orderId']) ||
            !['SEARCHING', 'NO_DRIVERS'].contains(orders.firstWhere((o) => o['id'] == w['orderId'])['status']));
        await _loadOnline();
        notifyListeners();
      } catch (_) {/* нет связи — следующее событие или таймер */}
    });
  }

  void _onLocation(Map<String, dynamic> d) {
    final id = d['driverId'] as String?;
    if (id == null) return;
    online[id] = {...?online[id], ...d};
    notifyListeners();
  }

  void _onStatus(Map<String, dynamic> d) {
    final id = d['driverId'] as String?;
    if (id == null) return;
    if (d['online'] == false) {
      online.remove(id);
    } else if (d.containsKey('breakSince') && online[id] != null) {
      online[id]!['breakSince'] = d['breakSince'];
    } else {
      _loadOnline().then((_) => notifyListeners()).catchError((_) {});
    }
    notifyListeners();
  }

  void _onAlert(Map<String, dynamic> w) {
    waiting.removeWhere((x) => x['orderId'] == w['orderId']);
    waiting.insert(0, {...w, '_at': DateTime.now().millisecondsSinceEpoch});
    notice = t('Нет машины: заказ №{p0} ждёт {p1} мин', {'p0': w['number'], 'p1': max(1, ((w['waitingSec'] ?? 0) as num) ~/ 60)});
    HapticFeedback.heavyImpact();
    SystemSound.play(SystemSoundType.alert);
    notifyListeners();
  }

  String? takeNotice() {
    final n = notice;
    notice = null;
    return n;
  }

  // ---------------------------------------------------------------- водители
  Map<String, dynamic>? driver(String? id) => id == null ? null : drivers.where((d) => d['id'] == id).firstOrNull;

  String driverName(String? id) {
    final d = driver(id);
    if (d == null) return t('Водитель');
    return [d['callsign'], d['name']].whereType<String>().where((s) => s.isNotEmpty).join(' ');
  }

  DriverKind kindOf(String id) {
    final p = online[id];
    if (p == null) return DriverKind.offline;
    if (p['busy'] == true) return p['orderStatus'] == 'IN_PROGRESS' ? DriverKind.road : DriverKind.busy;
    if (p['breakSince'] != null) return DriverKind.pause;
    return DriverKind.free;
  }

  /// Свободные водители, ближайшие к точке подачи (для назначения).
  List<({Map<String, dynamic> driver, Map<String, dynamic> pos, int meters})> nearestFree(double lat, double lng) {
    final out = <({Map<String, dynamic> driver, Map<String, dynamic> pos, int meters})>[];
    for (final e in online.entries) {
      if (kindOf(e.key) != DriverKind.free) continue;
      final d = driver(e.key);
      if (d == null) continue;
      final m = _distM(lat, lng, (e.value['lat'] as num).toDouble(), (e.value['lng'] as num).toDouble());
      out.add((driver: d, pos: e.value, meters: m));
    }
    out.sort((a, b) => a.meters.compareTo(b.meters));
    return out;
  }

  static int _distM(double lat1, double lng1, double lat2, double lng2) {
    const r = 6371000.0;
    final dLat = (lat2 - lat1) * pi / 180, dLng = (lng2 - lng1) * pi / 180;
    final a = sin(dLat / 2) * sin(dLat / 2) + cos(lat1 * pi / 180) * cos(lat2 * pi / 180) * sin(dLng / 2) * sin(dLng / 2);
    return (2 * r * atan2(sqrt(a), sqrt(1 - a))).round();
  }

  // ---------------------------------------------------------------- действия с заказами
  Future<void> assign(String orderId, String driverId) async {
    await api.post('/admin/orders/$orderId/assign', {'driverId': driverId});
    waiting.removeWhere((w) => w['orderId'] == orderId);
    _soon();
  }

  /// Снять водителя с заказа (заказ снова ищет машину). Причина пишется в журнал.
  Future<void> unassign(String orderId, String reason) async {
    await api.post('/admin/orders/$orderId/unassign', {'reason': reason});
    _soon();
  }

  /// Перезапустить поиск водителя.
  Future<void> research(String orderId) async {
    await api.post('/admin/orders/$orderId/research');
    _soon();
  }

  /// Заказ по телефону. Возвращает созданный заказ.
  Future<Map<String, dynamic>> createOrder(Map<String, dynamic> body) async {
    final o = Map<String, dynamic>.from(await api.post('/admin/orders', body));
    _soon();
    return o;
  }

  /// История: завершённые и отменённые заказы, поиск по номеру, телефону или имени клиента.
  Future<List<Map<String, dynamic>>> history({String search = '', int offset = 0, String? clientId}) async => [
        for (final x in (await api.get('/admin/orders', {
          'status': clientId == null ? 'COMPLETED,CANCELLED' : null,
          if (search.trim().isNotEmpty) 'search': search.trim(),
          if (clientId != null) 'clientId': clientId,
          'limit': 30, 'offset': offset,
        }..removeWhere((_, v) => v == null)) as List))
          Map<String, dynamic>.from(x),
      ];

  /// Блокировать клиентов может только администратор (сервер проверяет так же).
  bool get isAdmin => me?['role'] == 'ADMIN';

  Future<void> cancel(String orderId, String reason) async {
    await api.post('/admin/orders/$orderId/cancel', {'reason': reason});
    waiting.removeWhere((w) => w['orderId'] == orderId);
    _soon();
  }

  // ---------------------------------------------------------------- рация
  bool radioAuto = true;
  String? radioPlaying;
  int radioUnread = 0;
  final List<Map<String, dynamic>> radioIncoming = [];
  AudioPlayer? _player;

  String radioAudioUrl(String id) => '${AppConfig.apiUrl}/api/radio/messages/$id/audio?token=${session.accessToken}';

  void _onRadio(Map<String, dynamic> m) {
    radioIncoming.add(m);
    if (m['fromUserId'] == me?['id']) {
      notifyListeners();
      return;
    }
    if (m['fromStaff'] != true) {
      radioUnread++;
      notice = t('Рация: {p0} · {p1} с', {
        'p0': '${m['fromCallsign'] ?? ''} ${m['fromName'] ?? ''}'.trim(),
        'p1': (((m['durationMs'] ?? 0) as num) / 1000).round(),
      });
      if (radioAuto) playRadio(m['id']);
    }
    notifyListeners();
  }

  Future<void> setRadioAuto(bool v) async {
    radioAuto = v;
    notifyListeners();
    (await SharedPreferences.getInstance()).setBool('radio_auto', v);
  }

  Future<void> playRadio(String id) async {
    final p = _player ??= (AudioPlayer()..onPlayerComplete.listen((_) { radioPlaying = null; notifyListeners(); }));
    radioPlaying = id;
    notifyListeners();
    try {
      await p.stop();
      await p.play(UrlSource(radioAudioUrl(id)));
    } catch (_) {
      radioPlaying = null;
      notifyListeners();
    }
  }

  Future<void> stopRadio() async {
    await _player?.stop();
    radioPlaying = null;
    notifyListeners();
  }

  Future<List<Map<String, dynamic>>> radioHistory(String channel, {String? driverId}) async => [
        for (final x in (await api.get('/radio/messages', {'channel': channel, if (driverId != null) 'driverId': driverId}) as List))
          Map<String, dynamic>.from(x),
      ];

  Future<Map<String, dynamic>> sendRadio(String channel, String filePath, int durationMs, {String? driverId}) async =>
      Map<String, dynamic>.from(await api.multipart('/radio/messages', {
        'channel': channel, 'durationMs': '$durationMs', if (driverId != null) 'driverId': driverId,
      }, filePath: filePath));

  // ---------------------------------------------------------------- выход
  Future<void> logout() async {
    rt.disconnect();
    await session.logout();
  }

  @override
  void dispose() {
    for (final s in _subs) {
      s.cancel();
    }
    _timer?.cancel();
    _debounce?.cancel();
    _player?.dispose();
    super.dispose();
  }
}
