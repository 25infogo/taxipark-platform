// Скриншоты приложения оператора (CI: workflow «Screenshots»): главная, заказы, карточка с назначением, рация.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:taxipark_operator/op_state.dart';
import 'package:taxipark_operator/screens/clients_screen.dart';
import 'package:taxipark_operator/screens/login_screen.dart';
import 'package:taxipark_operator/screens/new_order_screen.dart';
import 'package:taxipark_operator/screens/order_sheet.dart';
import 'package:taxipark_operator/screens/shell.dart';

import 'shot_helper.dart';

final now = DateTime.now().toUtc();
String ago(int min) => now.subtract(Duration(minutes: min)).toIso8601String();

final drivers = [
  {'id': 'd1', 'callsign': 'ST-101', 'name': 'Шерзод А.', 'phone': '+998901110101', 'car': {'brand': 'Chevrolet', 'model': 'Cobalt', 'plate': '80 A 123 AB'}},
  {'id': 'd2', 'callsign': 'ST-102', 'name': 'Илхом К.', 'phone': '+998901110102', 'car': {'brand': 'Hyundai', 'model': 'Accent', 'plate': '80 B 456 AB'}},
  {'id': 'd3', 'callsign': 'ST-104', 'name': 'Азизбек Р.', 'phone': '+998901110104', 'car': {'brand': 'Chevrolet', 'model': 'Lacetti', 'plate': '80 C 789 AB'}},
  {'id': 'd4', 'callsign': 'ST-107', 'name': 'Даврон М.', 'phone': '+998901110107', 'car': {'brand': 'Chevrolet', 'model': 'Onix', 'plate': '80 D 234 AB'}},
  {'id': 'd5', 'callsign': 'ST-109', 'name': 'Алишер Т.', 'phone': '+998901110109', 'car': {'brand': 'Chevrolet', 'model': 'Cobalt', 'plate': '80 E 345 AB'}},
];
final online = [
  {'driverId': 'd1', 'lat': 39.7760, 'lng': 64.4300, 'busy': false, 'battery': 100},
  {'driverId': 'd2', 'lat': 39.7700, 'lng': 64.4200, 'busy': true, 'order': 'o2', 'orderNumber': 7822, 'orderStatus': 'ASSIGNED', 'remainM': 900, 'etaMin': 2},
  {'driverId': 'd3', 'lat': 39.7650, 'lng': 64.4400, 'busy': true, 'order': 'o1', 'orderNumber': 7823, 'orderStatus': 'IN_PROGRESS', 'remainM': 1200, 'etaMin': 3},
  {'driverId': 'd4', 'lat': 39.7800, 'lng': 64.4250, 'busy': false, 'battery': 95},
  {'driverId': 'd5', 'lat': 39.7720, 'lng': 64.4350, 'busy': false, 'breakSince': now.subtract(const Duration(minutes: 15)).millisecondsSinceEpoch},
];
Map<String, dynamic> order(String id, int n, String st, String from, String to, int price, String phone, {String? driver, int min = 3}) => {
      'id': id, 'number': n, 'status': st, 'fromAddress': from, 'toAddress': to, 'fromLat': 39.7747, 'fromLng': 64.4286,
      'estimatedPrice': price, 'clientPhone': phone, 'clientName': 'Клиент', 'tariff': 'Эконом', 'paymentMethod': 'CASH',
      'driverId': driver, 'createdAt': ago(min),
    };
final orders = [
  order('o0', 7824, 'SEARCHING', 'Бухара, ул. Навои, 12', 'Когон, вокзал', 18000, '+998 90 123 45 67', min: 4),
  order('o5', 7825, 'NO_DRIVERS', 'Аэропорт BHK', 'Бухара, гостиница', 32000, '+998 97 222 11 33', min: 6),
  order('o1', 7823, 'IN_PROGRESS', 'Центр, ТЦ Бухара', 'ул. Ибн Сино, 45', 12000, '+998 93 765 43 21', driver: 'd3'),
  order('o2', 7822, 'ASSIGNED', 'Р-н Арк, мечеть', 'Караулбазар', 45000, '+998 94 555 66 77', driver: 'd2'),
];

OpState makeState() {
  final session = Session('OPERATOR');
  final api = Api(session);
  fakeApi(api, {
    '/admin/dashboard': {
      'active': {'searching': 2, 'inWork': 2}, 'drivers': {'approved': 47},
      'today': {'clients': 186, 'total': 214, 'completed': 142, 'inProgress': 32, 'cancelled': 12, 'noDrivers': 3, 'commission': 372000,
        'revenue': 4658000, 'avgCheck': 24980, 'avgPickupMin': 4.3, 'avgTripKm': 8.7},
      'growth': {'orders': 20, 'clients': 14}, 'rating30d': 4.8,
    },
    '/admin/clients/lookup': {
      'client': {'id': 'c1', 'name': 'Дилноза', 'role': 'CLIENT', 'blocked': false, 'rating': 4.9, 'orders': 23, 'card': null,
        'operatorNote': 'Подъезд со двора, звонить на этот номер'},
      'active': [{'id': 'o0', 'number': 7824, 'status': 'SEARCHING', 'fromAddress': 'Бухара, ул. Навои, 12'}],
      'recent': [{'address': 'Бухара, ул. Навои, 12', 'lat': 39.77, 'lng': 64.42, 'n': 9}],
    },
    '/admin/clients/c1': {
      'id': 'c1', 'phone': '+998901234567', 'name': 'Дилноза', 'rating': 4.9, 'ratingCount': 21, 'bonusBalance': 6200, 'blocked': false,
      'operatorNote': 'Подъезд со двора, звонить на этот номер', 'createdAt': ago(60 * 24 * 90),
      'stats': {'total': 23, 'completed': 20, 'cancelledByClient': 1, 'cancelledOther': 2, 'spent': 412000, 'avgCheck': 20600, 'byOperator': 7},
      'addresses': [
        {'address': 'Бухара, ул. Навои, 12', 'n': 9}, {'address': 'Когон, вокзал', 'n': 5}, {'address': 'ТЦ Бухара', 'n': 3},
      ],
      'orders': [
        {'id': 'h1', 'number': 7811, 'status': 'COMPLETED', 'createdAt': ago(60 * 26), 'fromAddress': 'Бухара, ул. Навои, 12', 'toAddress': 'Когон, вокзал', 'price': 21000},
        {'id': 'h2', 'number': 7790, 'status': 'CANCELLED', 'createdAt': ago(60 * 50), 'fromAddress': 'ТЦ Бухара', 'toAddress': 'Бухара, ул. Навои, 12', 'price': 14000},
      ],
      'bonus': [], 'cards': [],
    },
    '/tariffs': [
      {'id': 't1', 'name': 'Эконом'}, {'id': 't2', 'name': 'Комфорт'}, {'id': 't3', 'name': 'Бизнес'},
    ],
    '/admin/orders': [
      {...order('h1', 7811, 'COMPLETED', 'Бухара, ул. Навои, 12', 'Когон, вокзал', 21000, '+998 90 123 45 67', driver: 'd1', min: 60 * 26),
        'driverCallsign': 'ST-101', 'driverName': 'Шерзод А.'},
      {...order('h2', 7790, 'CANCELLED', 'ТЦ Бухара', 'ул. Навои, 12', 14000, '+998 90 123 45 67', min: 60 * 50)},
    ],
    '/radio/messages': [
      {'id': 'r1', 'channel': 'ALL', 'fromUserId': 'op', 'fromStaff': true, 'fromName': 'Диспетчер', 'durationMs': 5200, 'createdAt': ago(20)},
      {'id': 'r2', 'channel': 'ALL', 'fromUserId': 'x', 'fromStaff': false, 'fromName': 'Шерзод А.', 'fromCallsign': 'ST-101', 'durationMs': 2300, 'createdAt': ago(18)},
      {'id': 'r3', 'channel': 'ALL', 'fromUserId': 'op', 'fromStaff': true, 'fromName': 'Диспетчер', 'durationMs': 7400, 'createdAt': ago(2)},
    ],
  });
  final s = OpState(api, Realtime(session), session);
  s.me = {'id': 'op', 'name': 'Макс', 'phone': '+998900000000'};
  s.drivers = [for (final d in drivers) Map<String, dynamic>.from(d)];
  s.online = {for (final p in online) p['driverId'] as String: Map<String, dynamic>.from(p)};
  s.orders = [for (final o in orders) Map<String, dynamic>.from(o)];
  s.waiting = [
    {'orderId': 'o5', 'number': 7825, 'fromAddress': 'Аэропорт BHK', 'waitingSec': 380, 'autoCancelAt': now.add(const Duration(minutes: 7, seconds: 12)).toIso8601String(),
      '_at': DateTime.now().millisecondsSinceEpoch},
  ];
  s.loading = false;
  return s;
}

Future<void> loadDash(OpState s) async => s.dash = Map<String, dynamic>.from(await s.api.get('/admin/dashboard'));

Widget app(OpState s, Widget home) => MultiProvider(
      providers: [
        ChangeNotifierProvider<Session>.value(value: s.session),
        Provider<Api>.value(value: s.api),
        Provider<Realtime>.value(value: s.rt),
        ChangeNotifierProvider<UpdateService>.value(value: UpdateService(s.api, s.rt, 'operator')),
        Provider<Future<void> Function(String)>.value(value: (_) async {}),
        ChangeNotifierProvider<OpState>.value(value: s),
      ],
      child: MaterialApp(debugShowCheckedModeBanner: false, theme: withTestFont(buildDriverTheme()), home: home),
    );

Future<void> shot(WidgetTester tester, OpState s, Widget home, String name, {Future<void> Function()? then}) async {
  phone(tester);
  await tester.pumpWidget(app(s, home));
  await tester.pump(const Duration(milliseconds: 300));
  if (then != null) await then();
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

  testWidgets('1 — вход', (tester) async {
    final s = makeState();
    await shot(tester, s, const LoginScreen(), 'operator_1_login');
  });

  testWidgets('2 — главная', (tester) async {
    final s = makeState();
    await tester.runAsync(() => loadDash(s));
    await shot(tester, s, const Shell(), 'operator_2_dashboard');
  });

  testWidgets('3 — заказы', (tester) async {
    final s = makeState();
    await tester.runAsync(() => loadDash(s));
    await shot(tester, s, const Shell(initialTab: 2), 'operator_3_orders');
  });

  testWidgets('4 — назначить водителя', (tester) async {
    final s = makeState();
    await tester.runAsync(() => loadDash(s));
    await shot(tester, s, const Shell(initialTab: 2), 'operator_4_assign', then: () async {
      final ctx = tester.element(find.byType(Shell));
      showOrderSheet(ctx, s.orders.first);
      await tester.pump(const Duration(milliseconds: 500));
    });
  });

  testWidgets('5 — карта', (tester) async {
    final s = makeState();
    await tester.runAsync(() => loadDash(s));
    await shot(tester, s, const Shell(initialTab: 1), 'operator_5_map');
  });

  testWidgets('6 — рация', (tester) async {
    final s = makeState();
    await tester.runAsync(() => loadDash(s));
    await shot(tester, s, const Shell(initialTab: 3), 'operator_6_radio', then: () async {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 300)));
    });
  });

  testWidgets('7 — новый заказ', (tester) async {
    final s = makeState();
    await shot(tester, s, ChangeNotifierProvider.value(value: s, child: const NewOrderScreen(phone: '+998901234567')), 'operator_7_new_order', then: () async {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 300)));
    });
  });

  testWidgets('8 — карточка клиента', (tester) async {
    final s = makeState();
    await shot(tester, s, const ClientCardScreen(id: 'c1'), 'operator_8_client', then: () async {
      await tester.runAsync(() => Future.delayed(const Duration(milliseconds: 300)));
    });
  });
}
