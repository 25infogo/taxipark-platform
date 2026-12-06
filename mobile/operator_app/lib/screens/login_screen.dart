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

  static bool _isLocal(String u) => RegExp(r'//(localhost|127\.0\.0\.1|10\.0\.2\.2)(:|/|$)').hasMatch(u);

  Future<void> _login() async {
    final url = _server.text.trim().replaceAll(RegExp(r'/+$'), '');
    if (!RegExp(r'^https?://[^\s/]+').hasMatch(url)) return showError(context, t('Адрес сервера: http://192.168.1.5:3000 или https://домен'));
    if (_isLocal(url)) {
      return showError(context, t('localhost — это сам телефон. Впишите IP компьютера с сервером, например http://192.168.1.5:3000'));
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
              decoration: InputDecoration(labelText: t('Адрес сервера'), hintText: 'http://192.168.1.5:3000', prefixIcon: const Icon(Icons.dns_outlined)),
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
            t('Сервер в офисе: телефон в той же Wi-Fi сети, адрес — IP компьютера с сервером (команда ipconfig) и порт 3000.'),
            style: const TextStyle(color: AppColors.muted, fontSize: 12.5),
          ),
        ]),
      ),
    );
  }
}
