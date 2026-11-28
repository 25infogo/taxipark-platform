// Раздача и обновление мобильных приложений.
//
// Оператор (или CI-сборка) загружает APK → файл доступен по ссылке https://домен/download,
// может быть сразу отправлен в Telegram-группу водителей, а все запущенные приложения
// получают событие app:update и показывают кнопку «Обновить».
// minBuild — минимально допустимая сборка: всё, что ниже, обязано обновиться (исправления безопасности).
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Headers, Injectable, Logger, Module, NotFoundException,
  Param, Patch, Post, Query, Res, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Min } from 'class-validator';
import { createHash } from 'crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { Response } from 'express';
import { and, desc, eq, isNotNull, lt, sql } from 'drizzle-orm';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { DB, InjectDb, SettingsService } from '../common/infra';
import { RealtimeService } from '../core/realtime';
import { appReleases, users } from '../db/schema';
import { TelegramService } from '../finance/telegram.service';

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? join(process.cwd(), 'uploads');
const publicUrl = () => (process.env.PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '');

class ReleaseDto {
  @IsIn(['driver', 'client', 'route']) app: 'driver' | 'client' | 'route';
  @IsIn(['android', 'ios']) platform: 'android' | 'ios';
  @Matches(/^\d+\.\d+\.\d+$/, { message: 'Версия в формате 1.2.0' }) version: string;
  @Type(() => Number) @IsInt() @Min(1) build: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) minBuild?: number;
  @IsOptional() @IsString() changelog?: string;
  @IsOptional() @IsString() storeUrl?: string;
  @IsOptional() @Type(() => Boolean) @IsBoolean() sendToTelegram?: boolean;
}
class ReleasePatchDto { @Type(() => Number) @IsInt() @Min(0) minBuild: number; }

@Injectable()
export class AppsService {
  private log = new Logger('Apps');
  constructor(@InjectDb() private db: DB, private rt: RealtimeService, private settings: SettingsService, private tg: TelegramService) {}

  async latest(app: string, platform: string) {
    const [r] = await this.db.select().from(appReleases)
      .where(and(eq(appReleases.app, app), eq(appReleases.platform, platform))).orderBy(desc(appReleases.build)).limit(1);
    return r ?? null;
  }

  downloadUrl(r: typeof appReleases.$inferSelect) {
    return r.platform === 'android' && r.filePath ? `${publicUrl()}/download/${r.app}.apk` : r.storeUrl;
  }

  /** Ответ для проверки обновления в приложении. */
  async check(app: string, platform: string, build: number) {
    const r = await this.latest(app, platform);
    if (!r) return { updateAvailable: false, force: false };
    return {
      latestVersion: r.version, latestBuild: r.build, minBuild: r.minBuild,
      updateAvailable: build < r.build, force: build < r.minBuild,
      url: this.downloadUrl(r), changelog: r.changelog, sha256: r.sha256, size: r.size,
    };
  }

  async publish(dto: ReleaseDto, file: Express.Multer.File | undefined, by?: string) {
    if (dto.platform === 'android' && !file && !dto.storeUrl) throw new BadRequestException('Загрузите APK или укажите ссылку Google Play');
    if (dto.platform === 'ios' && !dto.storeUrl) throw new BadRequestException('Для iOS укажите ссылку App Store / TestFlight');
    const prev = await this.latest(dto.app, dto.platform);
    if (prev && dto.build <= prev.build) throw new BadRequestException(`Номер сборки должен быть больше ${prev.build}`);
    let filePath: string | undefined, sha256: string | undefined, size: number | undefined;
    if (file) {
      if (!file.originalname.toLowerCase().endsWith('.apk')) throw new BadRequestException('Нужен файл .apk');
      const dir = join(UPLOAD_DIR, 'apps');
      mkdirSync(dir, { recursive: true });
      filePath = join('apps', `taxipark-${dto.app}-${dto.version}-${dto.build}.apk`);
      writeFileSync(join(UPLOAD_DIR, filePath), file.buffer);
      sha256 = createHash('sha256').update(file.buffer).digest('hex');
      size = file.size;
    }
    const [r] = await this.db.insert(appReleases).values({
      app: dto.app, platform: dto.platform, version: dto.version, build: dto.build,
      minBuild: dto.minBuild ?? prev?.minBuild ?? 0, changelog: dto.changelog, storeUrl: dto.storeUrl,
      filePath, sha256, size, publishedById: by,
    }).returning();
    this.announce(r);
    const s = await this.settings.get();
    const send = dto.sendToTelegram ?? (dto.app !== 'client' && s.autoSendReleases);
    if (send && (await this.tg.enabled())) await this.sendToTelegram(r.id).catch((e) => this.log.warn(`Telegram: ${e.message}`));
    else if (send) this.log.warn(`[DEV TG group ${r.app !== 'client' ? s.telegramDriversGroupId : s.telegramClientsGroupId}] релиз ${r.app} ${r.version} — бот не подключён, APK не отправлен`);
    return r;
  }

  /** Всем подключённым приложениям — событие о новой версии (кнопка «Обновить» появляется сразу). */
  private announce(r: typeof appReleases.$inferSelect) {
    this.rt.server?.emit('app:update', {
      app: r.app, platform: r.platform, latestVersion: r.version, latestBuild: r.build, minBuild: r.minBuild,
      url: this.downloadUrl(r), changelog: r.changelog,
    });
  }

  async setMinBuild(id: string, minBuild: number) {
    const [r] = await this.db.update(appReleases).set({ minBuild }).where(eq(appReleases.id, id)).returning();
    if (!r) throw new NotFoundException();
    if (minBuild > r.build) throw new BadRequestException('Минимальная сборка не может быть больше текущей');
    this.announce(r);
    return r;
  }

  /** Отправка APK в Telegram-группу (Bot API sendDocument, до 50 МБ). */
  async sendToTelegram(id: string) {
    const [r] = await this.db.select().from(appReleases).where(eq(appReleases.id, id));
    if (!r) throw new NotFoundException();
    const s = await this.settings.get();
    // «Маршрут» — тоже водительское приложение: в группу водителей
    const chatId = r.app !== 'client' ? s.telegramDriversGroupId : s.telegramClientsGroupId;
    if (!chatId) throw new BadRequestException('Укажите id Telegram-группы в настройках');
    const title = r.app === 'driver' ? 'TaxiPark Водитель' : r.app === 'route' ? 'TaxiPark Маршрут' : 'TaxiPark';
    const caption = `${title} ${r.version} (сборка ${r.build})${r.minBuild >= r.build ? '\nОбязательное обновление' : ''}`
      + `${r.changelog ? `\n\n${r.changelog}` : ''}\n\nСкачать: ${this.downloadUrl(r)}`;
    if (!(await this.tg.enabled())) {
      throw new BadRequestException('Telegram-бот не подключён: раздел «Telegram-бот» в админ-панели');
    }
    if (r.filePath && (r.size ?? 0) < 49 * 1024 * 1024) {
      await this.tg.sendDocument(chatId, readFileSync(join(UPLOAD_DIR, r.filePath)), `taxipark-${r.app}-${r.version}.apk`, caption);
    } else {
      await this.tg.api('sendMessage', { chat_id: chatId, text: caption });
    }
    await this.db.update(appReleases).set({ telegramSentAt: new Date() }).where(eq(appReleases.id, id));
    return { ok: true };
  }

  /** Сколько пользователей работает на устаревших сборках. */
  async adoption(app: 'driver' | 'client') {
    const role = app === 'driver' ? 'DRIVER' : 'CLIENT';
    const out: Record<string, any> = {};
    for (const platform of ['android', 'ios']) {
      const r = await this.latest(app, platform);
      const [row] = await this.db.select({
        total: sql<number>`count(*)::int`,
        current: r ? sql<number>`count(*) filter (where ${users.appBuild} >= ${r.build})::int` : sql<number>`0`,
        forced: r ? sql<number>`count(*) filter (where ${users.appBuild} < ${r.minBuild})::int` : sql<number>`0`,
      }).from(users).where(and(eq(users.role, role), eq(users.appPlatform, platform), isNotNull(users.appBuild)));
      out[platform] = { latest: r ? { version: r.version, build: r.build, minBuild: r.minBuild } : null, ...row };
    }
    return out;
  }
}

@Controller()
class AppsController {
  constructor(private apps: AppsService, @InjectDb() private db: DB) {}

  @Get('app/version')
  check(@Query('app') app: string, @Query('platform') platform: string, @Query('build') build: string) {
    return this.apps.check(app, platform, Number(build) || 0);
  }

  @Get('admin/apps/releases') @Auth('ADMIN', 'DISPATCHER')
  async list() {
    const rows = await this.db.select().from(appReleases).orderBy(desc(appReleases.createdAt)).limit(100);
    return rows.map((r) => ({ ...r, url: this.apps.downloadUrl(r) }));
  }

  @Get('admin/apps/adoption') @Auth('ADMIN', 'DISPATCHER')
  async adoption() { return { driver: await this.apps.adoption('driver'), client: await this.apps.adoption('client'), downloadPage: `${publicUrl()}/download` }; }

  @Post('admin/apps/releases') @Auth('ADMIN')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 200 * 1024 * 1024 } }))
  publish(@CurrentUser() u: JwtUser, @Body() dto: ReleaseDto, @UploadedFile() file?: Express.Multer.File) {
    return this.apps.publish(dto, file, u.sub);
  }

  /** Публикация из CI (GitHub Actions / Codemagic): заголовок X-Release-Token = RELEASE_TOKEN. */
  @Post('apps/releases/ci')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 200 * 1024 * 1024 } }))
  ci(@Headers('x-release-token') token: string, @Body() dto: ReleaseDto, @UploadedFile() file?: Express.Multer.File) {
    if (!process.env.RELEASE_TOKEN || token !== process.env.RELEASE_TOKEN) throw new ForbiddenException();
    return this.apps.publish(dto, file, 'ci');
  }

  @Patch('admin/apps/releases/:id') @Auth('ADMIN')
  patch(@Param('id') id: string, @Body() dto: ReleasePatchDto) { return this.apps.setMinBuild(id, dto.minBuild); }

  @Post('admin/apps/releases/:id/telegram') @Auth('ADMIN', 'DISPATCHER')
  telegram(@Param('id') id: string) { return this.apps.sendToTelegram(id); }
}

/** Публичные страницы (без префикса /api): страница скачивания и ссылка отслеживания поездки. */
@Controller()
class PublicController {
  constructor(private apps: AppsService) {}

  @Get('download/:file')
  async apk(@Param('file') file: string, @Res() res: Response) {
    const app = file.replace(/\.apk$/, '');
    const r = await this.apps.latest(app, 'android');
    if (!r?.filePath || !existsSync(join(UPLOAD_DIR, r.filePath))) throw new NotFoundException('Файл не найден');
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="taxipark-${app}-${r.version}.apk"`);
    createReadStream(join(UPLOAD_DIR, r.filePath)).pipe(res);
  }

  @Get('t/:token')
  share(@Param('token') token: string, @Res() res: Response) {
    res.type('html').send(SHARE_PAGE(token.replace(/[^\w-]/g, ''), process.env.YANDEX_JS_KEY ?? ''));
  }

  @Get('download')
  async page(@Res() res: Response) {
    const block = async (app: 'driver' | 'client' | 'route', title: string) => {
      const a = await this.apps.latest(app, 'android');
      const i = await this.apps.latest(app, 'ios');
      return `<section><h2>${title}</h2>
        ${a ? `<a class="btn" href="${this.apps.downloadUrl(a)}">Android · ${a.version}</a>` : '<p class="m">Android — скоро</p>'}
        ${i?.storeUrl ? `<a class="btn dark" href="${i.storeUrl}">iPhone · ${i.version}</a>` : '<p class="m">iPhone — скоро</p>'}
        ${a?.changelog ? `<p class="m">${escapeHtml(a.changelog)}</p>` : ''}</section>`;
    };
    res.type('html').send(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TaxiPark — скачать приложение</title><style>
body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#f5f4f2;margin:0;padding:24px;color:#21201f}
main{max-width:480px;margin:0 auto}h1{font-size:28px}section{background:#fff;border-radius:18px;padding:18px;margin:14px 0}
.btn{display:block;text-align:center;background:#ffd400;color:#21201f;text-decoration:none;font-weight:700;padding:14px;border-radius:14px;margin:8px 0}
.btn.dark{background:#21201f;color:#fff}.m{color:#8c8c8c;font-size:14px;white-space:pre-line}</style></head><body><main>
<h1>TaxiPark</h1>${await block('driver', 'Для водителей такси')}${await block('route', 'Для водителей межгорода и линий — «TaxiPark Маршрут»')}${await block('client', 'Для пассажиров')}
<p class="m">Android: после скачивания разрешите установку из этого источника. Приложение само сообщит о новых версиях.</p>
</main></body></html>`);
  }
}

/** Страница «Где моя машина» для родных — данные берутся из /api/share/:token каждые 10 секунд. */
export const SHARE_PAGE = (token: string, mapsKey: string) => `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>TaxiPark — поездка</title>
${mapsKey ? `<script src="https://api-maps.yandex.ru/2.1/?apikey=${mapsKey}&lang=ru_RU"></script>` : ''}
<style>body{margin:0;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#21201f}#map{height:60vh;background:#eee}
.p{padding:16px}.s{font-size:22px;font-weight:700}.m{color:#8c8c8c}</style></head><body><div id="map"></div>
<div class="p"><div class="s" id="st">Загрузка…</div><div id="car"></div><div class="m" id="route"></div></div>
<script>
const L={SEARCHING:'Ищем машину',ASSIGNED:'Водитель едет к пассажиру',ARRIVED:'Водитель на месте',IN_PROGRESS:'В пути',COMPLETED:'Поездка завершена',CANCELLED:'Поездка отменена',NO_DRIVERS:'Машина не найдена',SCHEDULED:'Предзаказ'};
let map,car;
if(window.ymaps)ymaps.ready(()=>{map=new ymaps.Map('map',{center:[39.7747,64.4286],zoom:14,controls:['zoomControl']});load();});
async function load(){const r=await fetch('/api/share/${token}');if(!r.ok){document.getElementById('st').textContent='Ссылка недействительна';return;}
const d=await r.json();document.getElementById('st').textContent=L[d.status]||d.status;
document.getElementById('car').textContent=d.plate?(d.color+' '+d.brand+' '+d.model+', '+d.plate+(d.driverName?' · '+d.driverName:'')):'';
document.getElementById('route').textContent=d.fromAddress+(d.toAddress?' → '+d.toAddress:'');
if(map&&d.lat){if(!car){car=new ymaps.Placemark([d.lat,d.lng],{},{preset:'islands#yellowAutoIcon'});map.geoObjects.add(car);}
else car.geometry.setCoordinates([d.lat,d.lng]);map.setCenter([d.lat,d.lng]);}}
if(!window.ymaps)load();setInterval(load,10000);
</script></body></html>`;

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

@Module({ controllers: [AppsController, PublicController], providers: [AppsService], exports: [AppsService] })
export class AppsModule {}
