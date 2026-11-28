import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../driver_state.dart';

/// Фильтры заказов, режим «Домой», цепочка заказов, голос и ночная карта.
class FiltersScreen extends StatefulWidget {
  const FiltersScreen({super.key});
  @override
  State<FiltersScreen> createState() => _FiltersScreenState();
}

class _FiltersScreenState extends State<FiltersScreen> {
  late final DriverState s = context.read<DriverState>();
  late double _pickup = ((s.filters['maxPickupM'] ?? 0) as num).toDouble();
  late final _minPrice = TextEditingController(text: s.filters['minPrice']?.toString() ?? '');
  late final Set<String> _payments = {...((s.filters['payments'] as List?)?.cast<String>() ?? ['CASH', 'CARD'])};
  late final Set<String> _classes = {...((s.filters['classes'] as List?)?.cast<String>() ?? [])};
  late Map<String, dynamic>? _home = s.filters['home'] == null ? null : Map<String, dynamic>.from(s.filters['home']);
  late bool _chain = s.chainEnabled;

  List<String> get _carClasses => ((s.driver?['car']?['classes'] as List?) ?? []).cast<String>();

  static String className(String c) => switch (c) {
        'ECONOMY' => t('Эконом'), 'COMFORT' => t('Комфорт'), 'BUSINESS' => t('Бизнес'),
        'MINIVAN' => t('Минивэн'), 'DELIVERY' => t('Доставка'), _ => c,
      };

  Future<void> _setHomeHere() async {
    final p = s.position;
    if (p == null) throw ApiException(0, t('Нет геопозиции'));
    final addr = await MapService.addressAt(p.latitude, p.longitude);
    setState(() => _home = {'on': true, 'lat': p.latitude, 'lng': p.longitude, 'address': addr ?? t('Дом')});
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(t('Фильтры заказов'))),
        body: ListView(padding: const EdgeInsets.all(16), children: [
          Text(t('Дальность подачи'), style: const TextStyle(fontWeight: FontWeight.w600)),
          Slider(value: _pickup, min: 0, max: 10000, divisions: 20,
              label: _pickup == 0 ? t('без ограничений') : km(_pickup.round()), onChanged: (v) => setState(() => _pickup = v)),
          Text(_pickup == 0 ? t('Без ограничений') : '${t('Не дальше')} ${km(_pickup.round())}', style: const TextStyle(color: AppColors.muted)),
          const SizedBox(height: 16),
          TextField(controller: _minPrice, keyboardType: TextInputType.number,
              decoration: InputDecoration(labelText: t('Минимальная стоимость заказа, сум'))),
          const SizedBox(height: 16),
          Text(t('Оплата'), style: const TextStyle(fontWeight: FontWeight.w600)),
          Wrap(spacing: 8, children: [
            for (final p in ['CASH', 'CARD'])
              FilterChip(label: Text(p == 'CASH' ? t('Наличные') : t('Безналичные')), selected: _payments.contains(p),
                  onSelected: (v) => setState(() { v ? _payments.add(p) : _payments.remove(p); })),
          ]),
          if (_carClasses.length > 1) ...[
            const SizedBox(height: 16),
            Text(t('Тарифы'), style: const TextStyle(fontWeight: FontWeight.w600)),
            Wrap(spacing: 8, children: [
              for (final c in _carClasses)
                FilterChip(label: Text(className(c)), selected: _classes.isEmpty || _classes.contains(c), onSelected: (v) => setState(() {
                  if (_classes.isEmpty) _classes.addAll(_carClasses);
                  v ? _classes.add(c) : _classes.remove(c);
                })),
            ]),
          ],
          const Divider(height: 32),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(t('Режим «Домой»')),
            subtitle: Text(_home == null ? t('Только заказы в сторону дома') : '${_home!['address']}'),
            value: _home?['on'] == true,
            onChanged: (v) async {
              if (v && _home == null) {
                try { await _setHomeHere(); } catch (e) { if (context.mounted) showError(context, e); }
              } else {
                setState(() => _home = _home == null ? null : {..._home!, 'on': v});
              }
            },
          ),
          TextButton.icon(icon: const Icon(Icons.home_outlined), label: Text(t('Мой дом — здесь')),
              onPressed: () => _setHomeHere().catchError((e) => showError(context, e))),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(t('Цепочка заказов')),
            subtitle: Text(t('Получать следующий заказ рядом с точкой высадки до завершения поездки')),
            value: _chain,
            onChanged: (v) => setState(() => _chain = v),
          ),
          const Divider(height: 32),
          SwitchListTile(contentPadding: EdgeInsets.zero, title: Text(t('Озвучивать заказы')), value: s.voice,
              onChanged: (v) { s.setVoice(v); setState(() {}); }),
          SwitchListTile(contentPadding: EdgeInsets.zero, title: Text(t('Ночная карта')), value: s.nightMap,
              onChanged: (v) { s.setNightMap(v); setState(() {}); }),
          const SizedBox(height: 16),
          AsyncButton(label: t('Сохранить'), onPressed: () async {
            await s.saveFilters({
              if (_pickup > 0) 'maxPickupM': _pickup.round(),
              if (int.tryParse(_minPrice.text) != null && int.parse(_minPrice.text) > 0) 'minPrice': int.parse(_minPrice.text),
              if (_payments.length == 1) 'payments': _payments.toList(),
              if (_classes.isNotEmpty && _classes.length < _carClasses.length) 'classes': _classes.toList(),
              if (_home != null) 'home': _home,
            }, _chain);
            if (context.mounted) Navigator.pop(context);
          }),
        ]),
      );
}
