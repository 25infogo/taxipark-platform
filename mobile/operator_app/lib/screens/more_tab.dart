// «Ещё»: водители (поиск, статус, звонок), SMS-шлюзы, полная веб-панель, сервер, язык, выход.
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../op_state.dart';
import 'clients_screen.dart';

class MoreTab extends StatefulWidget {
  const MoreTab({super.key});
  @override
  State<MoreTab> createState() => _MoreTabState();
}

class _MoreTabState extends State<MoreTab> {
  String _q = '';
  bool _onlyOnline = true;
  Map<String, dynamic>? _sms;

  @override
  void initState() {
    super.initState();
    _loadSms();
  }

  Future<void> _loadSms() async {
    try {
      final r = Map<String, dynamic>.from(await context.read<OpState>().api.get('/admin/sms'));
      if (mounted) setState(() => _sms = r);
    } catch (_) {/* оператор без прав на раздел — блок просто не показываем */}
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<OpState>();
    final list = s.drivers
        .where((d) => !_onlyOnline || s.online.containsKey(d['id']))
        .where((d) => _q.isEmpty || '${d['callsign'] ?? ''} ${d['name'] ?? ''} ${d['phone']} ${d['car']?['plate'] ?? ''}'.toLowerCase().contains(_q.toLowerCase()))
        .toList()
      ..sort((a, b) => (s.online.containsKey(b['id']) ? 1 : 0) - (s.online.containsKey(a['id']) ? 1 : 0));
    final gws = (_sms?['gateways'] as List?) ?? const [];
    final gwOnline = gws.where((g) => g['online'] == true).length;
    return ListView(padding: const EdgeInsets.fromLTRB(16, 12, 16, 24), children: [
      Material(
        color: AppColors.nightCard,
        borderRadius: BorderRadius.circular(14),
        child: ListTile(
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: AppColors.nightLine)),
          leading: const CircleAvatar(backgroundColor: Color(0x3322C55E), child: Icon(Icons.people_alt_outlined, color: AppColors.success)),
          title: Text(t('Клиенты'), style: const TextStyle(fontWeight: FontWeight.w700)),
          subtitle: Text(t('Поиск, карточка клиента, заметки, бонусы'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => openClients(context),
        ),
      ),
      const SizedBox(height: 18),
      Text(t('Водители'), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
      const SizedBox(height: 10),
      TextField(
        onChanged: (v) => setState(() => _q = v),
        decoration: InputDecoration(prefixIcon: const Icon(Icons.search), hintText: t('Позывной, имя, телефон, номер машины')),
      ),
      SwitchListTile(
        contentPadding: EdgeInsets.zero,
        value: _onlyOnline,
        activeTrackColor: AppColors.success,
        onChanged: (v) => setState(() => _onlyOnline = v),
        title: Text(t('Только на линии ({p0})', {'p0': s.online.length})),
      ),
      for (final d in list.take(80)) _DriverTile(d: d),
      if (list.isEmpty) Padding(padding: const EdgeInsets.all(16), child: Text(t('Никого нет'), style: const TextStyle(color: AppColors.muted))),
      const SizedBox(height: 18),
      if (_sms != null) ...[
        Text(t('SMS-шлюзы'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
        const SizedBox(height: 8),
        Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(color: AppColors.nightCard, borderRadius: BorderRadius.circular(16),
              border: Border.all(color: gwOnline == 0 && gws.isNotEmpty ? AppColors.danger : AppColors.nightLine)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(gws.isEmpty ? t('Телефоны-шлюзы не подключены') : t('На связи: {p0} из {p1}', {'p0': gwOnline, 'p1': gws.length}),
                style: TextStyle(fontWeight: FontWeight.w700, color: gwOnline == 0 ? AppColors.danger : AppColors.success)),
            for (final g in gws)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text('• ${g['name']}: ${g['online'] == true ? t('на связи') : t('нет связи')}'
                    '${g['battery'] != null ? ' · 🔋${g['battery']}%' : ''} · ${t('сегодня {p0}', {'p0': g['sentToday'] ?? 0})}',
                    style: const TextStyle(color: AppColors.muted)),
              ),
          ]),
        ),
        const SizedBox(height: 18),
      ],
      Text(t('Настройки'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
      const SizedBox(height: 4),
      ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.open_in_browser),
        title: Text(t('Полная панель в браузере')),
        subtitle: Text(t('тарифы, зоны, отчёты, настройки'), style: const TextStyle(color: AppColors.muted)),
        onTap: () => launchUrl(Uri.parse(_panelUrl()), mode: LaunchMode.externalApplication),
      ),
      ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.dns_outlined),
        title: Text(t('Сервер')),
        subtitle: Text(AppConfig.apiUrl, style: const TextStyle(color: AppColors.muted)),
      ),
      ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.translate),
        title: Text(t('Язык')),
        trailing: SegmentedButton<String>(
          segments: const [ButtonSegment(value: 'ru', label: Text('RU')), ButtonSegment(value: 'uz', label: Text('UZ'))],
          selected: {Lang.code == 'uz' ? 'uz' : 'ru'},
          onSelectionChanged: (v) => Lang.instance.set(v.first),
        ),
      ),
      ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.logout, color: AppColors.danger),
        title: Text(t('Выйти'), style: const TextStyle(color: AppColors.danger)),
        subtitle: Text('${s.me?['name'] ?? ''} ${s.me?['phone'] ?? ''}'.trim(), style: const TextStyle(color: AppColors.muted)),
        onTap: () async {
          final ok = await showDialog<bool>(
            context: context,
            builder: (dctx) => AlertDialog(
              content: Text(t('Выйти из приложения оператора?')),
              actions: [
                TextButton(onPressed: () => Navigator.pop(dctx, false), child: Text(t('Назад'))),
                FilledButton(onPressed: () => Navigator.pop(dctx, true), child: Text(t('Выйти'))),
              ],
            ),
          );
          if (ok == true) await s.logout();
        },
      ),
    ]);
  }

  /// Веб-панель: на сервере в офисе — порт 8080 того же компьютера, на домене — сам домен.
  String _panelUrl() {
    final u = Uri.parse(AppConfig.apiUrl);
    return u.port == 3000 ? u.replace(port: 8080).toString() : '${u.scheme}://${u.host}';
  }
}

class _DriverTile extends StatelessWidget {
  final Map<String, dynamic> d;
  const _DriverTile({required this.d});
  @override
  Widget build(BuildContext context) {
    final s = context.watch<OpState>();
    final k = s.kindOf(d['id'] as String);
    final pos = s.online[d['id']];
    final (label, color) = switch (k) {
      DriverKind.free => (t('Свободен'), AppColors.success),
      DriverKind.busy => (pos?['orderStatus'] == 'ARRIVED' ? t('На месте') : t('На заказе'), AppColors.accent),
      DriverKind.road => (t('В пути'), const Color(0xFF3B82F6)),
      DriverKind.pause => (t('Перерыв'), AppColors.danger),
      DriverKind.offline => (t('Не в сети'), AppColors.muted),
    };
    final eta = pos?['etaMin'];
    final car = d['car'];
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.fromLTRB(12, 10, 6, 10),
      decoration: BoxDecoration(color: AppColors.nightCard, borderRadius: BorderRadius.circular(14), border: Border.all(color: AppColors.nightLine)),
      child: Row(children: [
        Container(width: 10, height: 10, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text.rich(TextSpan(children: [
              if (d['callsign'] != null) TextSpan(text: '${d['callsign']} ', style: const TextStyle(color: AppColors.success, fontWeight: FontWeight.w800)),
              TextSpan(text: '${d['name'] ?? d['phone']}', style: const TextStyle(fontWeight: FontWeight.w700)),
            ]), maxLines: 1, overflow: TextOverflow.ellipsis),
            Text(car != null ? '${car['brand']} ${car['model']} · ${car['plate']}' : '${d['phone']}',
                maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
          ]),
        ),
        Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Text(label, style: TextStyle(color: color, fontWeight: FontWeight.w700, fontSize: 12.5)),
          if (eta != null) Text(t('{p0} мин', {'p0': eta}), style: const TextStyle(color: AppColors.muted, fontSize: 12))
          else if (pos?['battery'] != null) Text('🔋${pos!['battery']}%', style: const TextStyle(color: AppColors.muted, fontSize: 12)),
        ]),
        IconButton(icon: const Icon(Icons.call, color: AppColors.success), onPressed: () => launchUrl(Uri.parse('tel:${d['phone']}'))),
      ]),
    );
  }
}
