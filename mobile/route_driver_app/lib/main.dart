import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import 'route_state.dart';
import 'screens/home_screen.dart';
import 'screens/register_screen.dart';

/// «SuperTaxi Маршрут» — отдельное приложение водителя для межгорода (Ташкент ↔ Бухара и др.) и городских линий.
/// Вход, сервер, обновления и карты — общие с приложением такси (пакет taxi_core).
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Lang.load();
  await UpdateService.initHeaders();
  await ServerConfig.load(); // адрес, выбранный в телефоне, важнее адреса из сборки
  final session = Session('DRIVER');
  await session.load();
  final api = Api(session);
  await MapProviderConfig.load(api);
  final rt = Realtime(session);
  final updates = UpdateService(api, rt, 'route'); // свой канал релизов: app=route
  runApp(MultiProvider(
    providers: [
      ChangeNotifierProvider.value(value: session),
      ChangeNotifierProvider.value(value: Lang.instance),
      ChangeNotifierProvider.value(value: updates),
      Provider.value(value: api),
      Provider.value(value: rt),
    ],
    child: const RouteApp(),
  ));
}

class RouteApp extends StatelessWidget {
  const RouteApp({super.key});
  @override
  Widget build(BuildContext context) {
    final session = context.watch<Session>();
    context.watch<Lang>();
    return MaterialApp(
      title: t('SuperTaxi Маршрут'),
      debugShowCheckedModeBanner: false,
      theme: buildTheme(),
      locale: Locale(Lang.code),
      supportedLocales: const [Locale('ru'), Locale('uz'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: !session.ready
          ? const Scaffold(body: Center(child: CircularProgressIndicator()))
          : !session.isLoggedIn
              ? PhoneAuthScreen(title: t('Межгород и линии'), subtitle: t('Войдите по номеру телефона, чтобы возить пассажиров по направлениям и линиям'), onDone: () {})
              : ChangeNotifierProvider(
                  key: ValueKey(session.isLoggedIn),
                  create: (ctx) {
                    final s = RouteState(ctx.read<Api>(), ctx.read<Realtime>(), ctx.read<Session>());
                    s.init().then((_) => PushNotifications.init(ctx.read<Api>()));
                    return s;
                  },
                  child: UpdateGate(service: context.read<UpdateService>(), child: const _Gate()),
                ),
    );
  }
}

class _Gate extends StatelessWidget {
  const _Gate();
  @override
  Widget build(BuildContext context) {
    final s = context.watch<RouteState>();
    context.read<UpdateService>().start();
    // на линии и в рейсе экран не гаснет
    (s.line != null || s.hasActiveTrip) ? WakelockPlus.enable() : WakelockPlus.disable();
    if (s.loading && s.me == null) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    return switch (s.driverStatus) {
      'NONE' => const RouteRegisterScreen(),
      'PENDING' => const PendingScreen(),
      'BLOCKED' => const PendingScreen(blocked: true),
      _ => const RouteHomeScreen(),
    };
  }
}
