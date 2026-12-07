import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import 'client_state.dart';
import 'screens/home_screen.dart';

// Ключ Yandex MapKit задаётся в нативной части:
//   Android: android/app/src/main/kotlin/.../MainApplication.kt → MapKitFactory.setApiKey(...)
//   iOS:     ios/Runner/AppDelegate.swift → YMKMapKit.setApiKey(...)
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Lang.load();
  await UpdateService.initHeaders();
  await ServerConfig.load(); // адрес, выбранный в телефоне, важнее адреса из сборки
  final session = Session('CLIENT');
  await session.load();
  final api = Api(session);
  await MapProviderConfig.load(api); // Яндекс или Google — по переключателю «Карты» в панели
  final rt = Realtime(session);
  final updates = UpdateService(api, rt, 'client');
  runApp(MultiProvider(
    providers: [
      ChangeNotifierProvider.value(value: session),
      ChangeNotifierProvider.value(value: Lang.instance),
      ChangeNotifierProvider.value(value: updates),
      Provider.value(value: api),
      Provider.value(value: rt),
    ],
    child: const ClientApp(),
  ));
}

class ClientApp extends StatelessWidget {
  const ClientApp({super.key});
  @override
  Widget build(BuildContext context) {
    final session = context.watch<Session>();
    context.watch<Lang>(); // перестроить интерфейс при смене языка
    return MaterialApp(
      title: 'SuperTaxi',
      debugShowCheckedModeBanner: false,
      theme: buildTheme(),
      locale: Locale(Lang.code),
      supportedLocales: const [Locale('ru'), Locale('uz'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: !session.ready
          ? const Scaffold(body: Center(child: CircularProgressIndicator()))
          : session.isLoggedIn
              ? ChangeNotifierProvider(
                  // новое состояние при каждом входе в аккаунт
                  key: ValueKey(session.isLoggedIn),
                  create: (ctx) {
                    final s = ClientState(ctx.read<Api>(), ctx.read<Realtime>());
                    s.init().then((_) {
                      PushNotifications.init(ctx.read<Api>());
                      ctx.read<UpdateService>().start();
                    });
                    return s;
                  },
                  child: UpdateGate(service: context.read<UpdateService>(), child: const HomeScreen()),
                )
              : PhoneAuthScreen(
                  title: t('Вход'),
                  subtitle: t('Введите номер телефона — пришлём код в SMS'),
                  askReferral: true,
                  onDone: () {},
                ),
    );
  }
}
