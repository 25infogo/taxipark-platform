// «Клиенты»: поиск по телефону или имени и карточка клиента — статистика поездок, частые адреса,
// последние заказы, бонусы, заметка операторов, блокировка (только администратор), заказ для клиента.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../op_state.dart';
import 'new_order_screen.dart';
import 'order_sheet.dart';

Future<void> openClients(BuildContext context) => Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => ChangeNotifierProvider.value(value: context.read<OpState>(), child: const ClientsScreen()),
    ));

Future<void> openClientCard(BuildContext context, String id) => Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => ChangeNotifierProvider.value(value: context.read<OpState>(), child: ClientCardScreen(id: id)),
    ));

String _dt(dynamic iso) {
  final d = DateTime.tryParse('${iso ?? ''}')?.toLocal();
  if (d == null) return '—';
  String two(int v) => v.toString().padLeft(2, '0');
  return '${two(d.day)}.${two(d.month)}.${d.year % 100} ${two(d.hour)}:${two(d.minute)}';
}

class ClientsScreen extends StatefulWidget {
  const ClientsScreen({super.key});
  @override
  State<ClientsScreen> createState() => _ClientsScreenState();
}

class _ClientsScreenState extends State<ClientsScreen> {
  final _q = TextEditingController();
  List<Map<String, dynamic>> _list = [];
  bool _loading = true, _more = false;
  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _q.dispose();
    super.dispose();
  }

  Future<void> _load({bool append = false}) async {
    setState(() => _loading = true);
    try {
      final r = await context.read<OpState>().api.get('/admin/clients', {
        if (_q.text.trim().isNotEmpty) 'search': _q.text.trim(),
        'offset': append ? _list.length : 0,
      }) as List;
      final items = [for (final x in r) Map<String, dynamic>.from(x)];
      if (!mounted) return;
      setState(() {
        _list = append ? [..._list, ...items] : items;
        _more = items.length >= 200;
      });
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(t('Клиенты'))),
        body: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: TextField(
              controller: _q,
              onChanged: (_) {
                _debounce?.cancel();
                _debounce = Timer(const Duration(milliseconds: 350), _load);
              },
              decoration: InputDecoration(prefixIcon: const Icon(Icons.search), hintText: t('Телефон или имя')),
            ),
          ),
          if (_loading && _list.isEmpty) const LinearProgressIndicator(minHeight: 2),
          Expanded(
            child: RefreshIndicator(
              onRefresh: _load,
              child: ListView.separated(
                padding: const EdgeInsets.fromLTRB(12, 0, 12, 24),
                itemCount: _list.length + (_more ? 1 : 0) + (_list.isEmpty && !_loading ? 1 : 0),
                separatorBuilder: (_, __) => const SizedBox(height: 6),
                itemBuilder: (_, i) {
                  if (_list.isEmpty) {
                    return Padding(padding: const EdgeInsets.all(24), child: Center(child: Text(t('Клиентов не найдено'), style: const TextStyle(color: AppColors.muted))));
                  }
                  if (i == _list.length) {
                    return TextButton(onPressed: _loading ? null : () => _load(append: true), child: Text(t('Показать ещё')));
                  }
                  final c = _list[i];
                  final blocked = c['blocked'] == true;
                  return Material(
                    color: AppColors.nightCard,
                    borderRadius: BorderRadius.circular(14),
                    child: ListTile(
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: AppColors.nightLine)),
                      onTap: () => openClientCard(context, c['id'] as String).then((_) => _load()),
                      leading: CircleAvatar(
                        backgroundColor: blocked ? const Color(0x33EF4444) : const Color(0x3322C55E),
                        child: Icon(blocked ? Icons.block : Icons.person, color: blocked ? AppColors.danger : AppColors.success),
                      ),
                      title: Text('${c['name'] ?? t('без имени')}', maxLines: 1, overflow: TextOverflow.ellipsis),
                      subtitle: Text(
                        '${c['phone']} · ${t('заказов {p0}', {'p0': c['orders']})}${blocked ? ' · ${t('заблокирован')}' : ''}',
                        style: TextStyle(color: blocked ? AppColors.danger : AppColors.muted, fontSize: 12.5),
                      ),
                      trailing: Text('★ ${c['rating']}', style: const TextStyle(color: AppColors.muted)),
                    ),
                  );
                },
              ),
            ),
          ),
        ]),
      );
}

class ClientCardScreen extends StatefulWidget {
  final String id;
  const ClientCardScreen({super.key, required this.id});
  @override
  State<ClientCardScreen> createState() => _ClientCardScreenState();
}

class _ClientCardScreenState extends State<ClientCardScreen> {
  Map<String, dynamic>? _c;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = Map<String, dynamic>.from(await context.read<OpState>().api.get('/admin/clients/${widget.id}'));
      if (mounted) setState(() { _c = r; _error = null; });
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
  }

  Future<String?> _ask(String title, String label, {String initial = '', TextInputType? keyboard, String ok = 'Сохранить'}) {
    final ctrl = TextEditingController(text: initial);
    return showDialog<String>(
      context: context,
      builder: (dctx) => AlertDialog(
        title: Text(title),
        content: TextField(controller: ctrl, autofocus: true, keyboardType: keyboard, maxLines: keyboard == null ? 3 : 1, decoration: InputDecoration(labelText: label)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dctx), child: Text(t('Назад'))),
          FilledButton(onPressed: () => Navigator.pop(dctx, ctrl.text), child: Text(t(ok))),
        ],
      ),
    );
  }

  Future<void> _act(Future<void> Function() fn, String done) async {
    try {
      await fn();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(done)));
      _load();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _note() async {
    final v = await _ask(t('Заметка операторов'), t('Видна при заказе по телефону'), initial: '${_c?['operatorNote'] ?? ''}');
    if (v == null) return;
    await _act(() => context.read<OpState>().api.patch('/admin/clients/${widget.id}/note', {'note': v}), t('Заметка сохранена'));
  }

  Future<void> _bonus() async {
    final v = await _ask(t('Бонусы клиенту'), t('Сколько начислить (минус — списать)'), keyboard: const TextInputType.numberWithOptions(signed: true), ok: 'Далее');
    if (v == null) return;
    final amount = int.tryParse(v.replaceAll(' ', ''));
    if (amount == null || amount == 0) {
      if (mounted) showError(context, t('Введите целое число, например 5000 или -2000'));
      return;
    }
    if (!mounted) return;
    final comment = await _ask(t('Комментарий'), t('Увидит клиент'), ok: 'Начислить');
    if (comment == null) return;
    await _act(() => context.read<OpState>().api.post('/admin/clients/${widget.id}/bonus', {'amount': amount, if (comment.trim().isNotEmpty) 'comment': comment.trim()}),
        t('Бонусы: {p0}', {'p0': amount > 0 ? '+$amount' : '$amount'}));
  }

  Future<void> _block(bool blocked) async {
    String? reason;
    if (blocked) {
      reason = await _ask(t('Заблокировать клиента?'), t('Причина (обязательно)'), ok: 'Заблокировать');
      if (reason == null) return;
    }
    if (!mounted) return;
    await _act(() => context.read<OpState>().api.patch('/admin/clients/${widget.id}', {'blocked': blocked, if (reason != null) 'reason': reason.trim()}),
        blocked ? t('Клиент заблокирован') : t('Клиент разблокирован'));
  }

  @override
  Widget build(BuildContext context) {
    final c = _c;
    final s = context.read<OpState>();
    if (c == null) {
      return Scaffold(
        appBar: AppBar(title: Text(t('Клиент'))),
        body: Center(child: _error != null ? Text(_error!, textAlign: TextAlign.center) : const CircularProgressIndicator()),
      );
    }
    final st = Map<String, dynamic>.from((c['stats'] as Map?) ?? const {});
    final blocked = c['blocked'] == true;
    return Scaffold(
      appBar: AppBar(title: Text('${c['name'] ?? t('Клиент')}'), actions: [
        IconButton(tooltip: t('Позвонить'), onPressed: () => launchUrl(Uri.parse('tel:${c['phone']}')), icon: const Icon(Icons.call, color: AppColors.success)),
      ]),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 24), children: [
          if (blocked)
            Container(
              padding: const EdgeInsets.all(12),
              margin: const EdgeInsets.only(bottom: 12),
              decoration: BoxDecoration(color: const Color(0x22EF4444), borderRadius: BorderRadius.circular(12), border: Border.all(color: const Color(0x88EF4444))),
              child: Text(
                [
                  t('Заблокирован {p0}', {'p0': _dt(c['blockedAt'])}),
                  if (c['blockedBy'] != null) '${c['blockedBy']}',
                  if (c['blockReason'] != null) '\n${t('Причина')}: ${c['blockReason']}',
                ].join(' · '),
                style: const TextStyle(color: Color(0xFFFCA5A5)),
              ),
            ),
          Text('${c['phone']} · ★ ${(c['rating'] as num?)?.toStringAsFixed(1) ?? '5.0'} · ${t('бонусы {p0}', {'p0': c['bonusBalance']})}',
              style: const TextStyle(fontSize: 15)),
          const SizedBox(height: 4),
          Text(t('С нами с {p0}', {'p0': _dt(c['createdAt'])}), style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
          const SizedBox(height: 12),
          GridView.count(
            crossAxisCount: 3,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            crossAxisSpacing: 8, mainAxisSpacing: 8, childAspectRatio: 1.6,
            children: [
              _Stat('${st['total'] ?? 0}', t('заказов')),
              _Stat('${st['completed'] ?? 0}', t('выполнено')),
              _Stat('${st['cancelledByClient'] ?? 0}', t('отменил сам'), warn: ((st['cancelledByClient'] ?? 0) as num) > 0),
              _Stat(sum(((st['spent'] ?? 0) as num).toInt()), t('потратил')),
              _Stat(sum(((st['avgCheck'] ?? 0) as num).toInt()), t('средний чек')),
              _Stat('${st['byOperator'] ?? 0}', t('через оператора')),
            ],
          ),
          const SizedBox(height: 12),
          Material(
            color: AppColors.nightCard,
            borderRadius: BorderRadius.circular(12),
            child: ListTile(
              leading: const Icon(Icons.sticky_note_2_outlined, color: Color(0xFF93C5FD)),
              title: Text(c['operatorNote'] != null ? '${c['operatorNote']}' : t('Добавить заметку операторов')),
              subtitle: Text(t('Видна при заказе по телефону'), style: const TextStyle(color: AppColors.muted, fontSize: 12)),
              trailing: const Icon(Icons.edit_outlined, size: 18),
              onTap: _note,
            ),
          ),
          const SizedBox(height: 12),
          Row(children: [
            Expanded(
              child: FilledButton.icon(
                style: FilledButton.styleFrom(backgroundColor: AppColors.success, minimumSize: const Size.fromHeight(46)),
                onPressed: blocked ? null : () => openNewOrder(context, phone: '${c['phone']}'),
                icon: const Icon(Icons.add),
                label: Text(t('Заказ')),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(child: OutlinedButton(style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(46)), onPressed: _bonus, child: Text(t('Бонусы')))),
            if (s.isAdmin) ...[
              const SizedBox(width: 8),
              Expanded(
                child: OutlinedButton(
                  style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(46), foregroundColor: blocked ? null : AppColors.danger,
                      side: BorderSide(color: blocked ? AppColors.nightLine : AppColors.danger)),
                  onPressed: () => _block(!blocked),
                  child: Text(blocked ? t('Разблок.') : t('Блок')),
                ),
              ),
            ],
          ]),
          if (((c['addresses'] as List?) ?? const []).isNotEmpty) ...[
            const SizedBox(height: 18),
            Text(t('Частые адреса'), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
            const SizedBox(height: 6),
            Wrap(spacing: 6, runSpacing: 6, children: [
              for (final a in c['addresses'] as List) Chip(label: Text('${a['address']} · ${a['n']}', style: const TextStyle(fontSize: 12.5))),
            ]),
          ],
          const SizedBox(height: 18),
          Text(t('Последние заказы'), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          if (((c['orders'] as List?) ?? const []).isEmpty) Text(t('Заказов нет'), style: const TextStyle(color: AppColors.muted)),
          for (final o in (c['orders'] as List? ?? const []))
            Card(
              color: AppColors.nightCard,
              margin: const EdgeInsets.only(bottom: 6),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: const BorderSide(color: AppColors.nightLine)),
              child: ListTile(
                dense: true,
                onTap: () => showOrderSheet(context, {
                  ...Map<String, dynamic>.from(o), 'clientPhone': c['phone'], 'clientName': c['name'], 'estimatedPrice': o['price'],
                }),
                title: Text('№${o['number']} · ${orderStatusLabel('${o['status']}')} · ${sum(((o['price'] ?? 0) as num).toInt())}'),
                subtitle: Text('${_dt(o['createdAt'])} · ${o['fromAddress']} → ${o['toAddress'] ?? t('по счётчику')}',
                    maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.muted)),
              ),
            ),
        ]),
      ),
    );
  }
}

class _Stat extends StatelessWidget {
  final String value, label;
  final bool warn;
  const _Stat(this.value, this.label, {this.warn = false});
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(8),
        decoration: BoxDecoration(color: AppColors.nightCard, borderRadius: BorderRadius.circular(12), border: Border.all(color: AppColors.nightLine)),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
          FittedBox(child: Text(value, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: warn ? AppColors.danger : null))),
          Text(label, style: const TextStyle(color: AppColors.muted, fontSize: 11.5), maxLines: 1, overflow: TextOverflow.ellipsis),
        ]),
      );
}
