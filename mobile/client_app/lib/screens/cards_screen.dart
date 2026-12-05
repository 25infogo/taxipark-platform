// Привязка карты через Payme Subscribe API.
// Номер карты отправляется напрямую в Payme (cards.create → cards.get_verify_code → cards.verify);
// на сервер SuperTaxi передаётся только токен карты. Это требование PCI DSS: номер карты у нас не хранится.
//   --dart-define=PAYME_MERCHANT_ID=...   --dart-define=PAYME_API=https://checkout.paycom.uz/api
//   --dart-define=PAYME_MOCK=true — эмуляция для разработки (код подтверждения 666666)
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mask_text_input_formatter/mask_text_input_formatter.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

class PaymeCards {
  static const merchantId = String.fromEnvironment('PAYME_MERCHANT_ID');
  static const url = String.fromEnvironment('PAYME_API', defaultValue: 'https://checkout.paycom.uz/api');
  static const mock = bool.fromEnvironment('PAYME_MOCK', defaultValue: false);
  static final _dio = Dio(BaseOptions(connectTimeout: const Duration(seconds: 15)));

  static Future<Map<String, dynamic>> _rpc(String method, Map<String, dynamic> params) async {
    final r = await _dio.post(url,
        data: {'id': DateTime.now().millisecondsSinceEpoch, 'method': method, 'params': params},
        options: Options(headers: {'X-Auth': merchantId}));
    final j = Map<String, dynamic>.from(r.data);
    if (j['error'] != null) {
      final m = j['error']['message'];
      throw ApiException(400, m is Map ? (m[Lang.code] ?? m['ru'] ?? '').toString() : m.toString());
    }
    return Map<String, dynamic>.from(j['result']);
  }

  /// Шаг 1: создать карту и отправить SMS-код. Возвращает токен и номер телефона, куда ушёл код.
  static Future<(String token, String phone)> create(String number, String expire) async {
    if (mock) return ('mock_${number.substring(number.length - 4)}', '+998 ** *** ** **');
    final c = await _rpc('cards.create', {'card': {'number': number, 'expire': expire}, 'save': true});
    final token = c['card']['token'] as String;
    final v = await _rpc('cards.get_verify_code', {'token': token});
    return (token, (v['phone'] ?? '').toString());
  }

  /// Шаг 2: подтвердить кодом из SMS.
  static Future<void> verify(String token, String code) async {
    if (mock) {
      if (code != '666666') throw ApiException(400, t('Неверный код'));
      return;
    }
    await _rpc('cards.verify', {'token': token, 'code': code});
  }
}

class CardsScreen extends StatefulWidget {
  const CardsScreen({super.key});
  @override
  State<CardsScreen> createState() => _CardsScreenState();
}

class _CardsScreenState extends State<CardsScreen> {
  late Future<List<PaymentCard>> _f = _load();
  Future<List<PaymentCard>> _load() async =>
      ((await context.read<Api>().get('/cards')) as List).map((e) => PaymentCard.fromJson(Map<String, dynamic>.from(e))).toList();

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(t('Способы оплаты'))),
        body: FutureBuilder(
          future: _f,
          builder: (ctx, snap) => ListView(padding: const EdgeInsets.all(16), children: [
            Text(t('С привязанной карты оплата списывается автоматически после поездки.'), style: const TextStyle(color: AppColors.muted)),
            const SizedBox(height: 12),
            for (final c in snap.data ?? <PaymentCard>[])
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.credit_card),
                title: Text(c.masked),
                subtitle: Text('${c.expire ?? ''}${c.isDefault ? ' · ${t('основная')}' : ''}'),
                trailing: IconButton(
                  icon: const Icon(Icons.delete_outline),
                  onPressed: () async {
                    await context.read<Api>().delete('/cards/${c.id}');
                    setState(() => _f = _load());
                  },
                ),
              ),
            const SizedBox(height: 12),
            OutlinedButton.icon(
              icon: const Icon(Icons.add),
              label: Text(t('Привязать карту Uzcard / Humo')),
              onPressed: () async {
                final added = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => const AddCardScreen()));
                if (added == true) setState(() => _f = _load());
              },
            ),
          ]),
        ),
      );
}

class AddCardScreen extends StatefulWidget {
  const AddCardScreen({super.key});
  @override
  State<AddCardScreen> createState() => _AddCardScreenState();
}

class _AddCardScreenState extends State<AddCardScreen> {
  final _numMask = MaskTextInputFormatter(mask: '#### #### #### ####', filter: {'#': RegExp(r'\d')});
  final _expMask = MaskTextInputFormatter(mask: '##/##', filter: {'#': RegExp(r'\d')});
  final _code = TextEditingController();
  String? _token;
  String? _phone;

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(t('Новая карта'))),
        body: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (_token == null) ...[
              TextField(
                inputFormatters: [_numMask], keyboardType: TextInputType.number, autofocus: true,
                style: const TextStyle(fontSize: 20, letterSpacing: 1.5),
                decoration: InputDecoration(labelText: t('Номер карты')),
              ),
              const SizedBox(height: 10),
              TextField(
                inputFormatters: [_expMask], keyboardType: TextInputType.number,
                decoration: InputDecoration(labelText: t('Срок действия (ММ/ГГ)')),
              ),
              const SizedBox(height: 8),
              Text(t('Данные карты передаются напрямую в Payme и не хранятся в SuperTaxi.'),
                  style: const TextStyle(color: AppColors.muted, fontSize: 12)),
            ] else ...[
              Text('${t('Код отправлен на номер, привязанный к карте')}: $_phone'),
              const SizedBox(height: 10),
              TextField(
                controller: _code, keyboardType: TextInputType.number, autofocus: true, maxLength: 6,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                textAlign: TextAlign.center, style: const TextStyle(fontSize: 28, letterSpacing: 10),
                decoration: const InputDecoration(counterText: ''),
              ),
            ],
            const Spacer(),
            AsyncButton(
              label: _token == null ? t('Получить код') : t('Подтвердить'),
              onPressed: () async {
                if (_token == null) {
                  final num = _numMask.getUnmaskedText();
                  final exp = _expMask.getUnmaskedText();
                  if (num.length != 16 || exp.length != 4) throw ApiException(400, t('Проверьте номер и срок действия'));
                  final (token, phone) = await PaymeCards.create(num, exp);
                  setState(() { _token = token; _phone = phone; });
                } else {
                  await PaymeCards.verify(_token!, _code.text.trim());
                  await context.read<Api>().post('/cards', {'token': _token});
                  if (context.mounted) Navigator.pop(context, true);
                }
              },
            ),
          ]),
        ),
      );
}
