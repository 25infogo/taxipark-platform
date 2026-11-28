import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../driver_state.dart';
import 'taxi_license_screen.dart';

/// Фото документов и автомобиля: проверка оператором без визита в офис.
class DocumentsScreen extends StatefulWidget {
  const DocumentsScreen({super.key});
  @override
  State<DocumentsScreen> createState() => _DocumentsScreenState();
}

class _DocumentsScreenState extends State<DocumentsScreen> {
  Map<String, dynamic>? _data;
  final Set<String> _uploading = {};

  static String title(String t0) => switch (t0) {
        'LICENSE_FRONT' => t('Водительское удостоверение — лицевая сторона'),
        'LICENSE_BACK' => t('Водительское удостоверение — оборот'),
        'TECH_PASSPORT_FRONT' => t('Техпаспорт — лицевая сторона'),
        'TECH_PASSPORT_BACK' => t('Техпаспорт — оборот'),
        'CAR_FRONT' => t('Автомобиль спереди (с номером)'),
        'CAR_BACK' => t('Автомобиль сзади (с номером)'),
        'CAR_LEFT' => t('Автомобиль слева'),
        'CAR_RIGHT' => t('Автомобиль справа'),
        'CAR_INTERIOR' => t('Салон'),
        'SELFIE' => t('Селфи с удостоверением в руке'),
        _ => t0,
      };

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final r = await context.read<Api>().get('/driver/documents');
    if (mounted) setState(() => _data = Map<String, dynamic>.from(r));
  }

  Future<void> _shoot(String type) async {
    final source = await showModalBottomSheet<ImageSource>(context: context, builder: (ctx) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
      ListTile(leading: const Icon(Icons.photo_camera), title: Text(t('Сфотографировать')), onTap: () => Navigator.pop(ctx, ImageSource.camera)),
      ListTile(leading: const Icon(Icons.photo_library), title: Text(t('Выбрать из галереи')), onTap: () => Navigator.pop(ctx, ImageSource.gallery)),
    ])));
    if (source == null) return;
    // сжатие на устройстве: документ читаем, а загрузка быстрая даже по 3G
    final img = await ImagePicker().pickImage(source: source, maxWidth: 1800, imageQuality: 82);
    if (img == null || !mounted) return;
    setState(() => _uploading.add(type));
    try {
      await context.read<Api>().upload('/driver/documents/$type', img.path);
      await _load();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _uploading.remove(type));
    }
  }

  @override
  Widget build(BuildContext context) {
    final d = _data;
    final docs = {for (final x in (d?['documents'] as List? ?? [])) x['type'] as String: Map<String, dynamic>.from(x)};
    final types = [...((d?['required'] as List?)?.cast<String>() ?? []), 'TECH_PASSPORT_BACK', 'CAR_INTERIOR'];
    return Scaffold(
      appBar: AppBar(title: Text(t('Документы'))),
      body: d == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(padding: const EdgeInsets.all(12), children: [
              Text(t('Сфотографируйте документы при хорошем освещении, без бликов. Проверка занимает до 1 рабочего дня.'),
                  style: const TextStyle(color: AppColors.muted)),
              const SizedBox(height: 8),
              Card(
                elevation: 0,
                color: const Color(0xFFFFF8D6),
                child: ListTile(
                  leading: const Icon(Icons.verified_outlined),
                  title: Text(t('Лицензия на такси')),
                  subtitle: Text(context.watch<DriverState>().license?['blockReason'] ?? t('Действует')),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const TaxiLicenseScreen())),
                ),
              ),
              for (final type in types.toSet().where((x) => x != 'TAXI_LICENSE'))
                Card(
                  elevation: 0,
                  color: AppColors.surface,
                  child: ListTile(
                    leading: _uploading.contains(type)
                        ? const SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2))
                        : Icon(switch (docs[type]?['status']) {
                            'APPROVED' => Icons.check_circle,
                            'REJECTED' => Icons.error,
                            'PENDING' => Icons.hourglass_top,
                            _ => Icons.add_a_photo_outlined,
                          }, color: switch (docs[type]?['status']) {
                            'APPROVED' => AppColors.success,
                            'REJECTED' => AppColors.danger,
                            _ => AppColors.ink,
                          }),
                    title: Text(title(type)),
                    subtitle: Text(switch (docs[type]?['status']) {
                      'APPROVED' => t('Одобрено'),
                      'REJECTED' => '${t('Отклонено')}: ${docs[type]?['comment'] ?? t('переснимите фото')}',
                      'PENDING' => t('На проверке'),
                      _ => (d['required'] as List).contains(type) ? t('Обязательно') : t('По желанию'),
                    }),
                    trailing: docs[type]?['status'] == 'APPROVED' ? null : const Icon(Icons.chevron_right),
                    onTap: docs[type]?['status'] == 'APPROVED' || _uploading.contains(type) ? null : () => _shoot(type),
                  ),
                ),
            ]),
    );
  }
}
