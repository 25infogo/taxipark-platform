import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mask_text_input_formatter/mask_text_input_formatter.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../driver_state.dart';

/// Кошелёк водителя: пополнение картой, вывод на карту, Telegram-бот, история выплат.
class WalletActions extends StatelessWidget {
  const WalletActions({super.key});
  @override
  Widget build(BuildContext context) {
    final s = context.read<DriverState>();
    return Column(children: [
      Row(children: [
        Expanded(child: ElevatedButton.icon(icon: const Icon(Icons.add), label: Text(t('Пополнить')), onPressed: () => _topup(context, s))),
        const SizedBox(width: 10),
        Expanded(child: OutlinedButton.icon(icon: const Icon(Icons.arrow_outward), label: Text(t('Вывести')),
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const WithdrawScreen())))),
      ]),
      const SizedBox(height: 8),
      OutlinedButton.icon(
        icon: const Icon(Icons.telegram),
        label: Text(t('Выводить деньги через Telegram-бота')),
        onPressed: () async {
          try {
            final url = await s.telegramLink();
            await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
          } catch (e) {
            if (context.mounted) showError(context, e);
          }
        },
      ),
    ]);
  }

  Future<void> _topup(BuildContext context, DriverState s) async {
    final ctrl = TextEditingController(text: '50000');
    var provider = 'CLICK';
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(builder: (ctx, set) => Padding(
        padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + MediaQuery.of(ctx).viewInsets.bottom),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(t('Пополнение баланса'), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
          const SizedBox(height: 12),
          TextField(controller: ctrl, keyboardType: TextInputType.number, inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: InputDecoration(suffixText: t('сум'))),
          const SizedBox(height: 8),
          Wrap(spacing: 8, children: [
            for (final v in [20000, 50000, 100000, 200000]) ActionChip(label: Text(sum(v)), onPressed: () => ctrl.text = '$v'),
          ]),
          const SizedBox(height: 8),
          SegmentedButton<String>(
            segments: const [ButtonSegment(value: 'CLICK', label: Text('Click')), ButtonSegment(value: 'PAYME', label: Text('Payme'))],
            selected: {provider},
            onSelectionChanged: (v) => set(() => provider = v.first),
          ),
          const SizedBox(height: 12),
          AsyncButton(label: t('Оплатить'), onPressed: () async {
            final url = await s.topupUrl(int.tryParse(ctrl.text) ?? 0, provider);
            await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
            if (ctx.mounted) Navigator.pop(ctx);
          }),
          Text(t('Баланс пополнится автоматически сразу после оплаты.'), textAlign: TextAlign.center,
              style: const TextStyle(color: AppColors.muted, fontSize: 12)),
        ]),
      )),
    );
  }
}

class WithdrawScreen extends StatefulWidget {
  const WithdrawScreen({super.key});
  @override
  State<WithdrawScreen> createState() => _WithdrawScreenState();
}

class _WithdrawScreenState extends State<WithdrawScreen> {
  Map<String, dynamic>? _av;
  List<Map<String, dynamic>> _history = [];
  final _amount = TextEditingController();
  final _mask = MaskTextInputFormatter(mask: '#### #### #### ####', filter: {'#': RegExp(r'\d')});
  bool _useLast = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final s = context.read<DriverState>();
    final av = await s.withdrawAvailable();
    final h = ((await s.api.get('/driver/withdrawals')) as List).map((e) => Map<String, dynamic>.from(e)).toList();
    if (!mounted) return;
    setState(() {
      _av = av;
      _history = h;
      _useLast = av['lastCard'] != null;
    });
  }

  static String status(String s) => switch (s) {
        'PAID' => t('Выплачено'), 'PENDING' => t('Ожидает оператора'), 'PROCESSING' => t('В обработке'),
        'REJECTED' => t('Отклонено'), _ => t('Ошибка'),
      };

  @override
  Widget build(BuildContext context) {
    final av = _av;
    return Scaffold(
      appBar: AppBar(title: Text(t('Вывод на карту'))),
      body: av == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(padding: const EdgeInsets.all(16), children: [
              Text('${t('Доступно к выводу')}: ${sum(av['max'])}', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
              Text('${t('Минимум')} ${sum(av['min'])} · ${t('лимит на сегодня')} ${sum(av['dailyLeft'])}'
                  '${(av['feePercent'] ?? 0) > 0 ? ' · ${t('комиссия')} ${av['feePercent']}%' : ''}',
                  style: const TextStyle(color: AppColors.muted)),
              const SizedBox(height: 16),
              TextField(controller: _amount, keyboardType: TextInputType.number, inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  decoration: InputDecoration(labelText: t('Сумма'), suffixText: t('сум'),
                      suffixIcon: TextButton(onPressed: () => _amount.text = '${av['max']}', child: Text(t('Всё'))))),
              const SizedBox(height: 12),
              if (av['lastCard'] != null)
                SwitchListTile(contentPadding: EdgeInsets.zero, value: _useLast, onChanged: (v) => setState(() => _useLast = v),
                    title: Text('${t('На карту')} ${av['lastCard']}')),
              if (!_useLast)
                TextField(inputFormatters: [_mask], keyboardType: TextInputType.number,
                    decoration: InputDecoration(labelText: t('Номер карты Uzcard / Humo'))),
              const SizedBox(height: 16),
              AsyncButton(label: t('Вывести'), onPressed: () async {
                final amount = int.tryParse(_amount.text) ?? 0;
                final r = await context.read<DriverState>().withdraw(amount,
                    card: _useLast ? null : _mask.getUnmaskedText(), useLast: _useLast);
                _amount.clear();
                await _load();
                if (context.mounted) {
                  ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('${t('Заявка')} №${r['number']}: ${status(r['status'])}')));
                }
              }),
              Text(av['automatic'] == true ? t('Деньги поступят на карту в течение нескольких минут.') : t('Выплату проведёт оператор в рабочее время.'),
                  textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted, fontSize: 12)),
              const SizedBox(height: 20),
              Text(t('История выплат'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
              for (final w in _history)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text('${sum(w['amount'])} → ${w['cardMasked']}'),
                  subtitle: Text('№${w['number']} · ${dateTime(DateTime.parse(w['createdAt']).toLocal())}'
                      '${w['source'] == 'TELEGRAM' ? ' · Telegram' : ''}${w['comment'] != null ? ' · ${w['comment']}' : ''}'),
                  trailing: Text(status(w['status']), style: TextStyle(
                      color: w['status'] == 'PAID' ? AppColors.success : (w['status'] == 'REJECTED' || w['status'] == 'FAILED') ? AppColors.danger : AppColors.ink)),
                ),
            ]),
    );
  }
}
