# Задачи: 003-driver-radio

- [ ] R001 Таблица `radio_messages` + миграция 0010 (`backend/src/db/schema.ts`)
- [ ] R002 `backend/src/radio/radio.module.ts`: отправка, история, файл, каналы, проверка доступа, очистка
- [ ] R003 Комната `drivers` в `core/realtime.ts`; событие `radio:message`
- [ ] R004 E2E `backend/scripts/e2e-radio.ts`: доставка ALL/DRIVER, запрет чужого канала, лимиты, настройка водителей в эфир
- [ ] R005 Панель: страница «Рация» с каналами, лентой и кнопкой «Говорить» (`admin/src/pages/Radio.tsx`)
- [ ] R006 Водитель: экран «Рация» (вкладки «Эфир» и «Диспетчер», кнопка «Удерживайте, чтобы говорить»), автовоспроизведение, кнопка в нижнем меню (`mobile/driver_app/lib/screens/radio_screen.dart`)
- [ ] R007 Разрешение микрофона в AndroidManifest, переводы UZ/EN, скриншот в тестах
- [ ] R008 CI, сборка APK, комментарий в PR
