// Общие экраны: вход по номеру телефона и чат по заказу.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mask_text_input_formatter/mask_text_input_formatter.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api.dart';
import 'config.dart';
import 'server.dart';
import 'models.dart';
import 'theme.dart';
import 'i18n.dart';

/// Вход по SMS-коду. Номер в формате +998 XX XXX XX XX.
class PhoneAuthScreen extends StatefulWidget {
  final String title;
  final String subtitle;
  final bool askReferral;
  final VoidCallback onDone;
  const PhoneAuthScreen({super.key, required this.title, required this.subtitle, required this.onDone, this.askReferral = false});
  @override
  State<PhoneAuthScreen> createState() => _PhoneAuthScreenState();
}

class _PhoneAuthScreenState extends State<PhoneAuthScreen> with WidgetsBindingObserver {
  final _mask = MaskTextInputFormatter(mask: '## ### ## ##', filter: {'#': RegExp(r'\d')});
  final _phoneCtrl = TextEditingController();
  final _codeCtrl = TextEditingController();
  final _refCtrl = TextEditingController();
  bool _codeSent = false;
  int _resendIn = 0;
  Timer? _timer;

  String get _phone => '+998${_mask.getUnmaskedText()}';

  // ---- вход через Telegram: бот подтверждает номер, код из SMS не нужен
  Map<String, dynamic>? _tg; // loginId, secret, url
  Timer? _tgPoll;
  bool _tgChecking = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _autoServer();
  }

  /// Сервер по сохранённому адресу не отвечает (сменился IP компьютера, адрес из сборки не тот) —
  /// тихо ищем сервер в Wi-Fi сети и переключаемся на найденный.
  Future<void> _autoServer() async {
    if (await ServerConfig.check(AppConfig.apiUrl)) return;
    final url = await ServerConfig.discover();
    if (url == null || !mounted) return;
    await ServerConfig.apply(url, api: context.read<Api>());
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(t('Сервер найден: {p0}', {'p0': url})), behavior: SnackBarBehavior.floating));
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    _tgPoll?.cancel();
    super.dispose();
  }

  /// Вернулись из Telegram — сразу проверяем, не дожидаясь таймера.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _tg != null) _tgCheck();
  }

  Future<void> _tgStart() async {
    final r = await context.read<Api>().telegramStart();
    setState(() => _tg = r);
    await _tgOpen();
    _tgPoll?.cancel();
    _tgPoll = Timer.periodic(const Duration(seconds: 2), (_) => _tgCheck());
  }

  Future<void> _tgOpen() async {
    final url = Uri.parse(_tg!['url']);
    // приложение Telegram, если установлено; иначе браузер (t.me откроет Telegram Web)
    if (!await launchUrl(url, mode: LaunchMode.externalNonBrowserApplication)) {
      await launchUrl(url, mode: LaunchMode.externalApplication);
    }
  }

  Future<void> _tgCheck() async {
    if (_tg == null || _tgChecking) return;
    _tgChecking = true;
    try {
      final done = await context.read<Api>().telegramCheck(_tg!['loginId'], _tg!['secret'], referralCode: _refCtrl.text.trim());
      if (done) {
        _tgPoll?.cancel();
        _tg = null;
        widget.onDone();
      }
    } on ApiException catch (e) {
      _tgPoll?.cancel();
      if (mounted) { setState(() => _tg = null); showError(context, e); }
    } catch (_) {
      // нет сети — попробуем на следующем тике
    } finally {
      _tgChecking = false;
    }
  }

  void _tgCancel() { _tgPoll?.cancel(); setState(() => _tg = null); }

  Future<void> _send() async {
    if (_mask.getUnmaskedText().length != 9) throw ApiException(400, t('Введите номер полностью'));
    final r = await context.read<Api>().requestOtp(_phone);
    setState(() {
      _codeSent = true;
      _resendIn = 60;
      if (r['devCode'] != null) _codeCtrl.text = r['devCode']; // только в режиме разработки
    });
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (_resendIn <= 1) t.cancel();
      if (mounted) setState(() => _resendIn--);
    });
  }

  Future<void> _verify() async {
    await context.read<Api>().verifyOtp(_phone, _codeCtrl.text.trim(), referralCode: _refCtrl.text.trim());
    widget.onDone();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        leading: _codeSent ? IconButton(icon: const Icon(Icons.arrow_back), onPressed: () => setState(() => _codeSent = false)) : null,
        actions: [
          IconButton(
            tooltip: t('Адрес сервера'),
            icon: const Icon(Icons.dns_outlined),
            onPressed: () => showServerDialog(context, api: context.read<Api>()),
          ),
        ],
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(_codeSent ? t('Введите код из SMS') : widget.title,
                style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w700)),
            const SizedBox(height: 8),
            Text(_codeSent ? t('Отправили на {p0}', {'p0': _phone}) : widget.subtitle, style: const TextStyle(color: AppColors.muted)),
            const SizedBox(height: 24),
            if (!_codeSent) ...[
              TextField(
                controller: _phoneCtrl,
                inputFormatters: [_mask],
                keyboardType: TextInputType.phone,
                autofocus: true,
                style: const TextStyle(fontSize: 22, letterSpacing: 1),
                decoration: const InputDecoration(prefixText: '+998 ', hintText: '90 123 45 67'),
              ),
              if (widget.askReferral) ...[
                const SizedBox(height: 12),
                TextField(controller: _refCtrl, textCapitalization: TextCapitalization.characters,
                    decoration: InputDecoration(hintText: t('Код приглашения (необязательно)'))),
              ],
            ] else ...[
              TextField(
                controller: _codeCtrl,
                keyboardType: TextInputType.number,
                autofocus: true,
                maxLength: 4,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 32, letterSpacing: 16, fontWeight: FontWeight.w600),
                decoration: const InputDecoration(counterText: '', hintText: '• • • •'),
                onChanged: (v) {
                  if (v.length == 4) _verify().catchError((e) => showError(context, e));
                },
              ),
              TextButton(
                onPressed: _resendIn > 0 ? null : () => _send().catchError((e) => showError(context, e)),
                child: Text(_resendIn > 0 ? t('Отправить повторно через {p0} с', {'p0': _resendIn}) : t('Отправить код ещё раз')),
              ),
            ],
            const Spacer(),
            if (_tg != null) ...[
              Container(
                padding: const EdgeInsets.all(16),
                decoration: BoxDecoration(color: const Color(0xFFE8F4FB), borderRadius: BorderRadius.circular(16)),
                child: Column(children: [
                  Row(children: [
                    const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Color(0xFF229ED9))),
                    const SizedBox(width: 12),
                    Expanded(child: Text(t('Подтвердите вход в Telegram: нажмите «Поделиться номером» в боте и вернитесь сюда'))),
                  ]),
                  const SizedBox(height: 4),
                  Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                    TextButton(onPressed: _tgOpen, child: Text(t('Открыть Telegram'))),
                    TextButton(onPressed: _tgCancel, child: Text(t('Отмена'))),
                  ]),
                ]),
              ),
              const SizedBox(height: 12),
            ],
            AsyncButton(label: _codeSent ? t('Войти') : t('Получить код'), onPressed: _codeSent ? _verify : _send),
            if (!_codeSent && _tg == null) ...[
              const SizedBox(height: 8),
              OutlinedButton.icon(
                style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(52), foregroundColor: const Color(0xFF229ED9),
                    side: const BorderSide(color: Color(0xFF229ED9)), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16))),
                icon: const Icon(Icons.send),
                label: Text(t('Войти через Telegram'), style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 16)),
                onPressed: () => _tgStart().catchError((e) => showError(context, e)),
              ),
            ],
            const SizedBox(height: 8),
            Text(t('Продолжая, вы принимаете условия сервиса и политику конфиденциальности'),
                textAlign: TextAlign.center, style: TextStyle(fontSize: 12, color: AppColors.muted)),
          ]),
        ),
      ),
    );
  }
}

/// Чат клиента и водителя в рамках заказа.
class ChatScreen extends StatefulWidget {
  final String orderId;
  final String myUserId;
  final String title;
  final List<String> quickReplies;
  const ChatScreen({super.key, required this.orderId, required this.myUserId, required this.title, this.quickReplies = const []});
  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  final _ctrl = TextEditingController();
  final _scroll = ScrollController();
  final List<ChatMessage> _messages = [];
  StreamSubscription? _sub;

  @override
  void initState() {
    super.initState();
    _load();
    _sub = context.read<Realtime>().on('chat:message').listen((data) {
      final m = ChatMessage.fromJson(Map<String, dynamic>.from(data));
      if (m.orderId != widget.orderId || _messages.any((x) => x.id == m.id)) return;
      setState(() => _messages.add(m));
      _toBottom();
    });
  }

  Future<void> _load() async {
    final list = await context.read<Api>().get('/orders/${widget.orderId}/messages') as List;
    setState(() => _messages
      ..clear()
      ..addAll(list.map((e) => ChatMessage.fromJson(Map<String, dynamic>.from(e)))));
    _toBottom();
  }

  void _toBottom() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 200), curve: Curves.easeOut);
      });

  Future<void> _send(String text) async {
    if (text.trim().isEmpty) return;
    _ctrl.clear();
    try {
      final r = await context.read<Api>().post('/orders/${widget.orderId}/messages', {'text': text.trim()});
      final m = ChatMessage.fromJson(Map<String, dynamic>.from(r));
      if (!_messages.any((x) => x.id == m.id)) setState(() => _messages.add(m));
      _toBottom();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(widget.title)),
      body: Column(children: [
        Expanded(
          child: ListView.builder(
            controller: _scroll,
            padding: const EdgeInsets.all(12),
            itemCount: _messages.length,
            itemBuilder: (_, i) {
              final m = _messages[i];
              final mine = m.senderId == widget.myUserId;
              return Align(
                alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
                child: Container(
                  margin: const EdgeInsets.symmetric(vertical: 3),
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                  constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.75),
                  decoration: BoxDecoration(
                    color: mine ? AppColors.accent : AppColors.surface,
                    borderRadius: BorderRadius.circular(16),
                  ),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
                    Text(m.text, style: const TextStyle(fontSize: 15)),
                    const SizedBox(height: 2),
                    Text(hhmm(m.createdAt), style: const TextStyle(fontSize: 11, color: AppColors.muted)),
                  ]),
                ),
              );
            },
          ),
        ),
        if (widget.quickReplies.isNotEmpty)
          SizedBox(
            height: 44,
            child: ListView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 12),
              children: [
                for (final q in widget.quickReplies)
                  Padding(padding: const EdgeInsets.only(right: 8), child: ActionChip(label: Text(q), onPressed: () => _send(q))),
              ],
            ),
          ),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 6, 6, 8),
            child: Row(children: [
              Expanded(
                child: TextField(
                  controller: _ctrl,
                  textCapitalization: TextCapitalization.sentences,
                  decoration: InputDecoration(hintText: t('Сообщение')),
                  onSubmitted: _send,
                ),
              ),
              IconButton(icon: const Icon(Icons.send), onPressed: () => _send(_ctrl.text)),
            ]),
          ),
        ),
      ]),
    );
  }
}
