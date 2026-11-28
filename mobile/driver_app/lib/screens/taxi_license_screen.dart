import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../driver_state.dart';

/// Лицензия на такси: номер, срок действия и фото. После отправки лицензию проверяет оператор;
/// без подтверждённой и действующей лицензии выход на линию закрыт.
String _date(DateTime d) => '${d.day.toString().padLeft(2, '0')}.${d.month.toString().padLeft(2, '0')}.${d.year}';

class TaxiLicenseScreen extends StatefulWidget {
  const TaxiLicenseScreen({super.key});
  @override
  State<TaxiLicenseScreen> createState() => _TaxiLicenseScreenState();
}

class _TaxiLicenseScreenState extends State<TaxiLicenseScreen> {
  final _number = TextEditingController();
  DateTime? _expires;
  XFile? _photo;
  bool _editing = false;
  bool _sending = false;

  @override
  void initState() {
    super.initState();
    final s = context.read<DriverState>();
    s.refreshLicense().then((_) => _fill(s.license));
    _fill(s.license);
  }

  void _fill(Map<String, dynamic>? l) {
    if (!mounted || l == null) return;
    setState(() {
      _number.text = l['number'] ?? '';
      _expires = l['expiresAt'] != null ? DateTime.parse(l['expiresAt']).toLocal() : null;
      // форма открыта сразу, если лицензии нет, она отклонена или истекла
      _editing = l['status'] == null || l['status'] == 'REJECTED' || l['status'] == 'EXPIRED';
    });
  }

  Future<void> _pickPhoto() async {
    final source = await showModalBottomSheet<ImageSource>(context: context, builder: (ctx) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
      ListTile(leading: const Icon(Icons.photo_camera), title: Text(t('Сфотографировать')), onTap: () => Navigator.pop(ctx, ImageSource.camera)),
      ListTile(leading: const Icon(Icons.photo_library), title: Text(t('Выбрать из галереи')), onTap: () => Navigator.pop(ctx, ImageSource.gallery)),
    ])));
    if (source == null) return;
    final img = await ImagePicker().pickImage(source: source, maxWidth: 2000, imageQuality: 85);
    if (img != null) setState(() => _photo = img);
  }

  Future<void> _pickDate() async {
    final now = DateTime.now();
    final d = await showDatePicker(
      context: context,
      initialDate: _expires != null && _expires!.isAfter(now) ? _expires! : now.add(const Duration(days: 365)),
      firstDate: now,
      lastDate: now.add(const Duration(days: 365 * 15)),
      helpText: t('Действует до'),
    );
    if (d != null) setState(() => _expires = d);
  }

  Future<void> _submit() async {
    final s = context.read<DriverState>();
    final hasPhoto = s.license?['hasPhoto'] == true;
    if (_number.text.trim().length < 3) return showError(context, t('Укажите номер лицензии'));
    if (_expires == null) return showError(context, t('Укажите срок действия'));
    if (_photo == null && !hasPhoto) return showError(context, t('Сфотографируйте лицензию'));
    setState(() => _sending = true);
    try {
      await s.submitLicense(_number.text.trim(), _expires!, _photo?.path);
      if (!mounted) return;
      setState(() { _editing = false; _photo = null; });
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(t('Лицензия отправлена на проверку'))));
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.watch<DriverState>().license;
    final status = l?['status'] as String?;
    final days = l?['daysLeft'] as int?;
    final (color, icon, title) = switch (status) {
      'APPROVED' => (days != null && days <= 14 ? const Color(0xFFD97706) : AppColors.success, Icons.verified, t('Лицензия действует')),
      'PENDING' => (const Color(0xFFD97706), Icons.hourglass_top, t('На проверке у оператора')),
      'REJECTED' => (AppColors.danger, Icons.error, t('Лицензия отклонена')),
      'EXPIRED' => (AppColors.danger, Icons.event_busy, t('Срок лицензии истёк')),
      _ => (AppColors.ink, Icons.badge_outlined, t('Лицензия не загружена')),
    };
    return Scaffold(
      appBar: AppBar(title: Text(t('Лицензия на такси'))),
      body: l == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(padding: const EdgeInsets.all(16), children: [
              Container(
                padding: const EdgeInsets.all(16),
                decoration: BoxDecoration(color: color.withOpacity(0.1), borderRadius: BorderRadius.circular(16)),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(icon, color: color, size: 32),
                  const SizedBox(width: 12),
                  Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(title, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: color)),
                    if (l['number'] != null) Text('№ ${l['number']}', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
                    if (_expires != null)
                      Text('${t('Действует до')} ${_date(_expires!)}'
                          '${status == 'APPROVED' && days != null ? ' · ${t('осталось {p0} дн.', {'p0': days})}' : ''}'),
                    if (status == 'REJECTED' && l['comment'] != null) ...[
                      const SizedBox(height: 6),
                      Text('${t('Причина')}: ${l['comment']}', style: const TextStyle(color: AppColors.danger)),
                    ],
                    if (status == 'PENDING')
                      Text(t('Обычно проверка занимает до 1 рабочего дня. Мы пришлём уведомление.'), style: const TextStyle(color: AppColors.muted)),
                    if (status == 'APPROVED' && days != null && days <= 14)
                      Text(t('Продлите лицензию и загрузите новую заранее, чтобы не потерять доступ к заказам.'),
                          style: const TextStyle(color: Color(0xFFD97706))),
                  ])),
                ]),
              ),
              if (l['blockReason'] != null && status != 'PENDING') ...[
                const SizedBox(height: 10),
                Text(l['blockReason'], style: const TextStyle(color: AppColors.muted)),
              ],
              const SizedBox(height: 16),
              if (!_editing)
                OutlinedButton.icon(
                  icon: const Icon(Icons.refresh),
                  label: Text(status == 'APPROVED' ? t('Загрузить продлённую лицензию') : t('Изменить данные')),
                  onPressed: () => setState(() => _editing = true),
                )
              else ...[
                TextField(
                  controller: _number,
                  textCapitalization: TextCapitalization.characters,
                  decoration: InputDecoration(labelText: t('Номер лицензии'), hintText: t('как указано в лицензии')),
                ),
                const SizedBox(height: 12),
                InkWell(
                  onTap: _pickDate,
                  borderRadius: BorderRadius.circular(14),
                  child: InputDecorator(
                    decoration: InputDecoration(labelText: t('Действует до'), suffixIcon: const Icon(Icons.calendar_today)),
                    child: Text(_expires == null ? t('Выберите дату') : _date(_expires!)),
                  ),
                ),
                const SizedBox(height: 12),
                InkWell(
                  onTap: _pickPhoto,
                  borderRadius: BorderRadius.circular(16),
                  child: Container(
                    height: 150,
                    decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(16),
                        border: Border.all(color: const Color(0xFFE0E0E0))),
                    child: Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
                      Icon(_photo != null ? Icons.check_circle : Icons.add_a_photo_outlined,
                          size: 36, color: _photo != null ? AppColors.success : AppColors.ink),
                      const SizedBox(height: 6),
                      Text(_photo != null ? t('Фото выбрано — нажмите, чтобы переснять')
                          : (l['hasPhoto'] == true ? t('Фото загружено. Нажмите, чтобы заменить') : t('Сфотографируйте лицензию'))),
                    ])),
                  ),
                ),
                const SizedBox(height: 8),
                Text(t('Снимайте при хорошем освещении: номер, ФИО и срок действия должны читаться.'),
                    style: const TextStyle(color: AppColors.muted, fontSize: 13)),
                const SizedBox(height: 16),
                ElevatedButton(
                  onPressed: _sending ? null : _submit,
                  child: _sending ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2)) : Text(t('Отправить на проверку')),
                ),
              ],
            ]),
    );
  }
}
