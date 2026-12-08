// Скриншоты экранов приложения клиента для проверки дизайна (запускается в CI: workflow «Screenshots»).
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:taxipark_client/client_state.dart';
import 'package:taxipark_client/screens/home_screen.dart';
import 'package:taxipark_client/screens/trips_screen.dart';

import 'shot_helper.dart';

final errors = <String>[];

ClientState makeState({Map<String, dynamic> routes = const {}}) {
  final session = Session('CLIENT');
  final api = Api(session);
  fakeApi(api, routes);
  final s = ClientState(api, Realtime(session));
  s.me = {'id': 'c1', 'name': 'Дилноза', 'phone': '+998901112233', 'bonusBalance': 3500};
  s.pickup = const GeoPoint('Бухара, ул. Бахоуддина Накшбанда, 25', 39.7747, 64.4286);
  s.destination = const GeoPoint('Арк Бухары', 39.7777, 64.4108);
  s.estimate = Estimate.fromJson({
    'distanceM': 3400, 'durationS': 540, 'surge': 1,
    'tariffs': [
      {'tariffId': 't1', 'carClass': 'ECONOMY', 'name': 'Эконом', 'price': 12000, 'priceWithDiscount': 12000, 'discount': 0, 'etaMin': 3},
      {'tariffId': 't2', 'carClass': 'COMFORT', 'name': 'Комфорт', 'price': 16000, 'priceWithDiscount': 16000, 'discount': 0, 'etaMin': 5},
      {'tariffId': 't3', 'carClass': 'MINIVAN', 'name': 'Минивэн', 'price': 22000, 'priceWithDiscount': 22000, 'discount': 0, 'etaMin': 9},
    ],
  });
  s.selectedTariffId = 't1';
  return s;
}

Widget app(ClientState s) => MultiProvider(
      providers: [
        Provider<Api>.value(value: s.api),
        Provider<Realtime>.value(value: s.rt),
        ChangeNotifierProvider<ClientState>.value(value: s),
      ],
      child: MaterialApp(debugShowCheckedModeBanner: false, theme: withTestFont(buildTheme()), home: const HomeScreen()),
    );

Future<void> shot(WidgetTester tester, ClientState s, String name, {void Function()? after}) async {
  phone(tester);
  await tester.pumpWidget(app(s));
  await tester.pump(const Duration(milliseconds: 300));
  after?.call();
  for (var i = 0; i < 6; i++) { await tester.pump(const Duration(milliseconds: 200)); }
  await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/$name.png'));
  await tester.pumpWidget(const SizedBox());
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
    FlutterError.onError = (d) { errors.add(d.exceptionAsString()); debugPrint('LAYOUT: ${d.exceptionAsString().split('\n').first}'); };
  });
  tearDownAll(() => debugPrint('Ошибок вёрстки: ${errors.length}'));

  testWidgets('1 — заказ: адреса, «Выберите тариф», жёлтая кнопка, нижнее меню', (tester) async {
    await shot(tester, makeState(), 'client_1_order');
  });

  testWidgets('2 — UZ: та же форма на узбекском', (tester) async {
    Lang.code = 'uz';
    await shot(tester, makeState(), 'client_2_order_uz');
    Lang.code = 'ru';
  });

  testWidgets('3 — поездка: водитель добавил «Багаж», новая цена', (tester) async {
    final s = makeState();
    s.order = Order.fromJson({
      'id': 'o1', 'clientId': 'c1', 'driverId': 'd1', 'number': 7823, 'status': 'IN_PROGRESS', 'fromAddress': 'Бухара, ул. Бахоуддина Накшбанда, 25',
      'fromLat': 39.7747, 'fromLng': 64.4286, 'toAddress': 'Арк Бухары', 'toLat': 39.7777, 'toLng': 64.4108,
      'estimatedPrice': 12000, 'priceNow': 17000, 'paymentMethod': 'CASH', 'tariff': {'name': 'Эконом'},
      'startedAt': DateTime.now().subtract(const Duration(minutes: 4)).toUtc().toIso8601String(),
      'driver': {'id': 'd1', 'name': 'Азизбек', 'phone': '+998935554433', 'rating': 4.9,
        'car': {'brand': 'Chevrolet', 'model': 'Lacetti', 'color': 'Белый', 'plate': '80 A 123 BC'}},
    });
    s.priceNow = 17000;
    await shot(tester, s, 'client_3_trip_luggage', after: () {
      s.priceNotice = 'Водитель добавил «Багаж» +5 000 сум. Новая цена: 17 000 сум';
      s.notifyListeners(); // ignore: invalid_use_of_protected_member, invalid_use_of_visible_for_testing_member
    });
  });

  String ago(int min) => DateTime.now().subtract(Duration(minutes: min)).toUtc().toIso8601String();
  final tripRoutes = <String, dynamic>{
    '/orders/o1': {
      'id': 'o1', 'number': 7811, 'status': 'COMPLETED', 'clientId': 'c1', 'fromAddress': 'Бухара, ул. Навои, 12', 'entrance': '2',
      'toAddress': 'Когон, вокзал', 'createdAt': ago(80), 'startedAt': ago(70), 'completedAt': ago(52), 'actualDistanceM': 14300,
      'finalPrice': 26000, 'toPay': 23000, 'bonusUsed': 3000, 'discount': 0, 'tips': 0, 'paymentMethod': 'CASH', 'paymentStatus': 'NOT_REQUIRED',
      'tariff': {'name': 'Эконом'}, 'surcharges': [{'nameRu': 'Багаж', 'nameUz': 'Yuk', 'amount': 5000}],
      'driver': {'name': 'Шерзод Алиев', 'rating': 4.9, 'phone': null, 'car': {'color': 'Белый', 'brand': 'Chevrolet', 'model': 'Cobalt', 'plate': '80 A 123 BC'}},
      'clientRating': null,
    },
    '/orders': [
      {'id': 'o3', 'number': 7830, 'status': 'SCHEDULED', 'fromAddress': 'Бухара, ул. Навои, 12', 'toAddress': 'Аэропорт Бухара',
        'scheduledAt': DateTime.now().add(const Duration(hours: 20)).toUtc().toIso8601String(), 'createdAt': ago(5), 'estimatedPrice': 30000, 'tariff': 'Комфорт'},
      {'id': 'o1', 'number': 7811, 'status': 'COMPLETED', 'fromAddress': 'Бухара, ул. Навои, 12', 'toAddress': 'Когон, вокзал', 'createdAt': ago(80),
        'finalPrice': 26000, 'toPay': 23000, 'tariff': 'Эконом', 'driverName': 'Шерзод Алиев', 'car': 'Белый Chevrolet Cobalt', 'plate': '80 A 123 BC'},
      {'id': 'o2', 'number': 7790, 'status': 'CANCELLED', 'fromAddress': 'ТЦ Бухара', 'toAddress': 'Арк Бухары', 'createdAt': ago(60 * 26),
        'estimatedPrice': 14000, 'tariff': 'Эконом', 'cancelledBy': 'CLIENT'},
      {'id': 'o4', 'number': 7702, 'status': 'COMPLETED', 'fromAddress': 'Арк Бухары', 'toAddress': 'Бухара, ул. Навои, 12', 'createdAt': ago(60 * 50),
        'finalPrice': 12000, 'toPay': 12000, 'tariff': 'Эконом', 'driverName': 'Азиз Р.', 'car': 'Серый Chevrolet Lacetti', 'plate': '80 K 555 AA', 'clientRating': 5},
    ],
  };
  Future<void> screen(WidgetTester tester, ClientState s, Widget home, String name) async {
    phone(tester);
    await tester.pumpWidget(MultiProvider(
      providers: [Provider<Api>.value(value: s.api), Provider<Realtime>.value(value: s.rt), ChangeNotifierProvider<ClientState>.value(value: s)],
      child: MaterialApp(debugShowCheckedModeBanner: false, theme: withTestFont(buildTheme()), home: home),
    ));
    await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 300)));
    for (var i = 0; i < 6; i++) { await tester.pump(const Duration(milliseconds: 200)); }
    await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/$name.png'));
    await tester.pumpWidget(const SizedBox());
    debugDisableShadows = true;
  }

  testWidgets('6 — мои поездки', (tester) async {
    await screen(tester, makeState(routes: tripRoutes), const TripsScreen(), 'client_6_trips');
  });

  testWidgets('7 — карточка поездки', (tester) async {
    await screen(tester, makeState(routes: tripRoutes), const TripDetailsScreen(id: 'o1'), 'client_7_trip');
  });
}
