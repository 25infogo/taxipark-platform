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
import * as QRCode from 'qrcode';
import type { Response } from 'express';
import { and, desc, eq, isNotNull, lt, sql } from 'drizzle-orm';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { DB, InjectDb, SettingsService } from '../common/infra';
import { RealtimeService } from '../core/realtime';
import { appReleases, users } from '../db/schema';
import { TelegramService } from '../finance/telegram.service';
import { GithubApps } from './github-apps';

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? join(process.cwd(), 'uploads');
const publicUrl = () => (process.env.PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '');

/** Приложения по категориям: пассажирам, водителям, сотрудникам парка. */
export const APP_IDS = ['client', 'driver', 'route', 'operator', 'gateway'] as const;
export type AppId = (typeof APP_IDS)[number];
export const APP_TITLES: Record<AppId, string> = {
  client: 'SuperTaxi', driver: 'SuperTaxi Водитель', route: 'SuperTaxi Маршрут', operator: 'SuperTaxi Оператор', gateway: 'SuperTaxi SMS-шлюз',
};
/** В какую Telegram-группу отправлять: служебные приложения (оператор, шлюз) — никуда. */
const TG_GROUP: Record<AppId, 'drivers' | 'clients' | null> = { client: 'clients', driver: 'drivers', route: 'drivers', operator: null, gateway: null };

class ReleaseDto {
  @IsIn(APP_IDS) app: AppId;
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
  constructor(@InjectDb() private db: DB, private rt: RealtimeService, private settings: SettingsService, private tg: TelegramService, github: GithubApps) {
    github.apps = this;
  }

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
    const send = TG_GROUP[dto.app] !== null && (dto.sendToTelegram ?? (dto.app !== 'client' && s.autoSendReleases));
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
    const group = TG_GROUP[r.app as AppId];
    if (!group) throw new BadRequestException('Служебные приложения (оператор, SMS-шлюз) в группы водителей и клиентов не отправляются');
    const chatId = group === 'drivers' ? s.telegramDriversGroupId : s.telegramClientsGroupId;
    if (!chatId) throw new BadRequestException('Укажите id Telegram-группы в настройках');
    const title = APP_TITLES[r.app as AppId] ?? 'SuperTaxi';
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
  constructor(private apps: AppsService, @InjectDb() private db: DB, private github: GithubApps) {}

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

  /** Готовые APK из ветки apk-builds на GitHub (для сервера в офисе, до которого GitHub не дотягивается). */
  @Get('admin/apps/github') @Auth('ADMIN', 'DISPATCHER')
  githubStatus() { return this.github.status(); }

  @Post('admin/apps/github/sync') @Auth('ADMIN')
  githubSync() { return this.github.sync(); }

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
    res.setHeader('Content-Disposition', `attachment; filename="supertaxi-${app}-${r.version}.apk"`);
    createReadStream(join(UPLOAD_DIR, r.filePath)).pipe(res);
  }

  @Get('t/:token')
  share(@Param('token') token: string, @Res() res: Response) {
    res.type('html').send(SHARE_PAGE(token.replace(/[^\w-]/g, ''), process.env.YANDEX_JS_KEY ?? ''));
  }

  @Get('download')
  async page(@Res() res: Response) {
    res.type('html').send(await downloadPage(this.apps));
  }
}

/** Страница «Где моя машина» для родных — данные берутся из /api/share/:token каждые 10 секунд. */
export const SHARE_PAGE = (token: string, mapsKey: string) => `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>SuperTaxi — поездка</title>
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

@Module({ controllers: [AppsController, PublicController], providers: [AppsService, GithubApps], exports: [AppsService] })
export class AppsModule {}


// ---------------------------------------------------------------- публичная страница скачивания
// Открывается по адресу https://домен/download. На компьютере показывает QR-код: навёл камеру телефона —
// открылась эта же страница на телефоне. Версии и файлы берутся из раздела «Приложения» (или публикации CI).
const ICONS: Record<string, string> = {
  client: '<path d="M5 17h14l-1.5-6.5A2 2 0 0 0 15.6 9H8.4a2 2 0 0 0-1.9 1.5L5 17Z"/><circle cx="8" cy="17.5" r="1.8"/><circle cx="16" cy="17.5" r="1.8"/><path d="M9.5 6h5"/>',
  driver: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.2"/><path d="M12 4v5.8M5.2 15.5l5-2.5M18.8 15.5l-5-2.5"/>',
  route: '<path d="M6 19V8a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v11"/><path d="M6 13h12"/><circle cx="9" cy="16" r="1"/><circle cx="15" cy="16" r="1"/><path d="M4 21h16"/>',
  operator: '<path d="M4 13a8 8 0 0 1 16 0"/><rect x="3" y="13" width="4" height="6" rx="1.5"/><rect x="17" y="13" width="4" height="6" rx="1.5"/><path d="M19 19a3 3 0 0 1-3 3h-3"/>',
  gateway: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M10 6.5h4M10 10h4M10 13.5h2.5"/><circle cx="12" cy="18.3" r=".8"/>',
};
type AppCard = { app: AppId; title: string; text: string };
/** Категории страницы /download. Служебные приложения ставятся сотрудникам — вход только с паролем оператора или QR из панели. */
const CATEGORIES: { title: string; note?: string; apps: AppCard[] }[] = [
  { title: 'Пассажирам', apps: [
    { app: 'client', title: 'SuperTaxi — для пассажиров', text: 'Такси по городу, межгород по местам или целиком, городские линии с остановками. Оплата наличными или картой.' },
  ] },
  { title: 'Водителям', apps: [
    { app: 'driver', title: 'SuperTaxi Водитель', text: 'Для водителей такси: заказы рядом, эфир, навигатор, рация с диспетчером, баланс и вывод денег.' },
    { app: 'route', title: 'SuperTaxi Маршрут', text: 'Для водителей межгорода и городских линий (машины на 7+ мест): рейсы, заявки пассажиров, посадка по местам.' },
  ] },
  { title: 'Сотрудникам парка', note: 'Вход — логин и пароль оператора из панели (или QR-код для SMS-шлюза).', apps: [
    { app: 'operator', title: 'SuperTaxi Оператор', text: 'Панель оператора в телефоне: заказы и назначение водителей, карта машин, сигнал «нет машины», рация.' },
    { app: 'gateway', title: 'SuperTaxi SMS-шлюз', text: 'Телефон с SIM-картой отправляет коды входа и уведомления клиентам. Ставится на 1–3 телефона в офисе.' },
  ] },
];

async function downloadPage(apps: AppsService) {
  const page = `${publicUrl()}/download`;
  const qr = await QRCode.toString(page, { type: 'svg', margin: 1, color: { dark: '#21201f', light: '#ffffff' } });
  const mb = (b?: number | null) => (b ? `${(b / 1048576).toFixed(0)} МБ` : '');
  const day = (d?: Date | null) => (d ? new Date(d).toLocaleDateString('ru-RU', { timeZone: 'Asia/Tashkent' }) : '');
  const card = async (x: AppCard) => {
    const a = await apps.latest(x.app, 'android');
    const i = await apps.latest(x.app, 'ios');
    const meta = a ? [`версия ${escapeHtml(a.version)}`, mb(a.size), a.createdAt ? `от ${day(a.createdAt)}` : ''].filter(Boolean).join(' · ') : '';
    return `<article class="card">
      <div class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICONS[x.app]}</svg></div>
      <h2>${x.title}</h2><p>${x.text}</p>
      ${a ? `<a class="btn" href="${apps.downloadUrl(a)}">Скачать для Android</a><p class="meta">${meta}</p>` : '<span class="btn off">Android — скоро</span>'}
      ${x.app === 'gateway' ? '' : i?.storeUrl ? `<a class="btn dark" href="${i.storeUrl}">iPhone · App Store</a>` : '<p class="meta">iPhone — скоро</p>'}
      ${a?.changelog ? `<details><summary>Что нового</summary><p>${escapeHtml(a.changelog)}</p></details>` : ''}
    </article>`;
  };
  const sections: string[] = [];
  for (const c of CATEGORIES) {
    const cards = await Promise.all(c.apps.map(card));
    sections.push(`<section class="cat"><h2 class="cat-h">${c.title}</h2>${c.note ? `<p class="meta" style="text-align:left;margin:-6px 0 12px">${c.note}</p>` : ''}<div class="grid">${cards.join('')}</div></section>`);
  }
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SuperTaxi — скачать приложение</title><meta name="description" content="Приложения SuperTaxi для пассажиров и водителей: такси, межгород и городские линии">
<style>
*{box-sizing:border-box}body{font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#f5f4f2;margin:0;color:#21201f}
header{background:#ffd400}.wrap{max-width:1080px;margin:0 auto;padding:0 20px}
.hero{display:flex;gap:32px;align-items:center;justify-content:space-between;padding:40px 0 44px}
.brand{font-weight:800;font-size:15px;letter-spacing:.3px;background:#21201f;color:#ffd400;display:inline-block;padding:6px 12px;border-radius:10px}
h1{font-size:40px;line-height:1.1;margin:16px 0 10px;max-width:560px}.lead{font-size:17px;max-width:520px;margin:0}
.qr{background:#fff;border-radius:20px;padding:14px;text-align:center;width:210px;flex-shrink:0;box-shadow:0 6px 24px rgba(0,0,0,.08)}
.qr svg{width:180px;height:180px;display:block}.qr p{margin:8px 0 0;font-size:13px;color:#555}
.cat{margin:26px 0 6px}.cat:first-child{margin-top:-22px}.cat-h{font-size:22px;margin:0 0 12px}.cat:first-child .cat-h{display:none}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;margin:0 0 12px}
.card{background:#fff;border-radius:22px;padding:22px;display:flex;flex-direction:column;box-shadow:0 2px 10px rgba(0,0,0,.04)}
.ic{width:52px;height:52px;border-radius:15px;background:#ffd400;display:flex;align-items:center;justify-content:center}.ic svg{width:30px;height:30px}
h2{font-size:20px;margin:14px 0 6px}.card>p{color:#555;margin:0 0 16px;flex:1;line-height:1.45}
.btn{display:block;text-align:center;background:#ffd400;color:#21201f;text-decoration:none;font-weight:700;padding:14px;border-radius:14px;margin:6px 0 0}
.btn.dark{background:#21201f;color:#fff}.btn.off{background:#eee;color:#999}.meta{font-size:13px;color:#8c8c8c;margin:8px 0 0;text-align:center}
details{margin-top:12px;font-size:14px;color:#555}summary{cursor:pointer;font-weight:600}
.steps{background:#fff;border-radius:22px;padding:22px;margin-bottom:28px}.steps h3{margin:0 0 12px;font-size:19px}
ol{margin:0;padding-left:22px;line-height:1.7}footer{color:#8c8c8c;font-size:13px;padding:0 0 32px}
@media(max-width:860px){.grid{grid-template-columns:1fr}.cat:first-child{margin-top:-18px}.qr{display:none}h1{font-size:30px}.hero{padding:28px 0 38px}}
</style></head><body>
<header><div class="wrap hero"><div><span class="brand">SuperTaxi</span>
<h1>Такси, межгород и городские линии — в одном приложении</h1>
<p class="lead">Приложения для пассажиров, водителей и сотрудников парка. Установка с этой страницы, обновления приходят сами.</p></div>
<div class="qr">${qr}<p>Наведите камеру телефона, чтобы открыть эту страницу на нём</p></div></div></header>
<main class="wrap">${sections.join('')}
<section class="steps"><h3>Как установить на Android</h3><ol>
<li>Нажмите «Скачать для Android» — файл сохранится в «Загрузки».</li>
<li>Откройте скачанный файл. Если телефон спросит — разрешите установку из этого источника (браузера или «Файлов»).</li>
<li>Нажмите «Установить». Войдите по номеру телефона — код придёт в SMS.</li>
</ol><p class="meta" style="text-align:left">Нужен Android 8.0 или новее. Новые версии приложение предложит установить само.</p></section>
<footer>© SuperTaxi</footer></main></body></html>`;
}
