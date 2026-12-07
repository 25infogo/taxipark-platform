import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import 'driver_state.dart';
import 'screens/home_screen.dart';
import 'screens/register_screen.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Lang.load();
  await UpdateService.initHeaders();
  await ServerConfig.load(); // адрес, выбранный в телефоне, важнее адреса из сборки
  final session = Session('DRIVER');
  await session.load();
  final api = Api(session);
  await MapProviderConfig.load(api); // Яндекс или Google — по переключателю «Карты» в панели
  final rt = Realtime(session);
  final updates = UpdateService(api, rt, 'driver');
  runApp(MultiProvider(
    providers: [
      ChangeNotifierProvider.value(value: session),
      ChangeNotifierProvider.value(value: Lang.instance),
      ChangeNotifierProvider.value(value: updates),
      Provider.value(value: api),
      Provider.value(value: rt),
    ],
    child: const DriverApp(),
  ));
}

class DriverApp extends StatelessWidget {
  const DriverApp({super.key});
  @override
  Widget build(BuildContext context) {
    final session = context.watch<Session>();
    context.watch<Lang>();
    return MaterialApp(
      title: t('SuperTaxi Водитель'),
      debugShowCheckedModeBanner: false,
      theme: buildDriverTheme(),
      locale: Locale(Lang.code),
      supportedLocales: const [Locale('ru'), Locale('uz'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: !session.ready
          ? const Scaffold(body: Center(child: CircularProgressIndicator()))
          : !session.isLoggedIn
              ? PhoneAuthScreen(title: t('Водителям'), subtitle: t('Войдите по номеру телефона, чтобы работать с таксопарком'), onDone: () {})
              : ChangeNotifierProvider(
                  key: ValueKey(session.isLoggedIn),
                  create: (ctx) {
                    final s = DriverState(ctx.read<Api>(), ctx.read<Realtime>(), ctx.read<Session>());
                    s.init().then((_) {
                      PushNotifications.init(ctx.read<Api>());
                    });
                    return s;
                  },
                  child: UpdateGate(service: context.read<UpdateService>(), child: const _Gate()),
                ),
    );
  }
}

/// Маршрутизация по состоянию анкеты.
class _Gate extends StatelessWidget {
  const _Gate();
  @override
  Widget build(BuildContext context) {
    final s = context.watch<DriverState>();
    // проверка обновлений запускается сразу — даже до входа и на экране анкеты
    context.read<UpdateService>().start();
    // на линии экран не гаснет — водитель видит карту и предложения
    s.online ? WakelockPlus.enable() : WakelockPlus.disable();
    if (s.loading && s.me == null) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    return switch (s.driverStatus) {
      'NONE' => const RegisterScreen(),
      'PENDING' => const PendingScreen(),
      'BLOCKED' => const PendingScreen(blocked: true),
      _ => const DriverHomeScreen(),
    };
  }
}
