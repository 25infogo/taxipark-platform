import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../route_state.dart';

/// Баланс в парке, операции, Telegram-бот (пополнение и вывод), поддержка, язык, выход.
///
/// Пассажиры межгорода и линий платят водителю наличными; парк списывает комиссию с баланса
/// после каждой выполненной брони. При отрицательном балансе пополните его через бота.
class WalletScreen extends StatefulWidget {
  const WalletScreen({super.key});
  @override
  State<WalletScreen> createState() => _WalletScreenState();
}

class _WalletScreenState extends State<WalletScreen> {
  Future<List<Map<String, dynamic>>>? _tx;

  @override
  void initState() {
    super.initState();
    _tx = context.read<RouteState>().transactions();
  }

  Future<void> _reload() async {
    final s = context.read<RouteState>();
    await s.refreshProfile();
    setState(() => _tx = s.transactions());
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<RouteState>();
    final p = s.profile ?? const {};
    final car = p['car'] as Map?;
    return RefreshIndicator(
      onRefresh: _reload,
      child: ListView(padding: const EdgeInsets.all(16), children: [
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(color: AppColors.ink, borderRadius: BorderRadius.circular(18)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(t('Баланс в парке'), style: const TextStyle(color: Colors.white70)),
            Text(sum(s.balance), style: TextStyle(color: s.balance < 0 ? const Color(0xFFFF8A80) : Colors.white, fontSize: 32, fontWeight: FontWeight.w800)),
            const SizedBox(height: 4),
            Text(t('Пассажиры платят вам наличными, комиссия парка списывается с баланса после поездки.'),
                style: const TextStyle(color: Colors.white70, fontSize: 13)),
          ]),
        ),
        const SizedBox(height: 12),
        AsyncButton(label: t('Пополнить или вывести через Telegram'), onPressed: () async {
          final url = await s.telegramLink();
          await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
        }),
        const SizedBox(height: 18),
        Text('${p['name'] ?? ''}', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
        if (car != null)
          Text('${car['color']} ${car['brand']} ${car['model']} · ${car['plate']} · ${t('мест {p0}', {'p0': car['seats'] ?? 4})}',
              style: const TextStyle(color: AppColors.muted)),
        Text(t('Услуги: {p0}', {'p0': [if (s.intercity) t('межгород'), if (s.lineWork) t('линия {p0}', {'p0': s.myLine?['number'] ?? '—'})].join(', ')}),
            style: const TextStyle(color: AppColors.muted)),
        const Divider(height: 28),
        ListTile(
          contentPadding: EdgeInsets.zero, leading: const Icon(Icons.support_agent), title: Text(t('Обращения в поддержку')),
          onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const SupportListScreen())),
        ),
        ListTile(
          contentPadding: EdgeInsets.zero, leading: const Icon(Icons.language), title: Text(t('Язык')),
          trailing: DropdownButton<String>(
            value: Lang.code,
            underline: const SizedBox(),
            items: [for (final c in Lang.supported) DropdownMenuItem(value: c, child: Text(Lang.names[c]!))],
            onChanged: (v) => Lang.instance.set(v!),
          ),
        ),
        ListTile(contentPadding: EdgeInsets.zero, leading: const Icon(Icons.logout), title: Text(t('Выйти')), onTap: s.logout),
        const Divider(height: 28),
        Text(t('Операции'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
        FutureBuilder<List<Map<String, dynamic>>>(
          future: _tx,
          builder: (ctx, snap) {
            if (!snap.hasData) return const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()));
            if (snap.data!.isEmpty) return Padding(padding: const EdgeInsets.only(top: 8), child: Text(t('Операций пока нет'), style: const TextStyle(color: AppColors.muted)));
            return Column(children: [
              for (final x in snap.data!)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text('${x['comment'] ?? x['type']}'),
                  subtitle: Text(dateTime(DateTime.parse('${x['createdAt']}').toLocal())),
                  trailing: Text(sum((x['amount'] as num).toInt()),
                      style: TextStyle(fontWeight: FontWeight.w700, color: (x['amount'] as num) < 0 ? AppColors.danger : AppColors.success)),
                ),
            ]);
          },
        ),
      ]),
    );
  }
}
