// Вход оператора: адрес сервера, телефон и пароль из панели, затем код 2FA (если включён).
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _server = TextEditingController(text: AppConfig.apiUrl);
  final _phone = TextEditingController(text: '+998');
  final _password = TextEditingController();
  final _code = TextEditingController();
  String? _mfaToken;
  bool _busy = false;
  bool _hide = true;

  String? _finding;

  /// Поиск сервера в Wi-Fi сети (порты 3000 и 8080) — подставляет найденный адрес.
  Future<void> _find() async {
    setState(() => _finding = t('Ищу сервер в Wi-Fi сети…'));
    final url = await ServerConfig.discover(progress: (p) { if (mounted) setState(() => _finding = t('Ищу сервер: {p0}', {'p0': p})); });
    if (!mounted) return;
    setState(() => _finding = null);
    if (url == null) {
      showError(context, t('Сервер не найден. Телефон и компьютер должны быть в одной Wi-Fi сети, на компьютере запущен start-windows.bat. Впишите адрес вручную (ipconfig → IPv4).'));
    } else {
      _server.text = url;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(t('Сервер найден: {p0}', {'p0': url}))));
    }
  }

  Future<void> _login() async {
    final url = ServerConfig.normalize(_server.text);
    if (!RegExp(r'^https?://[^\s/]+').hasMatch(url)) return showError(context, t('Адрес сервера: https://supertaxiuz.uz или http://192.168.1.5:3000'));
    if (ServerConfig.isLocal(url)) {
      // localhost в телефоне — это сам телефон: ищем компьютер с сервером в сети
      await _find();
      if (ServerConfig.isLocal(ServerConfig.normalize(_server.text)) || !mounted) return;
      return _login();
    }
    setState(() => _busy = true);
    try {
      if (url != AppConfig.apiUrl) {
        // новый адрес — пересоздаём подключения и продолжаем вход уже с ними
        await context.read<Future<void> Function(String)>()(url);
        await WidgetsBinding.instance.endOfFrame;
        if (!mounted) return;
      }
      final api = context.read<Api>();
      final session = context.read<Session>();
      if (_mfaToken == null) {
        final r = Map<String, dynamic>.from(await api.post('/auth/login', {'phone': _phone.text.trim(), 'password': _password.text}));
        if (r['mfaRequired'] == true) {
          setState(() => _mfaToken = r['mfaToken'] as String);
          return;
        }
        await session.save(r['accessToken'], r['refreshToken']);
      } else {
        final r = Map<String, dynamic>.from(await api.post('/auth/login/totp', {'mfaToken': _mfaToken, 'code': _code.text.trim()}));
        await session.save(r['accessToken'], r['refreshToken']);
      }
    } catch (e) {
      if (mounted) showError(context, e);
      if (e is ApiException && e.status == 401 && _mfaToken != null && '$e'.contains('истекло')) setState(() => _mfaToken = null);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final mfa = _mfaToken != null;
    return Scaffold(
      body: SafeArea(
        child: ListView(padding: const EdgeInsets.fromLTRB(24, 40, 24, 24), children: [
          const Align(alignment: Alignment.centerLeft, child: BrandLogo(dark: true)),
          const SizedBox(height: 28),
          Text(t('Операторская'), style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          Text(t('Вход — логин и пароль, как в веб-панели оператора'), style: const TextStyle(color: AppColors.muted)),
          const SizedBox(height: 24),
          if (!mfa) ...[
            TextField(
              controller: _server,
              keyboardType: TextInputType.url,
              decoration: InputDecoration(
                labelText: t('Адрес сервера'),
                hintText: 'https://supertaxiuz.uz',
                prefixIcon: const Icon(Icons.dns_outlined),
                suffixIcon: IconButton(tooltip: t('Найти автоматически'), icon: const Icon(Icons.wifi_find), onPressed: _finding != null ? null : _find),
              ),
            ),
            if (_finding != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Row(children: [
                  const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
                  const SizedBox(width: 8),
                  Expanded(child: Text(_finding!, style: const TextStyle(color: AppColors.muted, fontSize: 12.5))),
                ]),
              ),
            const SizedBox(height: 12),
            TextField(
              controller: _phone,
              keyboardType: TextInputType.phone,
              decoration: InputDecoration(labelText: t('Телефон'), prefixIcon: const Icon(Icons.phone_outlined)),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _password,
              obscureText: _hide,
              onSubmitted: (_) => _login(),
              decoration: InputDecoration(
                labelText: t('Пароль'),
                prefixIcon: const Icon(Icons.lock_outline),
                suffixIcon: IconButton(icon: Icon(_hide ? Icons.visibility : Icons.visibility_off), onPressed: () => setState(() => _hide = !_hide)),
              ),
            ),
          ] else ...[
            Text(t('Код из приложения-аутентификатора'), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
            const SizedBox(height: 10),
            TextField(
              controller: _code,
              autofocus: true,
              keyboardType: TextInputType.number,
              maxLength: 6,
              onSubmitted: (_) => _login(),
              style: const TextStyle(fontSize: 26, letterSpacing: 8, fontWeight: FontWeight.w700),
              textAlign: TextAlign.center,
              decoration: const InputDecoration(hintText: '000000', counterText: ''),
            ),
            TextButton(onPressed: () => setState(() { _mfaToken = null; _code.clear(); }), child: Text(t('Назад'))),
          ],
          const SizedBox(height: 20),
          ElevatedButton(
            onPressed: _busy ? null : _login,
            child: _busy ? const SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 3)) : Text(mfa ? t('Подтвердить') : t('Войти')),
          ),
          const SizedBox(height: 18),
          Text(
            t('Сервер в офисе: телефон в той же Wi-Fi сети, адрес — IP компьютера с сервером (команда ipconfig) и порт 3000 или 8080. Кнопка с Wi-Fi найдёт сервер сама.'),
            style: const TextStyle(color: AppColors.muted, fontSize: 12.5),
          ),
        ]),
      ),
    );
  }
}
