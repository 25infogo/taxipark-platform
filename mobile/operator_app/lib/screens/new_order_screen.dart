// Заказ по телефону в приложении оператора: те же возможности, что в панели —
// кто звонит (имя, активные заказы, заметка), подсказки адреса (справочник, прошлые заказы, карта),
// точка на карте, цена по тарифам до создания, подъезд, оплата, комментарий.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../op_state.dart';
import 'map_pick_screen.dart';

/// «91 156 05 22», «998911560522» → «+998911560522».
String normalizePhone(String v) {
  final d = v.replaceAll(RegExp(r'\D'), '');
  if (d.length == 9) return '+998$d';
  if (d.length == 12 && d.startsWith('998')) return '+$d';
  return v.trim();
}

bool phoneOk(String v) => RegExp(r'^\+998\d{9}$').hasMatch(v);

Future<void> openNewOrder(BuildContext context, {String? phone}) => Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => ChangeNotifierProvider.value(value: context.read<OpState>(), child: NewOrderScreen(phone: phone)),
    ));

class NewOrderScreen extends StatefulWidget {
  final String? phone;
  const NewOrderScreen({super.key, this.phone});
  @override
  State<NewOrderScreen> createState() => _NewOrderScreenState();
}

class _NewOrderScreenState extends State<NewOrderScreen> {
  late final _phone = TextEditingController(text: widget.phone ?? '+998 ');
  final _name = TextEditingController();
  final _entrance = TextEditingController();
  final _comment = TextEditingController();
  GeoPoint? _from, _to;
  Map<String, dynamic>? _lookup;
  Map<String, dynamic>? _estimate;
  List<Map<String, dynamic>> _tariffs = [];
  String? _tariffId;
  String _payment = 'CASH';
  bool _saving = false;
  String _lastPhone = '';

  OpState get _s => context.read<OpState>();

  @override
  void initState() {
    super.initState();
    _phone.addListener(_onPhone);
    _loadTariffs();
    if (widget.phone != null) WidgetsBinding.instance.addPostFrameCallback((_) => _onPhone());
  }

  @override
  void dispose() {
    for (final c in [_phone, _name, _entrance, _comment]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _loadTariffs() async {
    try {
      final r = await _s.api.get('/tariffs') as List;
      if (!mounted) return;
      setState(() {
        _tariffs = [for (final x in r) Map<String, dynamic>.from(x)];
        _tariffId ??= _tariffs.isNotEmpty ? _tariffs.first['id'] as String : null;
      });
    } catch (_) {}
  }

  Future<void> _onPhone() async {
    final p = normalizePhone(_phone.text);
    if (p == _lastPhone) return;
    _lastPhone = p;
    if (!phoneOk(p)) {
      if (_lookup != null) setState(() => _lookup = null);
      return;
    }
    try {
      final r = Map<String, dynamic>.from(await _s.api.get('/admin/clients/lookup', {'phone': p}));
      if (!mounted || _lastPhone != p) return;
      setState(() {
        _lookup = r;
        final name = r['client']?['name'];
        if (name is String && _name.text.isEmpty) _name.text = name;
        if (_payment == 'CARD' && r['client']?['card'] == null) _payment = 'CASH';
      });
    } catch (_) {}
  }

  Future<void> _estimatePrice() async {
    if (_from == null) {
      setState(() => _estimate = null);
      return;
    }
    try {
      final r = Map<String, dynamic>.from(await _s.api.post('/orders/estimate', {'from': _from!.toJson(), if (_to != null) 'to': _to!.toJson()}));
      if (mounted) setState(() => _estimate = r);
    } catch (_) {
      if (mounted) setState(() => _estimate = null);
    }
  }

  Map<String, dynamic>? _priceOf(String id) =>
      ((_estimate?['tariffs'] as List?) ?? const []).cast<Map>().map(Map<String, dynamic>.from).where((t) => t['tariffId'] == id).firstOrNull;

  Future<void> _pick(bool from) async {
    final p = await Navigator.of(context).push<GeoPoint>(MaterialPageRoute(
      builder: (_) => AddressSearchScreen(title: from ? t('Откуда') : t('Куда'), recent: _recent, start: from ? _from : _to),
    ));
    if (p == null || !mounted) return;
    setState(() => from ? _from = p : _to = p);
    _estimatePrice();
  }

  List<GeoPoint> get _recent => [
        for (final r in ((_lookup?['recent'] as List?) ?? const []))
          GeoPoint('${r['address']}', (r['lat'] as num).toDouble(), (r['lng'] as num).toDouble()),
      ];

  Future<void> _submit() async {
    final phone = normalizePhone(_phone.text);
    if (!phoneOk(phone)) return showError(context, t('Телефон клиента: +998 и 9 цифр'));
    if (_from == null) return showError(context, t('Укажите, откуда забрать клиента'));
    if (_tariffId == null) return showError(context, t('Нет активных тарифов'));
    setState(() => _saving = true);
    final nav = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final o = await _s.createOrder({
        'phone': phone,
        if (_name.text.trim().isNotEmpty) 'name': _name.text.trim(),
        'from': _from!.toJson(),
        if (_to != null) 'to': _to!.toJson(),
        'tariffId': _tariffId,
        'paymentMethod': _payment,
        if (_entrance.text.trim().isNotEmpty) 'entrance': _entrance.text.trim(),
        if (_comment.text.trim().isNotEmpty) 'comment': _comment.text.trim(),
      });
      nav.pop();
      messenger.showSnackBar(SnackBar(content: Text(t('Заказ №{p0} создан, идёт поиск машины', {'p0': o['number']}))));
    } catch (e) {
      if (mounted) {
        setState(() => _saving = false);
        showError(context, e);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final client = _lookup?['client'] as Map?;
    final active = (_lookup?['active'] as List?) ?? const [];
    final blocked = client?['blocked'] == true;
    final chosen = _tariffId == null ? null : _priceOf(_tariffId!);
    return Scaffold(
      appBar: AppBar(title: Text(t('Заказ по телефону'))),
      body: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 24), children: [
        TextField(
          controller: _phone,
          keyboardType: TextInputType.phone,
          autofocus: widget.phone == null,
          decoration: InputDecoration(labelText: t('Телефон клиента'), prefixIcon: const Icon(Icons.phone)),
        ),
        if (_lookup != null) ...[
          const SizedBox(height: 8),
          _InfoBox(children: [
            Text(client == null
                ? t('Новый клиент — будет зарегистрирован при создании заказа')
                : t('{p0}: {p1} · заказов {p2} · ★{p3}', {
                    'p0': client['role'] == 'CLIENT' ? t('Постоянный клиент') : t('Номер сотрудника или водителя'),
                    'p1': client['name'] ?? t('без имени'), 'p2': client['orders'], 'p3': client['rating'],
                  })),
            if (blocked)
              _Warn(t('Клиент заблокирован — заказ создать нельзя{p0}', {'p0': client?['blockReason'] != null ? '. ${t('Причина')}: ${client!['blockReason']}' : ''}), danger: true),
            for (final a in active)
              _Warn(t('Уже есть заказ №{p0} ({p1}) — будет отправлена ещё одна машина', {'p0': a['number'], 'p1': orderStatusLabel('${a['status']}')})),
            if (client?['operatorNote'] != null) _Warn(t('Заметка: {p0}', {'p0': client!['operatorNote']}), color: const Color(0xFF93C5FD)),
          ]),
        ],
        const SizedBox(height: 12),
        TextField(controller: _name, decoration: InputDecoration(labelText: t('Имя'), prefixIcon: const Icon(Icons.person_outline))),
        const SizedBox(height: 12),
        _AddressTile(label: t('Откуда'), value: _from, color: AppColors.success, onTap: () => _pick(true)),
        const SizedBox(height: 8),
        TextField(controller: _entrance, decoration: InputDecoration(labelText: t('Подъезд, ориентир'), prefixIcon: const Icon(Icons.door_front_door_outlined))),
        const SizedBox(height: 8),
        _AddressTile(
          label: t('Куда'), value: _to, color: AppColors.route, hint: t('можно не указывать — по счётчику'), onTap: () => _pick(false),
          onClear: _to == null ? null : () { setState(() => _to = null); _estimatePrice(); },
        ),
        const SizedBox(height: 16),
        Text(t('Тариф'), style: const TextStyle(fontWeight: FontWeight.w700)),
        const SizedBox(height: 6),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final tr in _tariffs)
            ChoiceChip(
              selected: tr['id'] == _tariffId,
              selectedColor: const Color(0x3322C55E),
              onSelected: (_) => setState(() => _tariffId = tr['id'] as String),
              label: Text('${tr['name']}${_priceOf(tr['id'] as String) != null ? ' · ${sum(((_priceOf(tr['id'] as String)!['priceWithDiscount'] ?? _priceOf(tr['id'] as String)!['price']) as num).toInt())}' : ''}'),
            ),
        ]),
        const SizedBox(height: 14),
        Text(t('Оплата'), style: const TextStyle(fontWeight: FontWeight.w700)),
        const SizedBox(height: 6),
        Wrap(spacing: 8, children: [
          ChoiceChip(selected: _payment == 'CASH', selectedColor: const Color(0x3322C55E), onSelected: (_) => setState(() => _payment = 'CASH'), label: Text(t('Наличные'))),
          if (client?['card'] != null)
            ChoiceChip(
              selected: _payment == 'CARD', selectedColor: const Color(0x3322C55E), onSelected: (_) => setState(() => _payment = 'CARD'),
              label: Text(t('Карта {p0}', {'p0': client!['card']})),
            ),
        ]),
        const SizedBox(height: 12),
        TextField(controller: _comment, decoration: InputDecoration(labelText: t('Комментарий водителю'), prefixIcon: const Icon(Icons.chat_bubble_outline))),
        const SizedBox(height: 16),
        if (chosen != null)
          Text(
            '${sum(((chosen['priceWithDiscount'] ?? chosen['price']) as num).toInt())} · ${km(((_estimate!['distanceM'] ?? 0) as num).toInt())} · ~${(((_estimate!['durationS'] ?? 60) as num) / 60).ceil()} ${t('мин')}'
            '${_to == null ? ' · ${t('итог по счётчику')}' : ''}',
            style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
          )
        else
          Text(t('Цена появится после выбора точки «Откуда»'), style: const TextStyle(color: AppColors.muted)),
        const SizedBox(height: 12),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: AppColors.success, minimumSize: const Size.fromHeight(52)),
          onPressed: _saving || blocked ? null : _submit,
          child: Text(_saving ? t('Создаю…') : t('Создать заказ'), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
        ),
      ]),
    );
  }
}

class _InfoBox extends StatelessWidget {
  final List<Widget> children;
  const _InfoBox({required this.children});
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: AppColors.nightCard, borderRadius: BorderRadius.circular(12), border: Border.all(color: AppColors.nightLine)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: children),
      );
}

class _Warn extends StatelessWidget {
  final String text;
  final bool danger;
  final Color? color;
  const _Warn(this.text, {this.danger = false, this.color});
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 6),
        child: Text(text, style: TextStyle(color: color ?? (danger ? AppColors.danger : const Color(0xFFF59E0B)), fontSize: 13)),
      );
}

class _AddressTile extends StatelessWidget {
  final String label;
  final GeoPoint? value;
  final Color color;
  final String? hint;
  final VoidCallback onTap;
  final VoidCallback? onClear;
  const _AddressTile({required this.label, required this.value, required this.color, required this.onTap, this.hint, this.onClear});
  @override
  Widget build(BuildContext context) => Material(
        color: AppColors.nightCard,
        borderRadius: BorderRadius.circular(14),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: onTap,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(borderRadius: BorderRadius.circular(14), border: Border.all(color: AppColors.nightLine)),
            child: Row(children: [
              Icon(Icons.circle, size: 12, color: color),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(label, style: const TextStyle(color: AppColors.muted, fontSize: 12)),
                  Text(value?.address ?? hint ?? t('Выберите адрес'),
                      maxLines: 2, overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 15, fontWeight: value != null ? FontWeight.w600 : FontWeight.w400, color: value != null ? null : AppColors.muted)),
                ]),
              ),
              if (onClear != null) IconButton(onPressed: onClear, icon: const Icon(Icons.close, size: 18)) else const Icon(Icons.chevron_right),
            ]),
          ),
        ),
      );
}

/// Поиск адреса: частые адреса клиента, подсказки (справочник мест, прошлые заказы, карта) и выбор на карте.
class AddressSearchScreen extends StatefulWidget {
  final String title;
  final List<GeoPoint> recent;
  final GeoPoint? start;
  const AddressSearchScreen({super.key, required this.title, this.recent = const [], this.start});
  @override
  State<AddressSearchScreen> createState() => _AddressSearchScreenState();
}

class _AddressSearchScreenState extends State<AddressSearchScreen> {
  final _q = TextEditingController();
  List<Map<String, dynamic>> _items = [];
  String? _error;
  bool _busy = false;
  Timer? _debounce;
  int _seq = 0;

  static const _source = {'place': 'справочник', 'history': 'был в заказах', 'osm': 'карта', 'google': 'Google'};

  @override
  void dispose() {
    _debounce?.cancel();
    _q.dispose();
    super.dispose();
  }

  void _onChanged(String v) {
    _debounce?.cancel();
    if (v.trim().length < 2) {
      setState(() { _items = []; _error = null; });
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 300), () async {
      final my = ++_seq;
      setState(() => _busy = true);
      try {
        final r = Map<String, dynamic>.from(await context.read<OpState>().api.get('/admin/address-suggest', {'q': v.trim()}));
        if (!mounted || my != _seq) return;
        setState(() {
          _items = [for (final x in (r['items'] as List? ?? const [])) Map<String, dynamic>.from(x)];
          _error = r['error'] as String?;
        });
      } catch (e) {
        if (mounted && my == _seq) setState(() => _error = e.toString());
      } finally {
        if (mounted && my == _seq) setState(() => _busy = false);
      }
    });
  }

  Future<void> _choose(Map<String, dynamic> s) async {
    final nav = Navigator.of(context);
    if (s['lat'] != null && s['lng'] != null) {
      return nav.pop(GeoPoint('${s['title']}', (s['lat'] as num).toDouble(), (s['lng'] as num).toDouble()));
    }
    if (s['placeId'] != null) {
      try {
        final r = Map<String, dynamic>.from(await context.read<OpState>().api.get('/geo/place/${Uri.encodeComponent('${s['placeId']}')}'));
        nav.pop(GeoPoint('${s['title'] ?? r['address']}', (r['lat'] as num).toDouble(), (r['lng'] as num).toDouble()));
      } catch (e) {
        if (mounted) showError(context, e);
      }
    }
  }

  Future<void> _onMap() async {
    final p = await Navigator.of(context).push<GeoPoint>(MaterialPageRoute(builder: (_) => MapPickScreen(title: widget.title, start: widget.start)));
    if (p != null && mounted) Navigator.of(context).pop(p);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(widget.title)),
        body: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
            child: TextField(
              controller: _q,
              autofocus: true,
              onChanged: _onChanged,
              decoration: InputDecoration(
                prefixIcon: const Icon(Icons.search),
                hintText: t('Улица, дом, ориентир, махалля'),
                suffixIcon: _busy ? const Padding(padding: EdgeInsets.all(14), child: SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))) : null,
              ),
            ),
          ),
          ListTile(
            leading: const Icon(Icons.map_outlined, color: AppColors.accent),
            title: Text(t('Указать на карте')),
            onTap: _onMap,
          ),
          if (_error != null && _items.isEmpty)
            Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Text(_error!, style: const TextStyle(color: AppColors.danger, fontSize: 12.5))),
          Expanded(
            child: ListView(children: [
              if (_q.text.trim().length < 2 && widget.recent.isNotEmpty) ...[
                Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 4), child: Text(t('Частые адреса клиента'), style: const TextStyle(color: AppColors.muted))),
                for (final r in widget.recent)
                  ListTile(leading: const Icon(Icons.history), title: Text(r.address), onTap: () => Navigator.of(context).pop(r)),
              ],
              for (final s in _items)
                ListTile(
                  leading: Icon(s['source'] == 'history' ? Icons.history : s['source'] == 'place' ? Icons.star_outline : Icons.place_outlined),
                  title: Text('${s['title']}'),
                  subtitle: Text([s['subtitle'], _source[s['source']]].where((x) => x != null && '$x'.isNotEmpty).join(' · '),
                      style: const TextStyle(color: AppColors.muted)),
                  onTap: () => _choose(s),
                ),
              if (_q.text.trim().length >= 2 && _items.isEmpty && !_busy)
                Padding(
                  padding: const EdgeInsets.all(16),
                  child: Text(t('Ничего не найдено. Укажите точку на карте.'), style: const TextStyle(color: AppColors.muted)),
                ),
            ]),
          ),
        ]),
      );
}
