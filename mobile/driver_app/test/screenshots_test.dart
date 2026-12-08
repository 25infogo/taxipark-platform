// Скриншоты экранов приложения водителя для проверки дизайна (запускается в CI: workflow «Screenshots»).
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:taxipark_driver/driver_state.dart';
import 'package:taxipark_driver/screens/home_screen.dart';
import 'package:taxipark_driver/screens/radio_screen.dart';
import 'package:taxipark_driver/screens/trips_screen.dart';

import 'shot_helper.dart';

final errors = <String>[];

Future<DriverState> makeState({Map<String, dynamic> extra = const {}}) async {
  final session = Session('DRIVER');
  final api = Api(session);
  fakeApi(api, {
    ...extra,
    '/radio/messages': [
      {'id': 'r1', 'channel': 'DRIVER', 'fromUserId': 'staff', 'fromStaff': true, 'fromName': 'Диспетчер', 'durationMs': 4200,
        'createdAt': '2026-12-06T08:12:00Z'},
      {'id': 'r2', 'channel': 'DRIVER', 'fromUserId': 'u1', 'fromStaff': false, 'fromName': 'Азизбек Рахимов', 'fromCallsign': 'ST-104',
        'durationMs': 2600, 'createdAt': '2026-12-06T08:13:00Z'},
      {'id': 'r3', 'channel': 'DRIVER', 'fromUserId': 'staff', 'fromStaff': true, 'fromName': 'Диспетчер', 'durationMs': 7800,
        'createdAt': '2026-12-06T08:20:00Z'},
    ],
    '/surcharges': {
      'types': [
        {'id': 't1', 'code': 'luggage', 'nameRu': 'Багаж', 'nameUz': 'Yuk', 'amount': 5000, 'added': 's1'},
        {'id': 't2', 'code': 'child_seat', 'nameRu': 'Детское кресло', 'nameUz': 'Bolalar o‘rindig‘i', 'amount': 3000, 'added': null},
      ],
      'priceNow': 23000,
    },
  });
  final s = DriverState(api, Realtime(session), session);
  s.me = {
    'id': 'u1', 'name': 'Азизбек Рахимов', 'rating': 4.9,
    'driver': {'id': 'd1', 'status': 'APPROVED', 'callsign': 'ST-104'},
    'car': {'brand': 'Chevrolet', 'model': 'Lacetti', 'color': 'Белый', 'plate': '80 A 123 BC'},
  };
  s.stats = {'today': {'orders': 12, 'net': 248000, 'gross': 290000}, 'balance': 156000, 'acceptanceRate': 96, 'breakSince': null};
  s.loading = false;
  return s;
}

Widget app(DriverState s, {Widget home = const DriverHomeScreen()}) => MultiProvider(
      providers: [Provider<Api>.value(value: s.api), ChangeNotifierProvider<DriverState>.value(value: s)],
      child: MaterialApp(debugShowCheckedModeBanner: false, theme: withTestFont(buildDriverTheme()), home: home),
    );

Future<void> shot(WidgetTester tester, DriverState s, String name, {Widget home = const DriverHomeScreen()}) async {
  phone(tester);
  await tester.pumpWidget(app(s, home: home));
  await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 300)));
  for (var i = 0; i < 6; i++) { await tester.pump(const Duration(milliseconds: 200)); }
  await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/$name.png'));
  await tester.pumpWidget(const SizedBox()); // останавливаем таймеры экранов
  debugDisableShadows = true;
}

void main() {
  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    await loadRealFonts();
    fakeMap();
    mutePlugins();
  });
  setUp(() {
    // ошибки вёрстки (переполнение и т. п.) не прерывают съёмку, а печатаются в лог — их видно в CI
    FlutterError.onError = (d) { errors.add(d.exceptionAsString()); debugPrint('LAYOUT: ${d.exceptionAsString().split('\n').first}'); };
  });
  tearDownAll(() => debugPrint('Ошибок вёрстки: ${errors.length}'));

  testWidgets('1 — на линии: «Онлайн», показатели дня, нижнее меню', (tester) async {
    final s = await makeState();
    s.online = true;
    await shot(tester, s, 'driver_1_online');
  });

  testWidgets('2 — офлайн', (tester) async {
    final s = await makeState();
    await shot(tester, s, 'driver_2_offline');
  });

  testWidgets('3 — новый заказ: «Отменить (N сек)» и «Принять заказ»', (tester) async {
    final s = await makeState();
    s.online = true;
    s.offer = Offer.fromJson({
      'offerId': 'of1', 'expiresAt': DateTime.now().add(const Duration(seconds: 28)).toUtc().toIso8601String(), 'timeoutSec': 30,
      'order': {
        'id': 'o1', 'fromAddress': 'Бухара, ул. Навои, 12', 'toAddress': 'Когон, вокзал', 'tariff': 'Эконом', 'paymentMethod': 'CASH',
        'fromLat': 39.7747, 'fromLng': 64.4286, 'toLat': 39.7230, 'toLng': 64.5500, 'price': 18000,
        'pickupDistanceM': 1200, 'estDistanceM': 9400, 'clientRating': 4.8, 'comment': 'У входа в ТЦ',
      },
    });
    await shot(tester, s, 'driver_3_offer');
  });

  testWidgets('4 — активная поездка: пассажир, стоимость, «Багаж», «Завершить поездку»', (tester) async {
    final s = await makeState();
    s.online = true;
    s.order = Order.fromJson({
      'id': 'o1', 'clientId': 'c1', 'driverId': 'd1', 'number': 7823, 'status': 'IN_PROGRESS', 'fromAddress': 'Бухара, ул. Навои, 12', 'fromLat': 39.7747, 'fromLng': 64.4286,
      'toAddress': 'Когон, вокзал', 'toLat': 39.7230, 'toLng': 64.5500, 'estimatedPrice': 18000, 'priceNow': 23000,
      'paymentMethod': 'CASH', 'tariff': {'name': 'Эконом', 'freeWaitMin': 3, 'waitPerMin': 500},
      'startedAt': DateTime.now().subtract(const Duration(minutes: 7)).toUtc().toIso8601String(),
      'client': {'name': 'Шерзод', 'phone': '+998901234567', 'rating': 4.9},
    });
    await shot(tester, s, 'driver_4_trip');
  });

  testWidgets('5 — рация: диспетчер, «Удерживайте, чтобы сказать»', (tester) async {
    final s = await makeState();
    s.online = true;
    await shot(tester, s, 'driver_5_radio', home: const RadioScreen());
  });

  String ago(int min) => DateTime.now().subtract(Duration(minutes: min)).toUtc().toIso8601String();
  final tripRoutes = <String, dynamic>{
    '/driver/orders/summary': {'completed': 12, 'cancelled': 1, 'gross': 290000, 'commission': 34800, 'tips': 6000, 'net': 261200,
      'cash': 210000, 'cashless': 80000, 'distanceM': 86400},
    '/driver/orders': [
      {'id': 'o1', 'number': 7811, 'status': 'COMPLETED', 'fromAddress': 'Бухара, ул. Навои, 12', 'toAddress': 'Когон, вокзал', 'createdAt': ago(80),
        'completedAt': ago(52), 'finalPrice': 26000, 'commission': 3120, 'tips': 2000, 'earned': 24880, 'paymentMethod': 'CASH', 'distanceM': 14300, 'tariff': 'Эконом'},
      {'id': 'o2', 'number': 7809, 'status': 'COMPLETED', 'fromAddress': 'Арк Бухары', 'toAddress': 'ТЦ Бухара', 'createdAt': ago(140),
        'completedAt': ago(125), 'finalPrice': 12000, 'commission': 1440, 'earned': 10560, 'paymentMethod': 'PAYME', 'distanceM': 4100, 'tariff': 'Эконом'},
      {'id': 'o3', 'number': 7801, 'status': 'CANCELLED', 'fromAddress': 'Ляби-хауз', 'toAddress': 'Вокзал', 'createdAt': ago(200), 'cancelledBy': 'CLIENT'},
    ],
    '/orders/o1': {
      'id': 'o1', 'number': 7811, 'status': 'COMPLETED', 'fromAddress': 'Бухара, ул. Навои, 12', 'entrance': '2', 'toAddress': 'Когон, вокзал',
      'createdAt': ago(85), 'assignedAt': ago(84), 'startedAt': ago(70), 'completedAt': ago(52), 'actualDistanceM': 14300, 'finalPrice': 26000,
      'commission': 3120, 'tips': 2000, 'toPay': 26000, 'paymentMethod': 'CASH', 'tariff': {'name': 'Эконом'},
      'surcharges': [{'nameRu': 'Багаж', 'nameUz': 'Yuk', 'amount': 5000}],
      'client': {'name': 'Дилноза', 'rating': 4.9, 'phone': null}, 'clientRating': 5, 'driverRating': 5,
    },
  };

  testWidgets('6 — мои заказы: итоги дня и доход по поездкам', (tester) async {
    final s = await makeState(extra: tripRoutes);
    await shot(tester, s, 'driver_6_trips', home: const DriverTripsScreen());
  });

  testWidgets('7 — карточка заказа: из чего сложился доход', (tester) async {
    final s = await makeState(extra: tripRoutes);
    await shot(tester, s, 'driver_7_trip', home: const DriverTripDetailsScreen(id: 'o1'));
  });
}
