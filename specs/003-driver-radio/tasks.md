# Задачи: 003-driver-radio

- [x] R001 Таблица `radio_messages` + миграция 0010 (`backend/src/db/schema.ts`)
- [x] R002 `backend/src/radio/radio.module.ts`: отправка, история, файл, каналы, проверка доступа, очистка
- [x] R003 Комната `drivers` в `core/realtime.ts`; событие `radio:message`
- [x] R004 E2E `backend/scripts/e2e-radio.ts`: доставка ALL/DRIVER, запрет чужого канала, лимиты, настройка водителей в эфир
- [x] R005 Панель: страница «Рация» с каналами, лентой и кнопкой «Говорить» (`admin/src/pages/Radio.tsx`)
- [x] R006 Водитель: экран «Рация» (вкладки «Эфир» и «Диспетчер», кнопка «Удерживайте, чтобы говорить»), автовоспроизведение, кнопка в нижнем меню (`mobile/driver_app/lib/screens/radio_screen.dart`)
- [x] R007 Разрешение микрофона в AndroidManifest, переводы UZ/EN, скриншот в тестах
- [x] R008 CI, сборка APK, комментарий в PR
