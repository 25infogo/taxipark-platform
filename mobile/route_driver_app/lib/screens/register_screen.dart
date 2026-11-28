import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../route_state.dart';

/// Анкета водителя «Маршрута»: ФИО, ВУ, автомобиль, число пассажирских мест и желаемые услуги.
/// Услуги и линию окончательно назначает оператор в панели (карточка водителя → «Услуги»).
class RouteRegisterScreen extends StatefulWidget {
  const RouteRegisterScreen({super.key});
  @override
  State<RouteRegisterScreen> createState() => _RouteRegisterScreenState();
}

class _RouteRegisterScreenState extends State<RouteRegisterScreen> {
  final _form = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _license = TextEditingController();
  final _brand = TextEditingController(text: 'Chevrolet');
  final _model = TextEditingController();
  final _color = TextEditingController();
  final _plate = TextEditingController();
  final _year = TextEditingController();
  int _seats = 4;
  final _services = <String>{'INTERCITY'};

  String? _req(String? v) => (v == null || v.trim().isEmpty) ? t('Обязательное поле') : null;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(t('Анкета водителя')), actions: [
        TextButton(onPressed: () => context.read<RouteState>().logout(), child: Text(t('Выйти'))),
      ]),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          Text(t('После проверки документов оператор подключит межгород или линию.'), style: const TextStyle(color: AppColors.muted)),
          const SizedBox(height: 16),
          Text(t('Чем хотите заниматься'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
          CheckboxListTile(
            contentPadding: EdgeInsets.zero,
            value: _services.contains('INTERCITY'),
            title: Text(t('Межгород')),
            subtitle: Text(t('Рейсы между городами, например Ташкент — Бухара, продажа по местам')),
            onChanged: (v) => setState(() => v! ? _services.add('INTERCITY') : _services.remove('INTERCITY')),
          ),
          CheckboxListTile(
            contentPadding: EdgeInsets.zero,
            value: _services.contains('LINE'),
            title: Text(t('Городская линия')),
            subtitle: Text(t('Постоянный маршрут с остановками внутри города. Только машины на 7 и больше пассажирских мест')),
            onChanged: (v) => setState(() => v! ? _services.add('LINE') : _services.remove('LINE')),
          ),
          const SizedBox(height: 12),
          TextFormField(controller: _name, validator: _req, textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(labelText: t('Фамилия и имя'))),
          const SizedBox(height: 10),
          TextFormField(controller: _license, validator: _req, textCapitalization: TextCapitalization.characters,
              decoration: InputDecoration(labelText: t('Серия и номер ВУ'), hintText: 'AA1234567')),
          const SizedBox(height: 22),
          Text(t('Автомобиль'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
          const SizedBox(height: 10),
          Row(children: [
            Expanded(child: TextFormField(controller: _brand, validator: _req, decoration: InputDecoration(labelText: t('Марка')))),
            const SizedBox(width: 10),
            Expanded(child: TextFormField(controller: _model, validator: _req, decoration: InputDecoration(labelText: t('Модель'), hintText: 'Cobalt'))),
          ]),
          const SizedBox(height: 10),
          Row(children: [
            Expanded(child: TextFormField(controller: _color, validator: _req, decoration: InputDecoration(labelText: t('Цвет')))),
            const SizedBox(width: 10),
            Expanded(
              child: TextFormField(
                controller: _year,
                keyboardType: TextInputType.number,
                decoration: InputDecoration(labelText: t('Год выпуска')),
                validator: (v) {
                  final y = int.tryParse(v ?? '');
                  return y == null || y < 1995 || y > DateTime.now().year + 1 ? t('Некорректный год') : null;
                },
              ),
            ),
          ]),
          const SizedBox(height: 10),
          TextFormField(
            controller: _plate,
            textCapitalization: TextCapitalization.characters,
            decoration: InputDecoration(labelText: t('Госномер'), hintText: '80 A 123 BA'),
            validator: (v) => RegExp(r'^[0-9A-Za-z ]{6,12}$').hasMatch(v?.trim() ?? '') ? null : t('Формат: 80 A 123 BA'),
          ),
          const SizedBox(height: 16),
          Row(children: [
            Expanded(child: Text(t('Мест для пассажиров'), style: const TextStyle(fontSize: 16))),
            IconButton(onPressed: _seats > 1 ? () => setState(() => _seats--) : null, icon: const Icon(Icons.remove_circle_outline)),
            Text('$_seats', style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
            IconButton(onPressed: _seats < 20 ? () => setState(() => _seats++) : null, icon: const Icon(Icons.add_circle_outline)),
          ]),
          Text(t('Без водителя. Обычная легковая — 4 места, минивэн — 6–7.'), style: const TextStyle(color: AppColors.muted)),
          const SizedBox(height: 24),
          AsyncButton(
            label: t('Отправить на проверку'),
            onPressed: _services.isEmpty
                ? null
                : () async {
                    if (!_form.currentState!.validate()) return;
                    // линия — только вместительные машины; окончательно проверяет сервер (порог задаёт оператор)
                    if (_services.contains('LINE') && _seats < 7) {
                      throw ApiException(0, t('Городская линия — только для машин на 7 и больше мест. Уберите «Городская линия» или укажите верное число мест'));
                    }
                    await context.read<RouteState>().register({
                      'name': _name.text.trim(),
                      'licenseNumber': _license.text.trim().toUpperCase(),
                      'services': _services.toList(),
                      'car': {
                        'brand': _brand.text.trim(),
                        'model': _model.text.trim(),
                        'color': _color.text.trim(),
                        'plate': _plate.text.trim().toUpperCase(),
                        'year': int.parse(_year.text.trim()),
                        'seats': _seats,
                      },
                    });
                  },
          ),
        ]),
      ),
    );
  }
}

/// Анкета на проверке или аккаунт заблокирован.
class PendingScreen extends StatelessWidget {
  final bool blocked;
  const PendingScreen({super.key, this.blocked = false});
  @override
  Widget build(BuildContext context) {
    final s = context.read<RouteState>();
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const Spacer(),
            Icon(blocked ? Icons.block : Icons.hourglass_top, size: 72, color: blocked ? AppColors.danger : AppColors.accentDark),
            const SizedBox(height: 16),
            Text(blocked ? t('Доступ ограничен') : t('Анкета на проверке'), textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w700)),
            const SizedBox(height: 8),
            Text(blocked
                ? t('Свяжитесь с таксопарком, чтобы узнать причину.')
                : t('Подъедьте в офис таксопарка с документами (ВУ, техпаспорт) для осмотра автомобиля.'),
                textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
            const Spacer(),
            AsyncButton(label: t('Проверить статус'), onPressed: s.init),
            TextButton(onPressed: s.logout, child: Text(t('Выйти'))),
          ]),
        ),
      ),
    );
  }
}
