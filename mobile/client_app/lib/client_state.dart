import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:taxi_core/taxi_core.dart';

/// Состояние клиентского приложения: оформление заказа и отслеживание активной поездки.
class ClientState extends ChangeNotifier {
  final Api api;
  final Realtime rt;
  ClientState(this.api, this.rt);

  Map<String, dynamic>? me;

  // ---- оформление заказа
  GeoPoint? pickup;
  bool pickupLoading = false;
  GeoPoint? destination;
  final List<GeoPoint> stops = [];
  Estimate? estimate;
  /// Причина, по которой цена не посчитана (вне зоны обслуживания, нет тарифа) — показывается над кнопкой заказа.
  String? estimateError;
  bool estimating = false;
  String? selectedTariffId;
  String paymentMethod = 'CASH';
  String? promoCode;
  bool useBonus = false;
  String? comment;
  String? entrance;
  DateTime? scheduledAt;
  RouteInfo? plannedRoute;
  String? passengerName, passengerPhone; // заказ для другого человека
  List<PaymentCard> cards = [];
  Set<String> favorites = {};

  // ---- активный заказ
  Order? order;
  int? priceNow; // цена с надбавками водителя (order:price_changed)
  String? priceNotice; // баннер «водитель добавил багаж»
  String? takePriceNotice() { final n = priceNotice; priceNotice = null; return n; }
  double? driverLat, driverLng, driverHeading;
  RouteInfo? driverRoute; // маршрут машины к клиенту
  int? driverEtaMin;

  final _subs = <StreamSubscription>[];
  Timer? _geoDebounce;
  int _estimateSeq = 0;

  Future<void> init() async {
    me = await api.me();
    rt.connect();
    await Future.wait([loadCards(), loadFavorites()]);
    _subs.add(rt.on('bonus:update').listen((_) async { me = await api.me(); notifyListeners(); }));
    _subs.add(rt.on('order:update').listen((d) => _onOrder(Order.fromJson(Map<String, dynamic>.from(d)))));
    // надбавка водителя (багаж и т. п.): клиент видит новую цену сразу, подтверждать не нужно
    _subs.add(rt.on('order:price_changed').listen((d) {
      final m = Map<String, dynamic>.from(d);
      if (order == null || m['orderId'] != order!.id) return;
      final sc = m['surcharge'] is Map ? Map<String, dynamic>.from(m['surcharge']) : const <String, dynamic>{};
      priceNow = (m['priceNow'] as num?)?.toInt();
      final name = (Lang.code == 'uz' ? sc['nameUz'] : sc['nameRu']) ?? t('Надбавка');
      priceNotice = m['reason'] == 'surcharge_removed'
          ? t('Надбавка «{p0}» снята. Новая цена: {p1}', {'p0': name, 'p1': sum(priceNow ?? 0)})
          : t('Водитель добавил «{p0}» +{p1}. Новая цена: {p2}', {'p0': name, 'p1': sum((sc['amount'] as num?)?.toInt() ?? 0), 'p2': sum(priceNow ?? 0)});
      notifyListeners();
    }));
    _subs.add(rt.on('driver:location').listen((d) => _onDriverLocation(Map<String, dynamic>.from(d))));
    // после переподключения сокета — синхронизируемся с сервером (могли пропустить события)
    rt.connected.addListener(() {
      if (rt.connected.value) refreshActive();
    });
    await refreshActive();
  }

  Future<void> refreshActive() async {
    final a = await api.get('/orders/active');
    if (a == null) {
      // показываем завершённый заказ, пока клиент не оценил его
      if (order != null && order!.status.isActive) {
        order = Order.fromJson(Map<String, dynamic>.from(await api.get('/orders/${order!.id}')));
      }
    } else {
      order = Order.fromJson(Map<String, dynamic>.from(a));
      if (order!.driver?.lat != null) {
        driverLat = order!.driver!.lat;
        driverLng = order!.driver!.lng;
      }
    }
    notifyListeners();
  }

  void _onOrder(Order o) {
    if (o.status == OrderStatus.SCHEDULED) return; // предзаказы показываются в истории, а не на карте
    // событие по другому заказу, пока текущий ещё не закрыт (например, пришло обновление старого) — игнорируем
    if (order != null && order!.id != o.id && order!.status.isActive && !o.status.isActive) return;
    if (order?.id != o.id) priceNow = null;
    if (o.priceNow != null) priceNow = o.priceNow;
    order = o;
    if (o.driver?.lat != null && driverLat == null) {
      driverLat = o.driver!.lat;
      driverLng = o.driver!.lng;
    }
    if (o.status == OrderStatus.ASSIGNED) _updateDriverRoute();
    notifyListeners();
  }

  void _onDriverLocation(Map<String, dynamic> d) {
    if (order == null || d['orderId'] != order!.id) return;
    driverLat = (d['lat'] as num).toDouble();
    driverLng = (d['lng'] as num).toDouble();
    driverHeading = (d['heading'] as num?)?.toDouble() ?? 0;
    notifyListeners();
    _updateDriverRoute();
  }

  DateTime _lastDriverRoute = DateTime(2000);

  /// Маршрут машины к точке подачи и время прибытия — не чаще раза в 20 секунд.
  Future<void> _updateDriverRoute() async {
    if (order?.status != OrderStatus.ASSIGNED || driverLat == null) return;
    if (DateTime.now().difference(_lastDriverRoute).inSeconds < 20) return;
    _lastDriverRoute = DateTime.now();
    final r = await MapService.drivingRoute([toPoint(driverLat!, driverLng!), toPoint(order!.fromLat, order!.fromLng)]);
    if (r != null) {
      driverRoute = r;
      driverEtaMin = (r.durationS / 60).ceil().clamp(1, 999);
      notifyListeners();
    }
  }

  Future<void> loadCards() async {
    cards = ((await api.get('/cards')) as List).map((e) => PaymentCard.fromJson(Map<String, dynamic>.from(e))).toList();
    if (paymentMethod == 'CARD' && cards.isEmpty) paymentMethod = 'CASH';
    notifyListeners();
  }

  Future<void> loadFavorites() async {
    favorites = ((await api.get('/me/favorites')) as List).map((e) => e['driverId'] as String).toSet();
  }

  Future<void> toggleFavorite(String driverId) async {
    if (favorites.contains(driverId)) {
      await api.delete('/me/favorites/$driverId');
      favorites.remove(driverId);
    } else {
      await api.post('/me/favorites/$driverId');
      favorites.add(driverId);
    }
    notifyListeners();
  }

  void setPassenger(String? name, String? phone) {
    passengerName = (name?.isEmpty ?? true) ? null : name;
    passengerPhone = (phone?.isEmpty ?? true) ? null : phone;
    notifyListeners();
  }

  /// SOS: тревога диспетчеру с координатами машины. Возвращает номера экстренных служб.
  Future<void> sos() async => api.post('/orders/${order!.id}/sos', {
        if (driverLat != null) 'lat': driverLat,
        if (driverLng != null) 'lng': driverLng,
      });

  String? get shareUrl => order?.shareToken == null ? null : '${AppConfig.apiUrl}/t/${order!.shareToken}';

  /// Повторить поездку из истории: те же точки и тариф.
  Future<void> repeat(String orderId) async {
    final o = Order.fromJson(Map<String, dynamic>.from(await api.get('/orders/$orderId')));
    pickup = GeoPoint(o.fromAddress, o.fromLat, o.fromLng);
    destination = o.toLat != null ? GeoPoint(o.toAddress ?? '', o.toLat!, o.toLng!) : null;
    stops.clear();
    notifyListeners();
    await refreshEstimate();
  }

  // ---------------------------------------------------------------- выбор точек

  /// Центр карты сдвинулся — определяем адрес подачи (с задержкой, пока карта движется).
  void onMapCenter(double lat, double lng) {
    if (order != null && order!.status.isActive) return;
    pickupLoading = true;
    notifyListeners();
    _geoDebounce?.cancel();
    _geoDebounce = Timer(const Duration(milliseconds: 500), () async {
      final addr = await MapService.addressAt(lat, lng);
      pickup = GeoPoint(addr ?? t('Точка на карте'), lat, lng);
      pickupLoading = false;
      notifyListeners();
      if (destination != null) refreshEstimate();
    });
  }

  void setPickup(GeoPoint p) {
    pickup = p;
    notifyListeners();
    refreshEstimate();
  }

  void setDestination(GeoPoint? p) {
    destination = p;
    notifyListeners();
    refreshEstimate();
  }

  void addStop(GeoPoint p) {
    if (stops.length >= 3) return;
    stops.add(p);
    refreshEstimate();
  }

  void removeStop(int i) {
    stops.removeAt(i);
    refreshEstimate();
  }

  /// Цену и расстояние считает сервер (SuperTaxi, Принцип III); маршрут на устройстве — только для линии на карте.
  Future<void> refreshEstimate() async {
    if (pickup == null) return;
    final seq = ++_estimateSeq;
    estimating = true;
    notifyListeners();
    try {
      RouteInfo? route;
      if (destination != null) {
        route = await MapService.drivingRoute([
          toPoint(pickup!.lat, pickup!.lng),
          ...stops.map((s) => toPoint(s.lat, s.lng)),
          toPoint(destination!.lat, destination!.lng),
        ]);
      }
      final r = await api.post('/orders/estimate', {
        'from': pickup!.toJson(),
        if (destination != null) 'to': destination!.toJson(),
        if (stops.isNotEmpty) 'stops': stops.map((s) => s.toJson()).toList(),
        if (promoCode != null) 'promoCode': promoCode,
      });
      if (seq != _estimateSeq) return; // пришёл ответ на устаревший запрос
      plannedRoute = route;
      estimateError = null;
      estimate = Estimate.fromJson(Map<String, dynamic>.from(r));
      if (selectedTariffId == null || !estimate!.tariffs.any((t) => t.tariffId == selectedTariffId)) {
        selectedTariffId = estimate!.tariffs.firstOrNull?.tariffId;
      }
    } on ApiException catch (e) {
      // 422: адрес вне зоны обслуживания или для точки нет тарифа — показать причину, заказ недоступен
      if (seq == _estimateSeq) {
        estimate = null;
        estimateError = e.message;
      }
    } finally {
      if (seq == _estimateSeq) {
        estimating = false;
        notifyListeners();
      }
    }
  }

  TariffQuote? get selectedQuote => estimate?.tariffs.where((t) => t.tariffId == selectedTariffId).firstOrNull;

  void selectTariff(String id) {
    selectedTariffId = id;
    notifyListeners();
  }

  void setPayment(String m) {
    paymentMethod = m;
    notifyListeners();
  }

  Future<void> applyPromo(String? code) async {
    if (code != null && code.isNotEmpty && selectedQuote != null) {
      await api.post('/promo/check', {'code': code, 'price': selectedQuote!.price}); // бросит ошибку, если промокод не подходит
    }
    promoCode = (code?.isEmpty ?? true) ? null : code!.toUpperCase();
    await refreshEstimate();
  }

  void setOptions({String? comment, String? entrance, bool? useBonus, DateTime? scheduledAt, bool clearSchedule = false}) {
    if (comment != null) this.comment = comment;
    if (entrance != null) this.entrance = entrance;
    if (useBonus != null) this.useBonus = useBonus;
    if (scheduledAt != null) this.scheduledAt = scheduledAt;
    if (clearSchedule) this.scheduledAt = null;
    notifyListeners();
  }

  // ---------------------------------------------------------------- действия с заказом

  Future<void> createOrder() async {
    if (pickup == null || selectedTariffId == null) throw ApiException(400, t('Укажите точку подачи'));
    final r = await api.post('/orders', {
      'from': pickup!.toJson(),
      if (destination != null) 'to': destination!.toJson(),
      if (stops.isNotEmpty) 'stops': stops.map((s) => s.toJson()).toList(),
      if (plannedRoute != null) 'distanceM': plannedRoute!.distanceM,
      if (plannedRoute != null) 'durationS': plannedRoute!.durationS,
      'tariffId': selectedTariffId,
      'paymentMethod': paymentMethod,
      if (promoCode != null) 'promoCode': promoCode,
      'useBonus': useBonus,
      if (comment?.isNotEmpty ?? false) 'comment': comment,
      if (entrance?.isNotEmpty ?? false) 'entrance': entrance,
      if (scheduledAt != null) 'scheduledAt': scheduledAt!.toUtc().toIso8601String(),
      if (passengerPhone != null) 'passengerPhone': passengerPhone,
      if (passengerName != null) 'passengerName': passengerName,
    });
    final o = Order.fromJson(Map<String, dynamic>.from(r));
    if (o.status == OrderStatus.SCHEDULED) {
      scheduledAt = null; // предзаказ оформлен — карта возвращается к выбору новой поездки
    } else {
      order = o;
      driverLat = driverLng = null;
      driverRoute = null;
    }
    notifyListeners();
  }

  Future<void> cancel(String? reason) async {
    final r = await api.post('/orders/${order!.id}/cancel', {if (reason != null) 'reason': reason});
    order = Order.fromJson(Map<String, dynamic>.from(r));
    notifyListeners();
  }

  /// Повторить поиск после NO_DRIVERS с теми же параметрами.
  Future<void> retry() async {
    final o = order!;
    order = null;
    pickup = GeoPoint(o.fromAddress, o.fromLat, o.fromLng);
    if (o.toLat != null) destination = GeoPoint(o.toAddress ?? '', o.toLat!, o.toLng!);
    await createOrder();
  }

  Future<String> paymentUrl(String provider) async {
    final r = await api.post('/orders/${order!.id}/pay', {'provider': provider});
    return r['url'];
  }

  Future<void> rate(int rating, String? review, int tips) async {
    await api.post('/orders/${order!.id}/rate', {
      'rating': rating, if (review != null && review.isNotEmpty) 'review': review, if (tips > 0) 'tips': tips,
    });
    order = Order.fromJson(Map<String, dynamic>.from(await api.get('/orders/${order!.id}')));
    notifyListeners();
  }

  /// Закрыть экран итогов и вернуться к новой поездке.
  void dismissOrder() {
    order = null;
    destination = null;
    stops.clear();
    promoCode = null;
    comment = null;
    passengerName = passengerPhone = null;
    driverLat = driverLng = null;
    driverRoute = null;
    plannedRoute = null;
    notifyListeners();
    refreshEstimate();
  }

  @override
  void dispose() {
    for (final s in _subs) {
      s.cancel();
    }
    super.dispose();
  }
}
