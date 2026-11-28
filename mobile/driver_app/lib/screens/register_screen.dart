import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../driver_state.dart';

/// Анкета водителя: ФИО, водительское удостоверение, автомобиль.
class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key});
  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends State<RegisterScreen> {
  final _form = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _license = TextEditingController();
  final _brand = TextEditingController(text: 'Chevrolet');
  final _model = TextEditingController();
  final _color = TextEditingController();
  final _plate = TextEditingController();
  final _year = TextEditingController();

  String? _req(String? v) => (v == null || v.trim().isEmpty) ? t('Обязательное поле') : null;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(t('Анкета водителя')), actions: [
        TextButton(onPressed: () => context.read<DriverState>().logout(), child: Text(t('Выйти'))),
      ]),
      body: Form(
        key: _form,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          Text(t('После проверки документов диспетчер допустит вас к тарифам.'), style: TextStyle(color: AppColors.muted)),
          const SizedBox(height: 16),
          TextFormField(controller: _name, validator: _req, textCapitalization: TextCapitalization.words,
              decoration: InputDecoration(labelText: t('Фамилия и имя'))),
          const SizedBox(height: 10),
          TextFormField(controller: _license, validator: _req, textCapitalization: TextCapitalization.characters,
              decoration: InputDecoration(labelText: t('Серия и номер ВУ'), hintText: 'AA1234567')),
          const SizedBox(height: 22),
          Text(t('Автомобиль'), style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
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
          const SizedBox(height: 24),
          AsyncButton(label: t('Отправить на проверку'), onPressed: () async {
            if (!_form.currentState!.validate()) return;
            await context.read<DriverState>().register({
              'name': _name.text.trim(),
              'licenseNumber': _license.text.trim().toUpperCase(),
              'car': {
                'brand': _brand.text.trim(),
                'model': _model.text.trim(),
                'color': _color.text.trim(),
                'plate': _plate.text.trim().toUpperCase(),
                'year': int.parse(_year.text.trim()),
              },
            });
          }),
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
    final s = context.read<DriverState>();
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
