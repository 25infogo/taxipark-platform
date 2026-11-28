import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../driver_state.dart';
import 'air_screen.dart';
import 'documents_screen.dart';
import 'taxi_license_screen.dart';
import 'filters_screen.dart';
import 'wallet_screen.dart';

class DriverMenu extends StatelessWidget {
  const DriverMenu({super.key});
  @override
  Widget build(BuildContext context) {
    final s = context.watch<DriverState>();
    final me = s.me ?? {};
    final car = (s.driver?['car'] as Map?) ?? {};
    void open(Widget w) {
      Navigator.pop(context);
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => w));
    }

    return Drawer(
      child: SafeArea(
        child: ListView(children: [
          ListTile(
            contentPadding: const EdgeInsets.fromLTRB(20, 12, 20, 12),
            title: Text(me['name'] ?? '', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
            subtitle: Text(t('{p0} {p1} {p2} · {p3}\n★ {p4} · активность {p5}%', {'p0': car['color'] ?? '', 'p1': car['brand'] ?? '', 'p2': car['model'] ?? '', 'p3': car['plate'] ?? '', 'p4': me['rating'] ?? 5, 'p5': s.stats?['acceptanceRate'] ?? 100})),
            isThreeLine: true,
          ),
          const Divider(),
          ListTile(leading: const Icon(Icons.account_balance_wallet_outlined), title: Text(t('Заработок, баланс, вывод')),
              onTap: () => open(const EarningsScreen())),
          if (s.airMode != 'AUTO')
            ListTile(leading: const Icon(Icons.cell_tower), title: Text(t('Эфир')), trailing: Text('${s.air.length}'),
                onTap: () => open(const AirScreen())),
          ListTile(leading: const Icon(Icons.tune), title: Text(t('Фильтры, «Домой», голос')),
              subtitle: (s.filters['home']?['on'] == true) ? Text(t('Режим «Домой» включён')) : null,
              onTap: () => open(const FiltersScreen())),
          ListTile(leading: const Icon(Icons.verified_outlined), title: Text(t('Лицензия на такси')),
              trailing: Text(switch (s.license?['status']) {
                'APPROVED' => (s.license?['daysLeft'] ?? 99) <= 14 ? t('истекает') : t('действует'),
                'PENDING' => t('проверка'), 'REJECTED' => t('исправить'), 'EXPIRED' => t('истекла'), _ => t('загрузить'),
              }, style: TextStyle(color: switch (s.license?['status']) {
                'APPROVED' => (s.license?['daysLeft'] ?? 99) <= 14 ? const Color(0xFFD97706) : AppColors.success,
                'PENDING' => const Color(0xFFD97706), _ => AppColors.danger,
              })),
              onTap: () => open(const TaxiLicenseScreen())),
          ListTile(leading: const Icon(Icons.badge_outlined), title: Text(t('Документы')),
              trailing: Text(switch (s.driver?['docsStatus']) { 'APPROVED' => t('одобрены'), 'PENDING' => t('проверка'), 'REJECTED' => t('исправить'), _ => t('загрузить') }),
              onTap: () => open(const DocumentsScreen())),
          ListTile(
            leading: Badge(isLabelVisible: s.unreadDispatcher > 0, label: Text('${s.unreadDispatcher}'), child: const Icon(Icons.headset_mic_outlined)),
            title: Text(t('Чат с диспетчерской')),
            onTap: () { s.unreadDispatcher = 0; open(const TicketScreen(dispatcher: true)); },
          ),
          ListTile(leading: const Icon(Icons.support_agent), title: Text(t('Обращения в поддержку')), onTap: () => open(const SupportListScreen())),
          ListTile(leading: const Icon(Icons.event_note), title: Text(t('Предзаказы')), onTap: () => open(const PreordersScreen())),
          ListTile(leading: const Icon(Icons.history), title: Text(t('История заказов')), onTap: () => open(const DriverHistoryScreen())),
          ListTile(leading: const Icon(Icons.call_outlined), title: Text(t('Позвонить диспетчеру')),
              onTap: () => launchUrl(Uri.parse('tel:${AppConfig.supportPhone}'))),
          ListTile(
            leading: const Icon(Icons.language),
            title: Text(t('Язык')),
            trailing: Text(Lang.names[Lang.code]!),
            onTap: () => showModalBottomSheet(context: context, builder: (ctx) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
              for (final c in Lang.supported)
                ListTile(title: Text(Lang.names[c]!), trailing: Lang.code == c ? const Icon(Icons.check) : null, onTap: () {
                  Lang.instance.set(c);
                  context.read<Api>().updateMe({'language': c}).catchError((_) {});
                  Navigator.pop(ctx);
                }),
            ]))),
          ),
          UpdateMenuTile(service: context.read<UpdateService>()),
          ListTile(leading: const Icon(Icons.logout), title: Text(t('Выйти')), onTap: s.logout),
        ]),
      ),
    );
  }
}

class EarningsScreen extends StatelessWidget {
  const EarningsScreen({super.key});

  static const _txNames = {
    'TOPUP': 'Пополнение', 'COMMISSION': 'Комиссия парка', 'CARD_INCOME': 'Оплата картой',
    'COMPENSATION': 'Компенсация скидки', 'PAYOUT': 'Вывод на карту', 'CANCEL_FEE': 'Плата за отмену', 'ADJUSTMENT': 'Корректировка',
    'PAYOUT_REFUND': 'Возврат вывода',
  };

  @override
  Widget build(BuildContext context) {
    final api = context.read<Api>();
    return Scaffold(
      appBar: AppBar(title: Text(t('Заработок'))),
      body: FutureBuilder(
        future: Future.wait([api.get('/driver/stats'), api.get('/driver/transactions', {'limit': 100})]),
        builder: (ctx, snap) {
          if (!snap.hasData) return const Center(child: CircularProgressIndicator());
          final st = snap.data![0] as Map;
          final tx = (snap.data![1] as List).cast<Map>();
          final today = st['today'] as Map, week = st['week'] as Map;
          return ListView(padding: const EdgeInsets.all(16), children: [
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(color: AppColors.ink, borderRadius: BorderRadius.circular(18)),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(t('Баланс в парке'), style: TextStyle(color: Colors.white70)),
                Text(sum(st['balance']), style: const TextStyle(color: Colors.white, fontSize: 32, fontWeight: FontWeight.w800)),
                const SizedBox(height: 4),
                Text(t('Комиссия списывается с баланса, оплата картой и компенсации — зачисляются.'),
                    style: TextStyle(color: Colors.white54, fontSize: 12)),
              ]),
            ),
            const SizedBox(height: 12),
            const WalletActions(),
            const SizedBox(height: 12),
            Row(children: [
              _Card(title: t('Сегодня'), net: today['net'], orders: today['orders'], extra: t('{p0} мин на линии', {'p0': today['onlineMinutes']})),
              const SizedBox(width: 10),
              _Card(title: t('7 дней'), net: week['net'], orders: week['orders'], extra: t('комиссия {p0}', {'p0': sum(week['commission'])})),
            ]),
            const SizedBox(height: 18),
            Text(t('Операции'), style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
            for (final tx0 in tx)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text(t(_txNames[tx0['type']] ?? tx0['type'])),
                subtitle: Text('${dateTime(DateTime.parse(tx0['createdAt']).toLocal())}${tx0['comment'] != null ? ' · ${tx0['comment']}' : ''}'),
                trailing: Text('${(tx0['amount'] as int) > 0 ? '+' : ''}${sum(tx0['amount'])}',
                    style: TextStyle(fontWeight: FontWeight.w600, color: (tx0['amount'] as int) > 0 ? AppColors.success : AppColors.ink)),
              ),
          ]);
        },
      ),
    );
  }
}

class _Card extends StatelessWidget {
  final String title, extra;
  final int net, orders;
  const _Card({required this.title, required this.net, required this.orders, required this.extra});
  @override
  Widget build(BuildContext context) => Expanded(
        child: Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(16)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(title, style: const TextStyle(color: AppColors.muted)),
            Text(sum(net), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
            Text(t('{p0} заказов', {'p0': orders}), style: const TextStyle(fontSize: 13)),
            Text(extra, style: const TextStyle(fontSize: 12, color: AppColors.muted)),
          ]),
        ),
      );
}

class PreordersScreen extends StatefulWidget {
  const PreordersScreen({super.key});
  @override
  State<PreordersScreen> createState() => _PreordersScreenState();
}

class _PreordersScreenState extends State<PreordersScreen> {
  late Future<List<dynamic>> _f = _load();
  Future<List<dynamic>> _load() {
    final api = context.read<Api>();
    return Future.wait([api.get('/driver/preorders/mine'), api.get('/driver/preorders')]);
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<Api>();
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(title: Text(t('Предзаказы')),
            bottom: TabBar(tabs: [Tab(text: t('Мои')), Tab(text: t('Доступные'))])),
        body: FutureBuilder(
          future: _f,
          builder: (ctx, snap) {
            if (!snap.hasData) return const Center(child: CircularProgressIndicator());
            Widget list(List items, bool mine) => RefreshIndicator(
                  onRefresh: () async => setState(() => _f = _load()),
                  child: items.isEmpty
                      ? ListView(children: [SizedBox(height: 120), Center(child: Text(t('Пусто')))])
                      : ListView(children: [
                          for (final p in items.cast<Map>())
                            ListTile(
                              title: Text('${dateTime(DateTime.parse(p['scheduledAt']).toLocal())} · ${sum(p['estimatedPrice'])}'),
                              subtitle: Text('${p['fromAddress']} → ${p['toAddress'] ?? t('по счётчику')}'),
                              trailing: TextButton(
                                child: Text(mine ? t('Отказаться') : t('Взять')),
                                onPressed: () async {
                                  try {
                                    await api.post('/driver/preorders/${p['id']}/${mine ? 'release' : 'take'}');
                                    setState(() => _f = _load());
                                  } catch (e) {
                                    if (ctx.mounted) showError(ctx, e);
                                  }
                                },
                              ),
                            ),
                        ]),
                );
            return TabBarView(children: [list(snap.data![0], true), list(snap.data![1], false)]);
          },
        ),
      ),
    );
  }
}

class DriverHistoryScreen extends StatelessWidget {
  const DriverHistoryScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(t('История'))),
        body: FutureBuilder(
          future: context.read<Api>().get('/driver/orders', {'limit': 50}),
          builder: (ctx, snap) {
            if (!snap.hasData) return const Center(child: CircularProgressIndicator());
            final list = (snap.data as List).cast<Map>();
            return ListView.separated(
              itemCount: list.length,
              separatorBuilder: (_, __) => const Divider(height: 1),
              itemBuilder: (_, i) {
                final o = list[i];
                return ListTile(
                  title: Text('${o['fromAddress']} → ${o['toAddress'] ?? '—'}', maxLines: 1, overflow: TextOverflow.ellipsis),
                  subtitle: Text('${dateTime(DateTime.parse(o['createdAt']).toLocal())} · ${parseStatus(o['status']).title}'),
                  trailing: Text(sum(o['finalPrice'] ?? o['estimatedPrice'])),
                );
              },
            );
          },
        ),
      );
}
