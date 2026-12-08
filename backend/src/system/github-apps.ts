// Получение готовых APK с GitHub: сборка «Mobile release» кладёт их в ветку apk-builds приватного репозитория,
// сервер раз в час (или по кнопке в панели) забирает новые версии и публикует их на /download по категориям.
// Нужен, когда сервер стоит в офисе и GitHub не может сам загрузить на него APK.
// Настройки (.env): GITHUB_TOKEN — токен с правом чтения содержимого репозитория (Contents: Read-only),
// GITHUB_REPO=25infogo/taxipark-platform, GITHUB_APK_BRANCH=apk-builds.
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { RedisService, SettingsService } from '../common/infra';
import type { AppId, AppsService } from './apps.module';

/** Имя файла в ветке apk-builds → приложение. Большие APK лежат частями: имя.apk.part-00, -01… */
const FILE_APP: Record<string, AppId> = {
  'taxipark-client.apk': 'client', 'taxipark-driver.apk': 'driver', 'taxipark-route.apk': 'route',
  'taxipark-operator.apk': 'operator', 'sms-gateway.apk': 'gateway',
};

export type GithubSyncResult = { at: string; build?: number; version?: string; published: string[]; skipped: string[]; error?: string };

@Injectable()
export class GithubApps {
  private log = new Logger('GithubApps');
  private running = false;
  apps!: AppsService; // задаётся AppsService (взаимная ссылка без циклического импорта модулей)

  constructor(private redis: RedisService, private settings: SettingsService) {}

  private get token() { return process.env.GITHUB_TOKEN ?? ''; }
  private get repo() { return process.env.GITHUB_REPO || '25infogo/taxipark-platform'; }
  private get branch() { return process.env.GITHUB_APK_BRANCH || 'apk-builds'; }
  private get base() { return (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, ''); }
  get configured() { return !!this.token; }

  private async gh(path: string, raw = false): Promise<Response> {
    const r = await fetch(`${this.base}/repos/${this.repo}/contents${path ? `/${path}` : ''}?ref=${encodeURIComponent(this.branch)}`, {
      headers: {
        Authorization: `Bearer ${this.token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'supertaxi-server',
        Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json',
      },
      signal: AbortSignal.timeout(raw ? 600_000 : 30_000),
    });
    if (r.status === 401 || r.status === 403) throw new BadRequestException('GitHub отказал в доступе: проверьте GITHUB_TOKEN (нужно право чтения содержимого репозитория)');
    if (r.status === 404) throw new BadRequestException(`На GitHub нет ветки ${this.branch} или файла ${path} — запустите сборку «Mobile release»`);
    if (!r.ok) throw new BadRequestException(`GitHub ответил ${r.status}`);
    return r;
  }

  async status() {
    const last = await this.redis.get('apps:github:last');
    return { configured: this.configured, repo: this.repo, branch: this.branch, last: last ? JSON.parse(last) as GithubSyncResult : null };
  }

  /** Забрать новые сборки. Публикуются только приложения, у которых на сервере сборка меньше. */
  async sync(): Promise<GithubSyncResult> {
    if (!this.configured) throw new BadRequestException('Не задан GITHUB_TOKEN в backend/.env — см. раздел «Приложения»');
    if (this.running) throw new BadRequestException('Загрузка уже идёт');
    this.running = true;
    const res: GithubSyncResult = { at: new Date().toISOString(), published: [], skipped: [] };
    try {
      const readme = await (await this.gh('README.txt', true)).text();
      const run = Number(/Сборка\s+(\d+)/.exec(readme)?.[1]);
      const version = /Версия:\s*(\d+\.\d+\.\d+)/.exec(readme)?.[1];
      if (!run || !version) throw new BadRequestException('В README.txt ветки apk-builds нет номера сборки или версии');
      const build = run + 3000; // как в «Mobile release»: номер запуска + 3000
      res.build = build; res.version = version;
      const files = (await (await this.gh('')).json()) as { name: string; type: string }[];
      const groups = new Map<AppId, string[]>();
      for (const f of files.filter((x) => x.type === 'file')) {
        const base = f.name.replace(/\.part-\d+$/, '');
        const app = FILE_APP[base];
        if (app) groups.set(app, [...(groups.get(app) ?? []), f.name].sort());
      }
      for (const [app, names] of groups) {
        const cur = await this.apps.latest(app, 'android');
        if (cur && cur.build >= build) { res.skipped.push(app); continue; }
        const parts: Buffer[] = [];
        for (const n of names) parts.push(Buffer.from(await (await this.gh(n, true)).arrayBuffer()));
        const buffer = Buffer.concat(parts);
        if (buffer.length < 4 || buffer.toString('latin1', 0, 2) !== 'PK') throw new BadRequestException(`${names[0]}: это не APK`);
        await this.apps.publish({ app, platform: 'android', version, build, changelog: `Сборка ${run} с GitHub`, sendToTelegram: false } as any,
          { originalname: `${app}.apk`, buffer, size: buffer.length } as Express.Multer.File, 'github');
        res.published.push(app);
        this.log.log(`Опубликовано ${app} ${version} (${build}), ${(buffer.length / 1048576).toFixed(1)} МБ`);
      }
    } catch (e: any) {
      res.error = e?.response?.message ?? e?.message ?? String(e);
      this.log.warn(`Сборки с GitHub: ${res.error}`);
    } finally {
      this.running = false;
      await this.redis.set('apps:github:last', JSON.stringify(res), 'EX', 30 * 86400);
    }
    return res;
  }

  @Cron(CronExpression.EVERY_HOUR)
  async auto() {
    if (!this.configured) return;
    const s = await this.settings.get();
    if (s.autoSyncApps === false) return;
    await this.sync().catch(() => null);
  }
}
