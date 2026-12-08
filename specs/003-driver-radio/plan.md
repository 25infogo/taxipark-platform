# План: 003-driver-radio

**Стек:** NestJS + Drizzle (PostgreSQL), Socket.IO, файлы в `UPLOAD_DIR/radio`; панель — React, запись `MediaRecorder`
(`audio/mp4`, если браузер умеет, иначе `audio/webm;codecs=opus`); водитель — Flutter `record` (AAC-LC .m4a) и `audioplayers`.

**Конституция:** безопасность — доступ к каналам и файлам проверяет сервер (FR-R05, FR-R07), токен в query только для
`<audio>`; RU/UZ — все надписи через `t()`; простота — без WebRTC и TURN-серверов.

## Модель данных
`radio_messages`: id, channel (`ALL` | `DRIVER`), driver_id (для личного канала — кому/от кого), from_user_id, from_role,
duration_ms, mime, path, size, created_at. Индекс (channel, driver_id, created_at).

## API
| Метод | Путь | Кто | Что |
|---|---|---|---|
| POST | `/radio/messages` (multipart: file, channel, driverId?, durationMs) | водитель, оператор | отправить |
| GET | `/radio/messages?channel=ALL\|DRIVER&driverId=&before=` | водитель (свои), оператор | история |
| GET | `/radio/messages/:id/audio?token=` | участники канала | файл |
| GET | `/radio/channels` | оператор | личные каналы с последним сообщением |

Событие `radio:message` → `ALL`: комнаты `drivers` и `admins`; `DRIVER`: `driver:<id>` и `admins`.
Настройки: `radioEnabled`, `radioDriversToAll`, `radioMaxSec`, `radioRetentionDays`. Очистка — cron раз в час.
