// SuperTaxi Оператор — панель оператора в телефоне (Android).
// Вход — тот же логин и пароль, что в веб-панели (с кодом 2FA, если он включён).
// Адрес сервера вводится при входе: http://IP-компьютера:3000 для сервера в офисе или https://домен.
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:taxi_core/taxi_core.dart';

import 'op_state.dart';
import 'screens/login_screen.dart';
import 'screens/shell.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Lang.load();
  await UpdateService.initHeaders();
  final prefs = await SharedPreferences.getInstance();
  final saved = prefs.getString('server_url');
  if (saved != null && saved.isNotEmpty) AppConfig.apiUrl = saved;
  runApp(const OperatorRoot());
}

/// Корень: сервисы (сессия, API, сокет) создаются заново при смене адреса сервера.
class OperatorRoot extends StatefulWidget {
  const OperatorRoot({super.key});
  @override
  State<OperatorRoot> createState() => _OperatorRootState();
}

class _OperatorRootState extends State<OperatorRoot> {
  late Session _session;
  late Api _api;
  late Realtime _rt;
  late UpdateService _updates;
  @override
  void initState() {
    super.initState();
    _build();
  }

  void _build() {
    _session = Session('OPERATOR');
    _api = Api(_session);
    _rt = Realtime(_session);
    _updates = UpdateService(_api, _rt, 'operator');
    _session.load().then((_) => MapProviderConfig.load(_api));
  }

  /// Новый адрес сервера: сохраняем и пересоздаём подключения.
  Future<void> setServer(String url) async {
    final clean = url.trim().replaceAll(RegExp(r'/+$'), '');
    (await SharedPreferences.getInstance()).setString('server_url', clean);
    _rt.disconnect();
    AppConfig.apiUrl = clean;
    setState(_build);
  }

  @override
  Widget build(BuildContext context) => MultiProvider(
        providers: [
          ChangeNotifierProvider.value(value: _session),
          ChangeNotifierProvider.value(value: Lang.instance),
          ChangeNotifierProvider.value(value: _updates),
          Provider.value(value: _api),
          Provider.value(value: _rt),
          Provider<Future<void> Function(String)>.value(value: setServer),
        ],
        child: const OperatorApp(),
      );
}

class OperatorApp extends StatelessWidget {
  const OperatorApp({super.key});
  @override
  Widget build(BuildContext context) {
    final session = context.watch<Session>();
    context.watch<Lang>();
    return MaterialApp(
      title: 'SuperTaxi Оператор',
      debugShowCheckedModeBanner: false,
      theme: buildDriverTheme(),
      locale: Locale(Lang.code),
      supportedLocales: const [Locale('ru'), Locale('uz'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: !session.ready
          ? const Scaffold(body: Center(child: CircularProgressIndicator()))
          : !session.isLoggedIn
              ? const LoginScreen()
              : ChangeNotifierProvider(
                  key: ValueKey(session.accessToken == null),
                  create: (ctx) => OpState(ctx.read<Api>(), ctx.read<Realtime>(), ctx.read<Session>())..init(),
                  child: UpdateGate(service: context.read<UpdateService>(), child: const Shell()),
                ),
    );
  }
}
