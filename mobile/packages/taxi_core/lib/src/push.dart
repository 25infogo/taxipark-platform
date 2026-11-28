import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';

import 'api.dart';
import 'i18n.dart';

/// Push-уведомления (FCM; на iOS — через APNs-ключ, загруженный в Firebase).
/// Если Firebase не настроен (нет google-services.json / GoogleService-Info.plist), приложение
/// работает без push — все события всё равно приходят по Socket.IO, пока приложение открыто.
class PushNotifications {
  static Future<void> init(Api api, {void Function(Map<String, dynamic> data)? onOpen}) async {
    try {
      await Firebase.initializeApp();
      final fm = FirebaseMessaging.instance;
      await fm.requestPermission(alert: true, sound: true, badge: true);
      final token = await fm.getToken();
      if (token != null) await api.updateMe({'fcmToken': token});
      fm.onTokenRefresh.listen((t) => api.updateMe({'fcmToken': t}));
      FirebaseMessaging.onMessageOpenedApp.listen((m) => onOpen?.call(m.data));
      final initial = await fm.getInitialMessage();
      if (initial != null) onOpen?.call(initial.data);
    } catch (e) {
      debugPrint(t('Push отключены: {p0}', {'p0': e}));
    }
  }
}
