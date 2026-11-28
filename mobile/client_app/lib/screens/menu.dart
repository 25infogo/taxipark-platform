import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../client_state.dart';
import 'cards_screen.dart';
import 'routes_screens.dart';

class ClientMenu extends StatelessWidget {
  const ClientMenu({super.key});
  @override
  Widget build(BuildContext context) {
    final s = context.watch<ClientState>();
    final me = s.me ?? {};
    void open(Widget w) {
      Navigator.pop(context);
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => w));
    }

    return Drawer(
      child: SafeArea(
        child: ListView(children: [
          ListTile(
            contentPadding: const EdgeInsets.fromLTRB(20, 12, 20, 12),
            title: Text(me['name'] ?? t('Как к вам обращаться?'), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
            subtitle: Text('${me['phone'] ?? ''} · ★ ${(me['rating'] ?? 5).toString()}'),
            onTap: () => open(const ProfileScreen()),
          ),
          const Divider(),
          ListTile(leading: const Icon(Icons.history), title: Text(t('Мои поездки')), onTap: () => open(const HistoryScreen())),
          ListTile(leading: const Icon(Icons.alt_route), title: Text(t('Межгород и линии: мои брони')), onTap: () => open(const MyBookingsScreen())),
          ListTile(leading: const Icon(Icons.credit_card), title: Text(t('Способы оплаты')),
              trailing: Text(s.cards.isNotEmpty ? s.cards.first.masked.substring(s.cards.first.masked.length - 4) : ''),
              onTap: () { open(const CardsScreen()); }),
          ListTile(leading: const Icon(Icons.card_giftcard), title: Text(t('Бонусы и друзья')),
              trailing: Text('${me['bonusBalance'] ?? 0}'), onTap: () => open(const BonusScreen())),
          ListTile(leading: const Icon(Icons.support_agent), title: Text(t('Поддержка')), onTap: () => open(const SupportListScreen())),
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
          ListTile(leading: const Icon(Icons.logout), title: Text(t('Выйти')), onTap: () {
            context.read<Realtime>().disconnect();
            context.read<Session>().logout();
          }),
        ]),
      ),
    );
  }
}

class HistoryScreen extends StatelessWidget {
  const HistoryScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(t('Мои поездки'))),
        body: FutureBuilder(
          future: context.read<Api>().get('/orders', {'limit': 50}),
          builder: (ctx, snap) {
            if (!snap.hasData) return const Center(child: CircularProgressIndicator());
            final list = (snap.data as List).cast<Map>();
            if (list.isEmpty) return Center(child: Text(t('Поездок пока не было')));
            return ListView.separated(
              itemCount: list.length,
              separatorBuilder: (_, __) => const Divider(height: 1),
              itemBuilder: (_, i) {
                final o = list[i];
                final status = parseStatus(o['status']);
                final when = DateTime.parse(o['scheduledAt'] ?? o['createdAt']).toLocal();
                return ListTile(
                  title: Text(o['toAddress'] ?? o['fromAddress'], maxLines: 1, overflow: TextOverflow.ellipsis),
                  subtitle: Text('${dateTime(when)} · ${o['tariff']} · ${status.title}'),
                  trailing: Text(sum((o['toPay'] ?? o['finalPrice'] ?? o['estimatedPrice']) as int),
                      style: const TextStyle(fontWeight: FontWeight.w600)),
                  onTap: status != OrderStatus.SCHEDULED
                      ? () => showModalBottomSheet(context: ctx, builder: (sh) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
                            ListTile(leading: const Icon(Icons.replay), title: Text(t('Повторить поездку')), onTap: () async {
                              Navigator.pop(sh);
                              Navigator.pop(ctx);
                              await ctx.read<ClientState>().repeat(o['id']);
                            }),
                            ListTile(leading: const Icon(Icons.report_outlined), title: Text(t('Сообщить о проблеме')), onTap: () {
                              Navigator.pop(sh);
                              Navigator.of(ctx).push(MaterialPageRoute(builder: (_) => CreateTicketScreen(
                                  orderId: o['id'], orderTitle: '№${o['number']} · ${o['fromAddress']}')));
                            }),
                            ListTile(leading: const Icon(Icons.search), title: Text(t('Забыл вещь в машине')), onTap: () {
                              Navigator.pop(sh);
                              Navigator.of(ctx).push(MaterialPageRoute(builder: (_) => CreateTicketScreen(
                                  orderId: o['id'], initialKind: 'LOST_ITEM', orderTitle: '№${o['number']} · ${o['fromAddress']}')));
                            }),
                          ])))
                      : status == OrderStatus.SCHEDULED
                      ? () => showDialog(context: ctx, builder: (d) => AlertDialog(
                            title: Text(t('Предзаказ на {p0}', {'p0': dateTime(when)})),
                            content: Text(o['fromAddress']),
                            actions: [
                              TextButton(onPressed: () async {
                                await ctx.read<Api>().post('/orders/${o['id']}/cancel', {'reason': t('Отмена предзаказа')});
                                if (d.mounted) Navigator.pop(d);
                              }, child: Text(t('Отменить предзаказ'))),
                            ],
                          ))
                      : null,
                );
              },
            );
          },
        ),
      );
}

class BonusScreen extends StatelessWidget {
  const BonusScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(t('Бонусы'))),
        body: FutureBuilder(
          future: context.read<Api>().get('/bonus'),
          builder: (ctx, snap) {
            if (!snap.hasData) return const Center(child: CircularProgressIndicator());
            final b = snap.data as Map;
            final history = (b['history'] as List).cast<Map>();
            return ListView(padding: const EdgeInsets.all(16), children: [
              Text('${b['balance']}', style: const TextStyle(fontSize: 44, fontWeight: FontWeight.w700)),
              Text(t('бонусов · 1 бонус = 1 сум'), style: TextStyle(color: AppColors.muted)),
              const SizedBox(height: 20),
              Container(
                padding: const EdgeInsets.all(16),
                decoration: BoxDecoration(color: const Color(0xFFFFF8D6), borderRadius: BorderRadius.circular(16)),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(t('Пригласите друга'), style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
                  const SizedBox(height: 4),
                  Text(t('Бонусы придут, когда друг совершит первую поездку по вашему коду.')),
                  const SizedBox(height: 12),
                  Row(children: [
                    Text(b['referralCode'], style: const TextStyle(fontSize: 24, letterSpacing: 2, fontWeight: FontWeight.w700)),
                    IconButton(icon: const Icon(Icons.copy), onPressed: () {
                      Clipboard.setData(ClipboardData(text: b['referralCode']));
                      ScaffoldMessenger.of(ctx).showSnackBar(SnackBar(content: Text(t('Код скопирован'))));
                    }),
                  ]),
                ]),
              ),
              const SizedBox(height: 16),
              for (final h in history)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(h['comment'] ?? h['type']),
                  subtitle: Text(dateTime(DateTime.parse(h['createdAt']).toLocal())),
                  trailing: Text('${(h['amount'] as int) > 0 ? '+' : ''}${h['amount']}',
                      style: TextStyle(color: (h['amount'] as int) > 0 ? AppColors.success : AppColors.ink, fontWeight: FontWeight.w600)),
                ),
            ]);
          },
        ),
      );
}

class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});
  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  late final _name = TextEditingController(text: context.read<ClientState>().me?['name']);
  late String _lang = context.read<ClientState>().me?['language'] ?? 'ru';

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(t('Профиль'))),
        body: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            TextField(controller: _name, decoration: InputDecoration(labelText: t('Имя'))),
            const SizedBox(height: 12),
            SegmentedButton<String>(
              segments: [
                ButtonSegment(value: 'ru', label: Text(t('Русский'))),
                ButtonSegment(value: 'uz', label: Text("O'zbek")),
                ButtonSegment(value: 'en', label: Text('English')),
              ],
              selected: {_lang},
              onSelectionChanged: (v) => setState(() => _lang = v.first),
            ),
            const Spacer(),
            AsyncButton(label: t('Сохранить'), onPressed: () async {
              final s = context.read<ClientState>();
              final api = context.read<Api>();
              final nav = Navigator.of(context);
              await api.updateMe({'name': _name.text.trim(), 'language': _lang});
              s.me = await api.me();
              nav.pop();
            }),
          ]),
        ),
      );
}
