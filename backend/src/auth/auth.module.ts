// Авторизация по SMS-коду или через Telegram-бота (клиенты и водители) и по паролю (админ/диспетчер).
// Роль в JWT = контекст приложения: CLIENT для клиентского, DRIVER для водительского.
// Один и тот же номер может быть и клиентом, и водителем.
import {
  BadRequestException, Body, ForbiddenException, Controller, Get, HttpException, HttpStatus, Injectable, Module, Patch,
  Post, UnauthorizedException, Delete, Param, Headers, Ip, ConflictException,
} from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { createHash, randomBytes, randomInt } from 'crypto';
import * as bcrypt from 'bcryptjs';
import { and, desc, eq, gt, ne } from 'drizzle-orm';
import { DB, InjectDb, RedisService, SettingsService } from '../common/infra';
import * as QRCode from 'qrcode';
import { encryptCard as encryptSecret, decryptCard as decryptSecret } from '../finance/payout';
import { newTotpSecret, otpauthUrl, verifyTotp } from './totp';
import { Auth, CurrentUser, JwtAuthGuard, JwtUser } from '../common/auth';
import { SmsService } from '../notifications/notifications';
import { TelegramService } from '../finance/telegram.service';
import { consumeLogin, createLogin, getLogin, hashSecret, LOGIN_TTL } from './telegram-login';
import { cars, drivers, otpCodes, refreshTokens, savedAddresses, users } from '../db/schema';

const PHONE_RE = /^\+998\d{9}$/;
const sha = (s: string) => createHash('sha256').update(s + (process.env.JWT_SECRET ?? '')).digest('hex');

class OtpRequestDto {
  @Matches(PHONE_RE, { message: 'Телефон в формате +998XXXXXXXXX' }) phone: string;
}
class OtpVerifyDto {
  @Matches(PHONE_RE) phone: string;
  @Length(4, 4) code: string;
  @IsIn(['CLIENT', 'DRIVER']) app: 'CLIENT' | 'DRIVER';
  @IsOptional() @IsString() referralCode?: string;
}
class TgStartDto { @IsIn(['CLIENT', 'DRIVER']) app: 'CLIENT' | 'DRIVER'; }
class TgCheckDto {
  @IsString() @Length(24, 24) loginId: string;
  @IsString() @MaxLength(64) secret: string;
  @IsOptional() @IsString() referralCode?: string;
}
class PasswordLoginDto {
  @Matches(PHONE_RE) phone: string;
  @IsNotEmpty() password: string;
}
class RefreshDto { @IsNotEmpty() refreshToken: string; }
class TotpLoginDto { @IsString() @Length(32, 64) mfaToken: string; @Matches(/^\d{6}$/, { message: 'Код — 6 цифр' }) code: string; }
class TotpCodeDto { @Matches(/^\d{6}$/, { message: 'Код — 6 цифр' }) code: string; }
class PasswordChangeDto {
  @IsString() @IsNotEmpty() current: string;
  @IsString() @Length(8, 72, { message: 'Новый пароль — от 8 символов' }) next: string;
}
class LoginChangeDto {
  @Matches(/^\+998\d{9}$/, { message: 'Логин — номер телефона в формате +998XXXXXXXXX' }) phone: string;
  @IsString() @IsNotEmpty() password: string;
}
class UpdateMeDto {
  @IsOptional() @IsString() @MaxLength(60) name?: string;
  @IsOptional() @IsIn(['ru', 'uz', 'en']) language?: string;
  @IsOptional() @IsString() fcmToken?: string;
}
class AddressDto {
  @IsString() @MaxLength(40) title: string;
  @IsString() address: string;
  @IsNumber() lat: number;
  @IsNumber() lng: number;
}

@Injectable()
export class AuthService {
  constructor(
    @InjectDb() private db: DB, private jwt: JwtService, private redis: RedisService, private sms: SmsService, private tg: TelegramService,
    private settings: SettingsService,
  ) {}

  async requestOtp(phone: string) {
    // анти-спам: 1 SMS в 60 секунд и не более 5 в час на номер
    if (await this.redis.get(`otp:cooldown:${phone}`)) {
      throw new HttpException('Повторная отправка возможна через минуту', HttpStatus.TOO_MANY_REQUESTS);
    }
    const hourKey = `otp:hour:${phone}`;
    const count = await this.redis.incr(hourKey);
    if (count === 1) await this.redis.expire(hourKey, 3600);
    if (count > 5) throw new HttpException('Слишком много запросов, попробуйте позже', HttpStatus.TOO_MANY_REQUESTS);
    await this.redis.set(`otp:cooldown:${phone}`, '1', 'EX', 60);

    const code = String(randomInt(1000, 10000));
    await this.db.insert(otpCodes).values({
      phone, codeHash: sha(code), expiresAt: new Date(Date.now() + 5 * 60_000),
    });
    await this.sms.send(phone, await this.sms.otpText(code), { kind: 'OTP', ttlSec: 300 });
    // код в ответе API — только для локальной проверки: на публичном сервере (PUBLIC_URL с https://)
    // это позволило бы войти под любым номером. Явно разрешить/запретить: SMS_DEV_CODES=1/0.
    const allowDev = process.env.SMS_DEV_CODES ? process.env.SMS_DEV_CODES === '1' : !/^https:/i.test(process.env.PUBLIC_URL ?? '');
    const dev = allowDev && (await this.sms.provider()) === 'console';
    return { sent: true, ttlSec: 300, ...(dev ? { devCode: code } : {}) };
  }

  async verifyOtp(dto: OtpVerifyDto) {
    const [otp] = await this.db.select().from(otpCodes)
      .where(and(eq(otpCodes.phone, dto.phone), gt(otpCodes.expiresAt, new Date())))
      .orderBy(desc(otpCodes.createdAt)).limit(1);
    if (!otp) throw new BadRequestException('Код истёк, запросите новый');
    if (otp.attempts >= 5) throw new BadRequestException('Превышено число попыток');
    if (otp.codeHash !== sha(dto.code)) {
      await this.db.update(otpCodes).set({ attempts: otp.attempts + 1 }).where(eq(otpCodes.id, otp.id));
      throw new BadRequestException('Неверный код');
    }
    await this.db.delete(otpCodes).where(eq(otpCodes.phone, dto.phone));

    return this.loginByPhone(dto.phone, dto.app, dto.referralCode);
  }

  async passwordLogin(dto: PasswordLoginDto, ip = '') {
    // защита от перебора: 10 неудачных попыток на номер или 30 с одного IP — блокировка на 15 минут
    const keys = [`login:fail:p:${dto.phone}`, `login:fail:ip:${ip}`];
    const [byPhone, byIp] = await Promise.all(keys.map((k) => this.redis.get(k)));
    if (Number(byPhone) >= 10 || Number(byIp) >= 30) {
      throw new HttpException('Слишком много неудачных попыток входа. Попробуйте через 15 минут', HttpStatus.TOO_MANY_REQUESTS);
    }
    const fail = async () => {
      for (const k of keys) { await this.redis.incr(k); await this.redis.expire(k, 900); }
      throw new UnauthorizedException('Неверный логин или пароль');
    };
    const [user] = await this.db.select().from(users).where(eq(users.phone, dto.phone));
    if (!user?.passwordHash || !['ADMIN', 'DISPATCHER'].includes(user.role) || user.blocked) return fail();
    if (!(await bcrypt.compare(dto.password, user.passwordHash))) return fail();
    await this.redis.del(keys[0]);
    // второй фактор: пароль верный, но токены выдаются только после кода из приложения-аутентификатора
    if (user.totpEnabled && user.totpSecret) {
      const mfaToken = randomBytes(24).toString('hex');
      await this.redis.set(`mfa:${sha(mfaToken)}`, user.id, 'EX', 300);
      return { mfaRequired: true, mfaToken };
    }
    const tokens = await this.issueTokens(user.id, user.role as 'ADMIN' | 'DISPATCHER');
    const s = await this.settings.get();
    return { ...tokens, totpSetupRequired: user.role === 'ADMIN' && !!s.requireStaffTotp };
  }

  /** Вход персонала, шаг 2: код TOTP. 5 неверных кодов — токен входа сгорает. Один код нельзя использовать дважды. */
  async loginTotp(dto: { mfaToken: string; code: string }) {
    const key = `mfa:${sha(dto.mfaToken)}`;
    const userId = await this.redis.get(key);
    if (!userId) throw new UnauthorizedException('Время на ввод кода истекло. Войдите заново');
    const [user] = await this.db.select().from(users).where(eq(users.id, userId));
    if (!user?.totpSecret || user.blocked || !['ADMIN', 'DISPATCHER'].includes(user.role)) throw new UnauthorizedException();
    const step = verifyTotp(decryptSecret(user.totpSecret), dto.code);
    const replay = step !== null && !(await this.redis.set(`totp:used:${user.id}:${step}`, '1', 'EX', 120, 'NX'));
    if (step === null || replay) {
      const fails = await this.redis.incr(`${key}:fail`);
      await this.redis.expire(`${key}:fail`, 300);
      if (fails >= 5) await this.redis.del(key, `${key}:fail`);
      throw new UnauthorizedException(replay ? 'Этот код уже использован, дождитесь следующего' : 'Неверный код');
    }
    await this.redis.del(key, `${key}:fail`);
    return this.issueTokens(user.id, user.role as 'ADMIN' | 'DISPATCHER');
  }

  /** Подготовка 2FA: секрет хранится в Redis 10 минут до подтверждения кодом. */
  async totpSetup(u: JwtUser) {
    if (u.role !== 'ADMIN' && u.role !== 'DISPATCHER') throw new UnauthorizedException('Только для персонала');
    const [user] = await this.db.select().from(users).where(eq(users.id, u.sub));
    if (user.totpEnabled) throw new BadRequestException('Двухфакторный вход уже включён');
    const secret = newTotpSecret();
    await this.redis.set(`totp:pending:${u.sub}`, secret, 'EX', 600);
    const url = otpauthUrl(secret, user.phone);
    return { secret, otpauthUrl: url, qrDataUrl: await QRCode.toDataURL(url, { margin: 1, width: 220 }) };
  }

  async totpEnable(u: JwtUser, code: string) {
    const secret = await this.redis.get(`totp:pending:${u.sub}`);
    if (!secret) throw new BadRequestException('Начните настройку заново: время истекло');
    if (verifyTotp(secret, code) === null) throw new BadRequestException('Неверный код — проверьте время на телефоне');
    await this.db.update(users).set({ totpSecret: encryptSecret(secret), totpEnabled: true }).where(eq(users.id, u.sub));
    await this.redis.del(`totp:pending:${u.sub}`);
    return { totpEnabled: true };
  }

  async totpDisable(u: JwtUser, code: string) {
    const [user] = await this.db.select().from(users).where(eq(users.id, u.sub));
    if (!user?.totpEnabled || !user.totpSecret) throw new BadRequestException('Двухфакторный вход не включён');
    if (verifyTotp(decryptSecret(user.totpSecret), code) === null) throw new BadRequestException('Неверный код');
    await this.db.update(users).set({ totpSecret: null, totpEnabled: false }).where(eq(users.id, u.sub));
    return { totpEnabled: false };
  }

  /** Найти или создать пользователя по подтверждённому номеру и выдать токены (SMS-код или Telegram). */
  async loginByPhone(phone: string, app: 'CLIENT' | 'DRIVER', referralCode?: string, telegramId?: string) {
    const dto = { phone, referralCode };
    // этот Telegram-аккаунт теперь принадлежит данному номеру (у прежнего владельца отвязываем)
    if (telegramId) await this.db.update(users).set({ telegramId: null }).where(and(eq(users.telegramId, telegramId), ne(users.phone, phone)));
    let [user] = await this.db.select().from(users).where(eq(users.phone, dto.phone));
    let isNew = false;
    if (!user) {
      let referredById: string | undefined;
      if (dto.referralCode) {
        const [ref] = await this.db.select().from(users).where(eq(users.referralCode, dto.referralCode.toUpperCase()));
        referredById = ref?.id;
      }
      [user] = await this.db.insert(users).values({ phone: dto.phone, referredById, telegramId }).returning();
      isNew = true;
    }
    if (user.blocked) throw new UnauthorizedException('Аккаунт заблокирован');
    if (telegramId && user.telegramId !== telegramId) await this.db.update(users).set({ telegramId }).where(eq(users.id, user.id));
    return { ...(await this.issueTokens(user.id, app)), isNew };
  }

  async telegramStart(app: 'CLIENT' | 'DRIVER') {
    const bot = await this.tg.status().catch(() => null);
    if (!bot?.connected || !bot.username) throw new BadRequestException('Вход через Telegram пока не настроен. Войдите по SMS-коду');
    const { loginId, secret } = await createLogin(this.redis, app);
    return { loginId, secret, bot: bot.username, url: `https://t.me/${bot.username}?start=login_${loginId}`, expiresInSec: LOGIN_TTL };
  }

  async telegramCheck(dto: { loginId: string; secret: string; referralCode?: string }) {
    const l = await getLogin(this.redis, dto.loginId);
    if (!l) throw new HttpException('Время на вход истекло. Нажмите «Войти через Telegram» ещё раз', HttpStatus.GONE);
    if (l.secretHash !== hashSecret(dto.secret)) throw new UnauthorizedException('Неверный запрос входа');
    if (l.status !== 'CONFIRMED' || !l.phone) return { status: 'WAIT' };
    await consumeLogin(this.redis, dto.loginId); // одноразово
    const res = await this.loginByPhone(l.phone, l.app, dto.referralCode, l.telegramId);
    if (l.app === 'DRIVER' && l.chat) {
      // водитель сразу привязан к боту: баланс и вывод денег без отдельной привязки
      const [d] = await this.db.select({ id: drivers.id }).from(drivers).innerJoin(users, eq(users.id, drivers.userId))
        .where(eq(users.phone, l.phone));
      if (d) {
        await this.db.update(drivers).set({ telegramChatId: null }).where(eq(drivers.telegramChatId, l.chat));
        await this.db.update(drivers).set({ telegramChatId: l.chat }).where(eq(drivers.id, d.id));
      }
    }
    return { status: 'CONFIRMED', ...res };
  }

  async issueTokens(userId: string, role: JwtUser['role']) {
    const [driver] = role === 'DRIVER'
      ? await this.db.select({ id: drivers.id }).from(drivers).where(eq(drivers.userId, userId))
      : [];
    const payload: JwtUser = { sub: userId, role, ...(driver ? { driverId: driver.id } : {}) };
    const accessToken = this.jwt.sign(payload, { expiresIn: role === 'ADMIN' || role === 'DISPATCHER' ? '12h' : '1d' });
    const refreshToken = randomBytes(32).toString('hex');
    await this.db.insert(refreshTokens).values({
      userId, tokenHash: sha(refreshToken + role), expiresAt: new Date(Date.now() + 60 * 86400_000),
    });
    // роль закодирована в refresh-токене, чтобы при обновлении сохранить контекст приложения
    return { accessToken, refreshToken: `${role}.${refreshToken}`, role };
  }

  async refresh(token: string) {
    const [role, raw] = token.split('.');
    if (!raw) throw new UnauthorizedException();
    const [rt] = await this.db.select().from(refreshTokens).where(eq(refreshTokens.tokenHash, sha(raw + role)));
    if (!rt || rt.revoked || rt.expiresAt < new Date()) throw new UnauthorizedException('Сессия истекла');
    await this.db.update(refreshTokens).set({ revoked: true }).where(eq(refreshTokens.id, rt.id)); // ротация
    return this.issueTokens(rt.userId, role as JwtUser['role']);
  }

  async me(u: JwtUser) {
    const [user] = await this.db.select().from(users).where(eq(users.id, u.sub));
    // внутренние поля персонала (заметка операторов, кто заблокировал) клиенту не показываются
    const { passwordHash, totpSecret, operatorNote, blockedById, ...safe } = user;
    let driver = null;
    if (u.role === 'DRIVER') {
      const [d] = await this.db.select().from(drivers).where(eq(drivers.userId, u.sub));
      if (d) {
        const [car] = await this.db.select().from(cars).where(eq(cars.driverId, d.id));
        driver = { ...d, car: car ?? null };
      }
    }
    return { ...safe, appRole: u.role, driver };
  }
}

@Controller('auth')
class AuthController {
  constructor(private auth: AuthService) {}
  @Post('otp/request') request(@Body() dto: OtpRequestDto) { return this.auth.requestOtp(dto.phone); }
  @Post('otp/verify') verify(@Body() dto: OtpVerifyDto) { return this.auth.verifyOtp(dto); }
  @Post('telegram/start') tgStart(@Body() dto: TgStartDto) { return this.auth.telegramStart(dto.app); }
  @Post('telegram/check') tgCheck(@Body() dto: TgCheckDto) { return this.auth.telegramCheck(dto); }
  @Post('login') login(@Body() dto: PasswordLoginDto, @Ip() ip: string) { return this.auth.passwordLogin(dto, ip); }
  @Post('login/totp') loginTotp(@Body() dto: TotpLoginDto) { return this.auth.loginTotp(dto); }
  @Post('refresh') refresh(@Body() dto: RefreshDto) { return this.auth.refresh(dto.refreshToken); }
}

@Controller('me')
@Auth()
class MeController {
  constructor(private auth: AuthService, @InjectDb() private db: DB) {}

  @Get() async me(@CurrentUser() u: JwtUser, @Headers('x-app-version') ver?: string, @Headers('x-app-build') build?: string,
    @Headers('x-app-platform') platform?: string) {
    if (build && Number.isInteger(Number(build))) {
      await this.db.update(users).set({ appVersion: ver ?? null, appBuild: Number(build), appPlatform: platform ?? null }).where(eq(users.id, u.sub));
    }
    return this.auth.me(u);
  }

  /** Сотрудник меняет свой пароль. Все прочие входы (refresh-токены) отзываются — на других устройствах нужно войти заново. */
  @Post('password') async changePassword(@CurrentUser() u: JwtUser, @Body() dto: PasswordChangeDto) {
    if (!['ADMIN', 'DISPATCHER'].includes(u.role)) throw new ForbiddenException('Пароль есть только у сотрудников парка');
    const [me] = await this.db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, u.sub));
    if (!me?.hash || !(await bcrypt.compare(dto.current, me.hash))) throw new BadRequestException('Текущий пароль указан неверно');
    if (dto.next === dto.current) throw new BadRequestException('Новый пароль совпадает со старым');
    if (/^(admin12345|12345678|password|qwerty123)$/i.test(dto.next) || /^(\d)\1+$/.test(dto.next))
      throw new BadRequestException('Слишком простой пароль');
    await this.db.update(users).set({ passwordHash: await bcrypt.hash(dto.next, 10) }).where(eq(users.id, u.sub));
    await this.db.update(refreshTokens).set({ revoked: true }).where(eq(refreshTokens.userId, u.sub));
    return { ok: true };
  }

  /** Сотрудник меняет свой логин (номер телефона для входа в панель). Нужен текущий пароль; прочие входы отзываются. */
  @Post('login') async changeLogin(@CurrentUser() u: JwtUser, @Body() dto: LoginChangeDto) {
    if (!['ADMIN', 'DISPATCHER'].includes(u.role)) throw new ForbiddenException('Логин меняют только сотрудники парка');
    const [me] = await this.db.select({ hash: users.passwordHash, phone: users.phone }).from(users).where(eq(users.id, u.sub));
    if (!me?.hash || !(await bcrypt.compare(dto.password, me.hash))) throw new BadRequestException('Пароль указан неверно');
    if (dto.phone === me.phone) throw new BadRequestException('Новый логин совпадает с текущим');
    const [taken] = await this.db.select({ id: users.id }).from(users).where(eq(users.phone, dto.phone));
    if (taken) throw new ConflictException('Этот номер уже занят другим пользователем (клиентом, водителем или сотрудником)');
    await this.db.update(users).set({ phone: dto.phone }).where(eq(users.id, u.sub));
    await this.db.update(refreshTokens).set({ revoked: true }).where(eq(refreshTokens.userId, u.sub));
    return { ok: true, phone: dto.phone };
  }

  @Patch() async update(@CurrentUser() u: JwtUser, @Body() dto: UpdateMeDto) {
    await this.db.update(users).set(dto).where(eq(users.id, u.sub));
    return this.auth.me(u);
  }

  @Post('totp/setup') totpSetup(@CurrentUser() u: JwtUser) { return this.auth.totpSetup(u); }
  @Post('totp/enable') totpEnable(@CurrentUser() u: JwtUser, @Body() dto: TotpCodeDto) { return this.auth.totpEnable(u, dto.code); }
  @Post('totp/disable') totpDisable(@CurrentUser() u: JwtUser, @Body() dto: TotpCodeDto) { return this.auth.totpDisable(u, dto.code); }

  @Get('addresses') addresses(@CurrentUser() u: JwtUser) {
    return this.db.select().from(savedAddresses).where(eq(savedAddresses.userId, u.sub));
  }
  @Post('addresses') async addAddress(@CurrentUser() u: JwtUser, @Body() dto: AddressDto) {
    const [row] = await this.db.insert(savedAddresses).values({ ...dto, userId: u.sub }).returning();
    return row;
  }
  @Delete('addresses/:id') async delAddress(@CurrentUser() u: JwtUser, @Param('id') id: string) {
    await this.db.delete(savedAddresses).where(and(eq(savedAddresses.id, id), eq(savedAddresses.userId, u.sub)));
    return { ok: true };
  }
}

@Module({
  imports: [JwtModule.register({ global: true, secret: process.env.JWT_SECRET || 'dev-secret' })],
  controllers: [AuthController, MeController],
  providers: [AuthService, JwtAuthGuard],
  exports: [AuthService],
})
export class AuthModule {}
