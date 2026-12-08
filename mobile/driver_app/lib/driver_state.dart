import 'dart:async';
import 'dart:io';

import 'package:audioplayers/audioplayers.dart';
import 'package:battery_plus/battery_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'dart:convert';

import 'package:flutter_tts/flutter_tts.dart';
import 'package:geolocator/geolocator.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:taxi_core/taxi_core.dart';

/// Состояние водителя: профиль, линия, геопозиция, предложения и текущий заказ.
class DriverState extends ChangeNotifier {
  final Api api;
  final Realtime rt;
  final Session session;
  DriverState(this.api, this.rt, this.session);

  Map<String, dynamic>? me;
  bool loading = true;
  bool online = false;
  Position? position;
  Offer? offer;
  Order? order; // активный заказ
  Order? lastCompleted; // для экрана итогов
  Map<String, dynamic>? stats;
  /// Лицензия на такси: status, number, expiresAt, daysLeft, comment, blockReason (почему нельзя на линию).
  Map<String, dynamic>? license;
  /// Что мешает выйти на линию: { canGoOnline, blockers: [{code, message, action}], docs }.
  Map<String, dynamic>? admission;
  String? notice; // разовое уведомление для экрана (заказ отменён и т. п.)

  // ---- v2
  Order? nextOrder;             // следующий заказ по цепочке
  String airMode = 'AUTO';      // фактический режим приёма заказов: AUTO | AIR | HYBRID
  List<AirOrder> air = [];
  Map<String, dynamic> filters = {};
  bool chainEnabled = true;
  bool voice = true;            // озвучивать предложения
  bool nightMap = false;
  final List<Map<String, dynamic>> pending = []; // офлайн-очередь действий по заказу
  String? pendingAction;        // что ждёт отправки — для UI
  int unreadDispatcher = 0;
  final _tts = FlutterTts();
  Timer? _retry;
  Timer? _airTimer;

  StreamSubscription<Position>? _posSub;
  Timer? _heartbeat;
  DateTime _lastRestPing = DateTime(2000);
  final _subs = <StreamSubscription>[];

  Map<String, dynamic>? get driver => me?['driver'] as Map<String, dynamic>?;
  String get driverStatus => driver?['status'] ?? 'NONE';

  Future<void> init() async {
    loading = true;
    notifyListeners();
    me = await api.me();
    if (driver != null) {
      online = driver!['online'] == true;
      rt.connect();
      _listen();
      await Future.wait([refreshOrder(), refreshStats(), refreshLicense(), refreshAdmission(), loadRadioPrefs()]);
      final o = await api.get('/driver/offer');
      if (o != null) offer = Offer.fromJson(Map<String, dynamic>.from(o));
      if (online) await _startTracking();
      await _loadLocal();
      await Future.wait([refreshFilters(), refreshAir(), refreshNext()]);
      _retry ??= Timer.periodic(const Duration(seconds: 5), (_) => _flush());
      _airTimer ??= Timer.periodic(const Duration(seconds: 15), (_) { if (online && airMode != 'AUTO') refreshAir(); });
    }
    loading = false;
    notifyListeners();
  }

  Future<void> _loadLocal() async {
    final p = await SharedPreferences.getInstance();
    voice = p.getBool('voice') ?? true;
    nightMap = p.getBool('nightMap') ?? false;
    pending
      ..clear()
      ..addAll((jsonDecode(p.getString('pending') ?? '[]') as List).map((e) => Map<String, dynamic>.from(e)));
    pendingAction = pending.isEmpty ? null : pending.last['action'];
    await _tts.setLanguage(Lang.code == 'uz' ? 'uz-UZ' : (Lang.code == 'en' ? 'en-US' : 'ru-RU'));
    await _tts.setSpeechRate(0.5);
  }

  Future<void> setVoice(bool v) async {
    voice = v;
    (await SharedPreferences.getInstance()).setBool('voice', v);
    notifyListeners();
  }

  Future<void> setNightMap(bool v) async {
    nightMap = v;
    (await SharedPreferences.getInstance()).setBool('nightMap', v);
    notifyListeners();
  }

  void _speakOffer(Offer o) {
    if (!voice) return;
    final km = o.pickupDistanceM < 1000 ? '${o.pickupDistanceM} ${t('метров')}' : '${(o.pickupDistanceM / 1000).toStringAsFixed(1)} ${t('километра')}';
    _tts.speak('${o.chain ? t('Следующий заказ') : t('Новый заказ')}. $km. ${(o.price / 1000).round()} ${t('тысяч сум')}. ${o.paymentMethod == 'CASH' ? t('Наличные') : t('Карта')}.');
  }

  // ---------------------------------------------------------------- эфир, цепочка, фильтры

  Future<void> refreshAir() async {
    try {
      final r = await api.get('/driver/air');
      // «Всем сразу» (ALL) для водителя — как авто: предложения приходят сами, эфира нет
      airMode = r['mode'] == 'ALL' ? 'AUTO' : (r['mode'] ?? airMode);
      air = ((r['orders'] as List?) ?? []).map((e) => AirOrder.fromJson(Map<String, dynamic>.from(e))).toList();
      notifyListeners();
    } catch (_) {}
  }

  Future<void> takeAir(String id) async {
    final r = await api.post('/driver/air/$id/take');
    order = Order.fromJson(Map<String, dynamic>.from(r));
    air.removeWhere((a) => a.id == id);
    notifyListeners();
  }

  Future<void> refreshNext() async {
    final n = await api.get('/driver/orders/next').catchError((_) => null);
    nextOrder = n == null ? null : Order.fromJson(Map<String, dynamic>.from(n));
    notifyListeners();
  }

  Future<void> refreshFilters() async {
    final r = Map<String, dynamic>.from(await api.get('/driver/filters'));
    filters = Map<String, dynamic>.from(r['filters'] ?? {});
    chainEnabled = r['chainEnabled'] != false;
    notifyListeners();
  }

  Future<void> saveFilters(Map<String, dynamic> f, bool chain) async {
    final r = Map<String, dynamic>.from(await api.post('/driver/filters', {...f, 'chainEnabled': chain}));
    filters = Map<String, dynamic>.from(r['filters'] ?? {});
    chainEnabled = r['chainEnabled'] != false;
    notifyListeners();
    refreshAir();
  }

  // ---------------------------------------------------------------- офлайн-очередь

  Future<void> _savePending() async {
    (await SharedPreferences.getInstance()).setString('pending', jsonEncode(pending));
    pendingAction = pending.isEmpty ? null : pending.last['action'];
    notifyListeners();
  }

  /// Отправка накопленных действий по порядку, как только появилась связь.
  Future<void> _flush() async {
    while (pending.isNotEmpty) {
      final a = pending.first;
      try {
        final r = await api.post('/driver/orders/${a['orderId']}/${a['action']}', a['reason'] == null ? null : {'reason': a['reason']});
        pending.removeAt(0);
        await _savePending();
        if (a['action'] == 'complete') {
          lastCompleted = Order.fromJson(Map<String, dynamic>.from(r));
          await refreshOrder();
          refreshStats();
        } else if (a['action'] != 'cancel') {
          order = Order.fromJson(Map<String, dynamic>.from(r));
        }
        notifyListeners();
      } catch (e) {
        if (Api.isNetworkError(e)) return; // связи всё ещё нет
        pending.removeAt(0); // сервер отказал (например, клиент уже отменил) — действие неактуально
        await _savePending();
        notice = e.toString();
        await refreshOrder();
      }
    }
  }

  void _listen() {
    for (final s in _subs) {
      s.cancel();
    }
    _subs
      ..clear()
      ..add(rt.on('offer:new').listen((d) {
        offer = Offer.fromJson(Map<String, dynamic>.from(d));
        HapticFeedback.heavyImpact();
        SystemSound.play(SystemSoundType.alert);
        _speakOffer(offer!);
        notifyListeners();
      }))
      ..add(rt.on('radio:message').listen((d) => _onRadio(Map<String, dynamic>.from(d))))
      ..add(rt.on('air:changed').listen((_) => refreshAir()))
      ..add(rt.on('dispatch:mode').listen((_) => refreshAir()))
      ..add(rt.on('balance:update').listen((_) => refreshStats()))
      ..add(rt.on('withdrawal:update').listen((d) {
        notice = '${t('Выплата')} №${d['number']}: ${_wdStatus(d['status'])}';
        refreshStats();
      }))
      ..add(rt.on('documents:update').listen((_) async { me = await api.me(); await refreshAdmission(); }))
      ..add(rt.on('license:update').listen((d) async {
        notice = d['message'];
        await refreshLicense();
        refreshAdmission();
        // при отказе или окончании срока сервер снимает с линии — синхронизируем состояние
        if (d['status'] != 'APPROVED' && d['status'] != 'PENDING' && online) {
          me = await api.me();
          online = me?['driver']?['online'] == true;
          if (!online) await _stopTracking();
        }
        notifyListeners();
      }))
      ..add(rt.on('broadcast').listen((d) { notice = '${d['title']}: ${d['text']}'; notifyListeners(); }))
      ..add(rt.on('support:message').listen((d) {
        if (d['kind'] == 'DRIVER_CHAT' && d['message']?['fromStaff'] == true) {
          unreadDispatcher++;
          notice = '${t('Диспетчер')}: ${d['message']['text']}';
          if (voice) _tts.speak('${t('Сообщение диспетчера')}. ${d['message']['text']}');
          notifyListeners();
        }
      }))
      ..add(rt.on('offer:cancelled').listen((d) {
        if (offer?.orderId == d['orderId']) {
          offer = null;
          notice = d['reason'] == 'taken' ? t('Заказ взял другой водитель или клиент отменил') : null;
          notifyListeners();
        }
      }))
      ..add(rt.on('order:update').listen((d) => _onOrder(Order.fromJson(Map<String, dynamic>.from(d)))));
    rt.connected.addListener(() {
      if (rt.connected.value) {
        _flush();
        refreshOrder();
        refreshNext();
      }
    });
  }

  void _onOrder(Order o) {
    if (o.status == OrderStatus.SCHEDULED) return;
    if (order != null && order!.id == o.id) {
      if (o.status == OrderStatus.CANCELLED) {
        order = null;
        notice = t('Клиент отменил заказ №{p0}', {'p0': o.number});
      } else if (o.status == OrderStatus.COMPLETED) {
        order = null;
        lastCompleted = o;
        refreshStats();
        refreshOrder(); // следующий заказ цепочки становится текущим
      } else if (o.status == OrderStatus.SEARCHING) {
        order = null; // водитель отказался — заказ ушёл в повторный поиск
      } else {
        order = o;
      }
    } else if (o.chained && order != null && o.driverId == driver?['id'] && o.status == OrderStatus.ASSIGNED) {
      nextOrder = o; // следующий заказ по цепочке
    } else if (o.status.isActive && o.status != OrderStatus.SEARCHING && o.driverId == driver?['id']) {
      order = o; // назначен диспетчером, взят из эфира или активирован предзаказ
      if (nextOrder?.id == o.id) nextOrder = null;
      notice = t('Вам назначен заказ №{p0}', {'p0': o.number});
    } else if (nextOrder?.id == o.id && !o.status.isActive) {
      nextOrder = null;
      notice = t('Следующий заказ №{p0} отменён', {'p0': o.number});
    }
    notifyListeners();
  }

  Future<void> refreshOrder() async {
    final a = await api.get('/driver/orders/active');
    order = a == null ? null : Order.fromJson(Map<String, dynamic>.from(a));
    if (order != null && nextOrder?.id == order!.id) nextOrder = null;
    notifyListeners();
  }

  Future<void> refreshAdmission() async {
    try {
      admission = Map<String, dynamic>.from(await api.get('/driver/admission'));
      notifyListeners();
    } catch (_) {/* старый сервер или нет связи — подсказки не будет */}
  }

  List<Map<String, dynamic>> get blockers =>
      [for (final b in ((admission?['blockers'] as List?) ?? const [])) Map<String, dynamic>.from(b)];

  Future<void> refreshLicense() async {
    try {
      license = Map<String, dynamic>.from(await api.get('/driver/taxi-license'));
      notifyListeners();
    } catch (_) {/* нет связи — покажем при следующем обновлении */}
  }

  Future<void> submitLicense(String number, DateTime expires, String? photoPath) async {
    final date = '${expires.year}-${expires.month.toString().padLeft(2, '0')}-${expires.day.toString().padLeft(2, '0')}';
    license = Map<String, dynamic>.from(await api.multipart('/driver/taxi-license', {'number': number, 'expiresAt': date}, filePath: photoPath));
    notifyListeners();
  }

  Future<void> refreshStats() async {
    stats = Map<String, dynamic>.from(await api.get('/driver/stats'));
    notifyListeners();
  }

  String? takeNotice() {
    final n = notice;
    notice = null;
    return n;
  }

  // ---------------------------------------------------------------- анкета

  Future<void> register(Map<String, dynamic> body) async {
    final r = await api.post('/driver/register', body);
    await session.save(r['accessToken'], r['refreshToken']); // новый токен уже содержит driverId
    rt.reconnect();
    await init();
  }

  // ---------------------------------------------------------------- линия и геопозиция

  Future<bool> _ensurePermission() async {
    if (!await Geolocator.isLocationServiceEnabled()) throw ApiException(0, t('Включите геолокацию на телефоне'));
    var p = await Geolocator.checkPermission();
    if (p == LocationPermission.denied) p = await Geolocator.requestPermission();
    if (p == LocationPermission.denied || p == LocationPermission.deniedForever) {
      throw ApiException(0, t('Разрешите доступ к геопозиции в настройках'));
    }
    // для работы в фоне нужен режим «Всегда» (Android 10+ / iOS)
    if (p == LocationPermission.whileInUse) await Geolocator.requestPermission();
    return true;
  }

  Future<void> goOnline() async {
    await _ensurePermission();
    final p = await Geolocator.getCurrentPosition(locationSettings: const LocationSettings(accuracy: LocationAccuracy.high));
    try {
      await api.post('/driver/online');
    } catch (_) {
      refreshLicense(); // если причина в лицензии — на главном экране появится подсказка
      refreshAdmission();
      rethrow;
    }
    online = true;
    _sendPosition(p, force: true);
    await _startTracking();
    notifyListeners();
  }

  Future<void> goOffline() async {
    await api.post('/driver/offline');
    online = false;
    if (stats != null) stats = {...stats!, 'breakSince': null};
    offer = null;
    await _stopTracking();
    notifyListeners();
  }

  Future<void> _startTracking() async {
    await _posSub?.cancel();
    final LocationSettings settings = Platform.isAndroid
        ? AndroidSettings(
            accuracy: LocationAccuracy.high,
            distanceFilter: 10,
            intervalDuration: const Duration(seconds: 3),
            // foreground service: Android не остановит передачу координат в фоне
            foregroundNotificationConfig: ForegroundNotificationConfig(
              notificationTitle: t('Вы на линии'),
              notificationText: t('SuperTaxi передаёт геопозицию для получения заказов'),
              enableWakeLock: true,
              setOngoing: true,
            ),
          )
        : AppleSettings(
            accuracy: LocationAccuracy.bestForNavigation,
            activityType: ActivityType.automotiveNavigation,
            distanceFilter: 10,
            pauseLocationUpdatesAutomatically: false,
            allowBackgroundLocationUpdates: true,
            showBackgroundLocationIndicator: true,
          );
    _posSub = Geolocator.getPositionStream(locationSettings: settings).listen((p) => _sendPosition(p));
    // heartbeat: на стоянке GPS не присылает новых точек, а сервер исключает «молчащих» водителей из поиска
    _heartbeat?.cancel();
    _heartbeat = Timer.periodic(const Duration(seconds: 20), (_) {
      if (position != null) _sendPosition(position!, force: true);
    });
  }

  Future<void> _stopTracking() async {
    await _posSub?.cancel();
    _posSub = null;
    _heartbeat?.cancel();
  }

  // заряд телефона: оператор видит его в панели (водитель с 5% скоро пропадёт со связи); опрос не чаще раза в минуту
  final _battery = Battery();
  int? _batteryLevel;
  DateTime _batteryAt = DateTime(2000);
  void _refreshBattery() {
    if (DateTime.now().difference(_batteryAt).inSeconds < 60) return;
    _batteryAt = DateTime.now();
    _battery.batteryLevel.then((v) => _batteryLevel = v).catchError((_) => -1);
  }

  /// Перерыв: водитель остаётся на линии, но предложения и эфир не приходят.
  int? get breakSince => stats?['breakSince'] as int?;
  bool get onBreak => breakSince != null;
  Future<void> setBreak(bool on) async {
    final r = Map<String, dynamic>.from(await api.post('/driver/break', {'on': on}));
    stats = {...?stats, 'breakSince': r['breakSince']};
    notifyListeners();
  }

  // ---------------------------------------------------------------- «Рация» (003-driver-radio)
  int radioUnread = 0;
  bool radioAuto = true; // проигрывать входящие сразу
  String? radioPlaying;
  final List<Map<String, dynamic>> radioIncoming = []; // пришло за сеанс — экран рации добавляет в ленту
  AudioPlayer? _radioPlayer;

  String radioAudioUrl(String id) => '${AppConfig.apiUrl}/api/radio/messages/$id/audio?token=${session.accessToken}';

  Future<void> loadRadioPrefs() async {
    radioAuto = (await SharedPreferences.getInstance()).getBool('radio_auto') ?? true;
  }

  Future<void> setRadioAuto(bool v) async {
    radioAuto = v;
    notifyListeners();
    (await SharedPreferences.getInstance()).setBool('radio_auto', v);
  }

  Future<void> playRadio(String id) async {
    final p = _radioPlayer ??= (AudioPlayer()..onPlayerComplete.listen((_) { radioPlaying = null; notifyListeners(); }));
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
    await _radioPlayer?.stop();
    radioPlaying = null;
    notifyListeners();
  }

  void _onRadio(Map<String, dynamic> m) {
    radioIncoming.add(m);
    if (m['fromUserId'] == me?['id']) { notifyListeners(); return; } // своё сообщение
    radioUnread++;
    final who = m['fromStaff'] == true ? t('Диспетчер') : '${m['fromCallsign'] ?? ''} ${m['fromName'] ?? ''}'.trim();
    notice = t('Рация: {p0} · {p1} с', {'p0': who, 'p1': ((m['durationMs'] ?? 0) / 1000).round()});
    // звук предложения заказа важнее: во время предложения не проигрываем
    if (radioAuto && offer == null) playRadio(m['id']);
    notifyListeners();
  }

  /// Отправка голосового: channel ALL (если разрешено парком) или DRIVER — диспетчеру.
  Future<Map<String, dynamic>> sendRadio(String channel, String filePath, int durationMs) async =>
      Map<String, dynamic>.from(await api.multipart('/radio/messages', {'channel': channel, 'durationMs': '$durationMs'}, filePath: filePath));

  Future<List<Map<String, dynamic>>> radioHistory(String channel) async =>
      [for (final x in (await api.get('/radio/messages', {'channel': channel}) as List)) Map<String, dynamic>.from(x)];

  void _sendPosition(Position p, {bool force = false}) {
    position = p;
    _refreshBattery();
    final body = {'lat': p.latitude, 'lng': p.longitude, 'heading': p.heading, 'speed': p.speed, 'accuracy': p.accuracy,
      if (_batteryLevel != null && _batteryLevel! >= 0) 'battery': _batteryLevel};
    if (rt.isConnected) {
      rt.emit('driver:location', body);
    } else if (force || DateTime.now().difference(_lastRestPing).inSeconds >= 5) {
      // нет сокета (плохая связь, iOS в фоне) — отправляем по HTTP
      _lastRestPing = DateTime.now();
      api.post('/driver/location', body).catchError((_) => null);
    }
    notifyListeners();
  }

  // ---------------------------------------------------------------- предложения и заказ

  Future<void> acceptOffer() async {
    final o = offer;
    if (o == null) return;
    try {
      final r = await api.post('/driver/orders/${o.orderId}/accept');
      final accepted = Order.fromJson(Map<String, dynamic>.from(r));
      if (accepted.chained && order != null && order!.id != accepted.id) {
        nextOrder = accepted;
      } else {
        order = accepted;
      }
    } finally {
      offer = null;
      notifyListeners();
    }
  }

  Future<void> declineOffer() async {
    final o = offer;
    offer = null;
    notifyListeners();
    if (o != null) await api.post('/driver/orders/${o.orderId}/decline').catchError((_) => null);
  }

  /// Истёк таймер на экране — сервер сам переведёт предложение в EXPIRED.
  void offerTimedOut() {
    offer = null;
    notifyListeners();
  }

  Future<void> action(String name, {String? reason}) async {
    final id = order!.id;
    dynamic r;
    try {
      r = await api.post('/driver/orders/$id/$name', reason == null ? null : {'reason': reason});
    } catch (e) {
      if (!Api.isNetworkError(e)) rethrow;
      // нет связи: действие запоминается и уйдёт на сервер автоматически
      pending.add({'orderId': id, 'action': name, 'reason': reason, 'at': DateTime.now().toIso8601String()});
      await _savePending();
      notice = t('Нет связи — действие отправится автоматически');
      notifyListeners();
      return;
    }
    if (name == 'cancel') {
      order = null;
    } else {
      final o = Order.fromJson(Map<String, dynamic>.from(r));
      if (o.status == OrderStatus.COMPLETED) {
        order = null;
        lastCompleted = o;
        refreshStats();
      } else {
        order = o;
      }
    }
    notifyListeners();
  }

  Future<void> rateClient(int rating) async {
    final o = lastCompleted;
    lastCompleted = null;
    notifyListeners();
    if (o != null && rating > 0) await api.post('/driver/orders/${o.id}/rate', {'rating': rating});
  }

  void closeSummary() {
    lastCompleted = null;
    notifyListeners();
  }

  // ---------------------------------------------------------------- финансы

  String _wdStatus(String s) => switch (s) {
        'PAID' => t('выплачено'),
        'PENDING' => t('ожидает оператора'),
        'PROCESSING' => t('в обработке'),
        'REJECTED' => t('отклонено'),
        _ => t('ошибка, сумма возвращена'),
      };

  Future<String> topupUrl(int amount, String provider) async =>
      (await api.post('/driver/topup', {'amount': amount, 'provider': provider}))['url'];

  Future<Map<String, dynamic>> withdrawAvailable() async => Map<String, dynamic>.from(await api.get('/driver/withdrawals/available'));

  Future<Map<String, dynamic>> withdraw(int amount, {String? card, bool useLast = false}) async {
    final r = Map<String, dynamic>.from(await api.post('/driver/withdrawals', {
      'amount': amount, if (card != null) 'card': card, if (useLast) 'useLast': true,
    }));
    await refreshStats();
    return r;
  }

  Future<String> telegramLink() async => (await api.post('/driver/telegram/link'))['url'];

  Future<void> logout() async {
    if (online) await goOffline().catchError((_) => null);
    rt.disconnect();
    await session.logout();
  }

  @override
  void dispose() {
    _retry?.cancel();
    _airTimer?.cancel();
    _stopTracking();
    for (final s in _subs) {
      s.cancel();
    }
    super.dispose();
  }
}
