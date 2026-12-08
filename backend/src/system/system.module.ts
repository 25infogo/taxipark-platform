// Система: версия, проверки безопасности, аудит зависимостей, обновление из панели и сводка для кнопки «Обновления».
import { BadRequestException, Controller, Get, Injectable, Logger, Module, Post, Query } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { spawn, execSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, appendFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import * as bcrypt from 'bcryptjs';
import { eq, sql } from 'drizzle-orm';
import { Auth } from '../common/auth';
import { DB, InjectDb, RedisService } from '../common/infra';
import { RealtimeService } from '../core/realtime';
import { users } from '../db/schema';
import { SmsService } from '../notifications/notifications';
import { SmsGatewayService } from '../sms/sms-gateway';
import { TelegramService } from '../finance/telegram.service';

const ROOT = join(process.cwd(), '..'); // корень репозитория (backend/..)
const LOG_DIR = join(process.env.UPLOAD_DIR ?? join(process.cwd(), 'uploads'), 'system');
const LOG = join(LOG_DIR, 'update.log');

type Check = { id: string; ok: boolean; level: 'critical' | 'warning'; text: string; fix: string };

@Injectable()
export class SystemService {
  private log = new Logger('System');
  private running = false;
  constructor(
    @InjectDb() private db: DB, private redis: RedisService, private rt: RealtimeService, private tg: TelegramService,
    private sms: SmsService, private smsGw: SmsGatewayService,
  ) {}

  version() {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'));
    let commit: string | null = null;
    try { commit = execSync('git rev-parse --short HEAD', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { /* не git */ }
    return { version: pkg.version, commit, node: process.version, uptimeSec: Math.round(process.uptime()) };
  }

  /** Проверки безопасности конфигурации — красные пункты нужно исправить до запуска. */
  async checks(): Promise<Check[]> {
    const e = process.env;
    const c: Check[] = [];
    const add = (id: string, ok: boolean, level: Check['level'], text: string, fix: string) => c.push({ id, ok, level, text, fix });
    add('jwt', !!e.JWT_SECRET && e.JWT_SECRET.length >= 32 && !/change|dev|secret/i.test(e.JWT_SECRET), 'critical',
      'Секрет подписи токенов (JWT_SECRET)', 'Задайте случайную строку от 32 символов: openssl rand -hex 32');
    const smsP = await this.sms.provider();
    add('sms', smsP !== 'console', 'critical', 'SMS-коды отправляются реально (не в ответе API)', 'Раздел «SMS-шлюз»: выберите «Свои телефоны» или Eskiz');
    if (smsP === 'gateway') {
      const ov = await this.smsGw.overview();
      const on = ov.gateways.filter((g) => g.online && g.enabled).length;
      add('smsgw', on > 0, 'critical', `Телефоны SMS-шлюза на связи: ${on} из ${ov.gateways.length}`, 'Проверьте, что телефон включён, на зарядке и приложение «SuperTaxi SMS-шлюз» запущено');
    }
    add('ownmaps', !!e.OSM_API_BASE && !!e.OSRM_API_BASE, 'warning', 'Свои серверы карт (Nominatim и OSRM)',
      'Публичные серверы OpenStreetMap запрещают нагрузку коммерческого приложения. Поднимите свои: infra/maps (install-vps.sh, шаг «Карты») и задайте OSM_API_BASE, OSRM_API_BASE');
    add('cors', !!e.CORS_ORIGINS && e.CORS_ORIGINS !== '*', 'warning', 'CORS ограничен доменом админки', 'CORS_ORIGINS=https://admin.ваш-домен.uz');
    add('https', (e.PUBLIC_URL ?? '').startsWith('https://'), 'critical', 'Публичный адрес по HTTPS', 'PUBLIC_URL=https://api.ваш-домен.uz + сертификат Let’s Encrypt');
    add('cardkey', /^[0-9a-f]{64}$/i.test(e.CARD_ENC_KEY ?? ''), 'critical', 'Ключ шифрования номеров карт (CARD_ENC_KEY)', 'openssl rand -hex 32');
    const tg = await this.tg.status().catch(() => null);
    add('tgbot', !!tg?.connected, 'warning', `Telegram-бот подключён${tg?.username ? ` (@${tg.username})` : ''}`,
      'Раздел «Telegram-бот» → вставьте токен от @BotFather');
    if (tg?.connected) add('tgwebhook', tg.mode !== 'polling' && !tg.webhook?.lastError, 'warning',
      'Бот получает обновления через вебхук по HTTPS', tg.webhook?.lastError ? `Ошибка Telegram: ${tg.webhook.lastError}` : 'Подключите домен с HTTPS и переподключите бота');
    add('telsecret', !!e.TELEPHONY_SECRET && e.TELEPHONY_SECRET !== 'dev-telephony-secret', 'warning', 'Секрет вебхука АТС', 'TELEPHONY_SECRET=<случайная строка>');
    add('payme', !!e.PAYME_KEY && e.PAYME_SUBSCRIBE_MOCK !== '1', 'warning', 'Payme подключён в боевом режиме', 'PAYME_MERCHANT_ID, PAYME_KEY; убрать PAYME_SUBSCRIBE_MOCK');
    add('click', !!e.CLICK_SECRET_KEY, 'warning', 'Click подключён', 'CLICK_SERVICE_ID, CLICK_MERCHANT_ID, CLICK_SECRET_KEY');
    add('payout', e.PAYOUT_PROVIDER !== 'mock', 'critical', 'Выплаты водителям не в режиме эмуляции', 'PAYOUT_PROVIDER=manual или http');
    add('env', e.NODE_ENV === 'production', 'warning', 'NODE_ENV=production', 'NODE_ENV=production');
    const [admin] = await this.db.select({ hash: users.passwordHash }).from(users).where(eq(users.phone, e.ADMIN_PHONE ?? '+998900000000'));
    add('adminpass', !admin?.hash || !(await bcrypt.compare('admin12345', admin.hash)), 'critical', 'Пароль администратора изменён с заводского',
      'Смените пароль: POST /api/admin/staff или ADMIN_PASSWORD + npm run seed');
    let dbOk = true, redisOk = true;
    try { await this.db.execute(sql`select 1`); } catch { dbOk = false; }
    try { await this.redis.ping(); } catch { redisOk = false; }
    add('db', dbOk, 'critical', 'PostgreSQL доступен', 'Проверьте DATABASE_URL');
    add('redis', redisOk, 'critical', 'Redis доступен', 'Проверьте REDIS_URL');
    return c;
  }

  /** Аудит зависимостей на известные уязвимости (npm audit). Результат запоминается для кнопки «Обновления». */
  async audit() {
    let res: any;
    try {
      const out = execSync('npm audit --omit=dev --json', { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 }).toString();
      res = { vulnerabilities: JSON.parse(out).metadata?.vulnerabilities ?? {} };
    } catch (err: any) {
      // npm audit возвращает код 1, если уязвимости найдены — JSON всё равно в stdout
      try { res = { vulnerabilities: JSON.parse(err.stdout?.toString() ?? '{}').metadata?.vulnerabilities ?? {} }; }
      catch { res = { error: 'npm audit недоступен' }; }
    }
    await this.redis.set('system:audit', JSON.stringify({ ...res, at: new Date().toISOString() }));
    this.cachedUpdates = null;
    return res;
  }

  private cachedUpdates: { at: number; v: any } | null = null;

  /**
   * Сводка для постоянной кнопки «Обновления» в шапке панели: новые версии системы в git,
   * непройденные критичные проверки безопасности, уязвимости зависимостей по последнему аудиту.
   */
  async updates(force = false) {
    if (!force && this.cachedUpdates && Date.now() - this.cachedUpdates.at < 10 * 60_000) return this.cachedUpdates.v;
    const git: any = { available: false };
    try {
      const run = (c: string) => execSync(c, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 }).toString().trim();
      run('git rev-parse --is-inside-work-tree');
      git.available = true;
      try { run('git fetch --quiet'); } catch { git.fetchError = 'нет доступа к репозиторию'; }
      try {
        git.behind = Number(run('git rev-list --count HEAD..@{u}')) || 0;
        git.changes = git.behind ? run('git log --format=%h·%s -n 8 HEAD..@{u}').split('\n').filter(Boolean) : [];
      } catch { git.behind = 0; git.noUpstream = true; }
    } catch { /* развёрнуто не из git — обновление выкладкой файлов */ }
    const checks = await this.checks();
    const critical = checks.filter((c) => !c.ok && c.level === 'critical').map((c) => ({ id: c.id, text: c.text, fix: c.fix }));
    const auditRaw = await this.redis.get('system:audit');
    const audit = auditRaw ? JSON.parse(auditRaw) : null;
    const vulns = audit?.vulnerabilities ? (audit.vulnerabilities.high ?? 0) + (audit.vulnerabilities.critical ?? 0) : 0;
    const v = {
      ...this.version(), checkedAt: new Date().toISOString(), selfUpdate: process.env.ENABLE_SELF_UPDATE === '1', running: this.running,
      git, security: { critical, auditAt: audit?.at ?? null, vulnerabilities: audit?.vulnerabilities ?? null, serious: vulns },
      count: (git.behind > 0 ? 1 : 0) + critical.length + (vulns > 0 ? 1 : 0),
    };
    this.cachedUpdates = { at: Date.now(), v };
    return v;
  }

  /** Ночью: свежий аудит зависимостей и проверка новых версий; панель получает событие с количеством. */
  @Cron('0 3 * * *')
  async nightly() {
    await this.audit();
    const u = await this.updates(true);
    this.rt.toAdmins('system:updates', { count: u.count });
  }

  /**
   * Обновление: scripts/update.sh (git pull → зависимости → сборка → миграции → перезапуск).
   * Включается переменной ENABLE_SELF_UPDATE=1 — только на сервере, где код развёрнут из git.
   * Ход обновления транслируется в админку событием system:update.
   */
  update() {
    if (process.env.ENABLE_SELF_UPDATE !== '1') {
      throw new BadRequestException('Обновление из панели выключено. Задайте ENABLE_SELF_UPDATE=1 на сервере, развёрнутом из git.');
    }
    if (this.running) throw new BadRequestException('Обновление уже выполняется');
    const script = join(ROOT, 'scripts', 'update.sh');
    if (!existsSync(script)) throw new BadRequestException('Не найден scripts/update.sh');
    mkdirSync(LOG_DIR, { recursive: true });
    writeFileSync(LOG, `=== ${new Date().toISOString()} обновление запущено\n`);
    this.running = true;
    const p = spawn('bash', [script], { cwd: ROOT, env: process.env, detached: true });
    const onData = (b: Buffer) => { appendFileSync(LOG, b); this.rt.toAdmins('system:update', { line: b.toString() }); };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('close', (code) => {
      this.running = false;
      const line = `=== завершено с кодом ${code}\n`;
      appendFileSync(LOG, line);
      this.rt.toAdmins('system:update', { line, done: true, code });
    });
    return { started: true };
  }

  updateLog() { return { running: this.running, log: existsSync(LOG) ? readFileSync(LOG, 'utf8').slice(-20000) : '' }; }
}

@Controller('admin/system')
@Auth('ADMIN')
class SystemController {
  constructor(private sys: SystemService) {}
  @Get() async status() { return { ...this.sys.version(), checks: await this.sys.checks(), selfUpdate: process.env.ENABLE_SELF_UPDATE === '1' }; }
  @Post('audit') audit() { return this.sys.audit(); }
  @Get('updates') updates(@Query('force') force?: string) { return this.sys.updates(force === '1'); }
  @Post('update') update() { return this.sys.update(); }
  @Get('update-log') log() { return this.sys.updateLog(); }
}

@Module({ controllers: [SystemController], providers: [SystemService] })
export class SystemModule {}
