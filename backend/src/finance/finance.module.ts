// Финансы: оплата заказов, пополнение и вывод средств водителей, Telegram-бот.
import { BadRequestException, Body, Controller, ForbiddenException, Get, Global, Headers, HttpCode, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { OrdersModule } from '../orders/orders.module';
import { PaymentsService } from './payments.service';
import { WithdrawalsService } from './withdrawals.service';
import { TelegramService } from './telegram.service';
import { TelegramBotService } from './telegram-bot.service';

class PayDto { @IsIn(['CLICK', 'PAYME']) provider: 'CLICK' | 'PAYME'; }
class TopupDto { @Type(() => Number) @IsInt() @Min(1) amount: number; @IsIn(['CLICK', 'PAYME']) provider: 'CLICK' | 'PAYME'; }
class WithdrawDto {
  @Type(() => Number) @IsInt() @Min(1) amount: number;
  @IsOptional() @IsString() card?: string;
  @IsOptional() @IsBoolean() useLast?: boolean;
}
class ReasonDto { @IsOptional() @IsString() reason?: string; }
class TgConnectDto { @IsOptional() @IsString() token?: string; @IsOptional() @IsString() baseUrl?: string; }
class TgTestDto { @IsString() chatId: string; @IsOptional() @IsString() text?: string; }

@Controller()
class FinanceController {
  constructor(private pay: PaymentsService, private wd: WithdrawalsService, private tg: TelegramService, private bot: TelegramBotService) {}

  private did(u: JwtUser) { if (!u.driverId) throw new ForbiddenException('Нет профиля водителя'); return u.driverId; }

  // ---- клиент
  @Post('orders/:id/pay') @Auth('CLIENT')
  orderPay(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: PayDto) { return this.pay.orderLink(u.sub, id, dto.provider); }

  // ---- водитель: пополнение, вывод, Telegram
  @Post('driver/topup') @Auth('DRIVER')
  topup(@CurrentUser() u: JwtUser, @Body() dto: TopupDto) { return this.pay.topup(this.did(u), dto.amount, dto.provider); }

  @Get('driver/withdrawals/available') @Auth('DRIVER')
  async available(@CurrentUser() u: JwtUser) {
    const last = await this.wd.lastCard(this.did(u));
    return { ...(await this.wd.available(this.did(u))), lastCard: last?.masked ?? null, automatic: this.wd.provider.automatic };
  }
  @Get('driver/withdrawals') @Auth('DRIVER')
  myWithdrawals(@CurrentUser() u: JwtUser) { return this.wd.list({ driverId: this.did(u) }, 50); }
  @Post('driver/withdrawals') @Auth('DRIVER')
  withdraw(@CurrentUser() u: JwtUser, @Body() dto: WithdrawDto) {
    return this.wd.request(this.did(u), dto.amount, { pan: dto.card, useLast: dto.useLast }, 'APP');
  }
  @Post('driver/telegram/link') @Auth('DRIVER')
  link(@CurrentUser() u: JwtUser) { return this.tg.linkCode(this.did(u)); }

  // ---- вебхуки платёжных систем и Telegram
  @Post('payments/click/prepare') @HttpCode(200) clickPrepare(@Body() b: any) { return this.pay.click(b, 'prepare'); }
  @Post('payments/click/complete') @HttpCode(200) clickComplete(@Body() b: any) { return this.pay.click(b, 'complete'); }
  @Post('payments/payme') @HttpCode(200) payme(@Headers('authorization') a: string, @Body() b: any) { return this.pay.payme(a, b); }

  @Post('telegram/webhook/:secret') @HttpCode(200)
  async telegram(@Param('secret') secret: string, @Headers('x-telegram-bot-api-secret-token') header: string, @Body() update: any) {
    if (!(await this.tg.verifySecret(secret))) throw new NotFoundException();
    // Telegram дублирует секрет в заголовке — проверяем, если он передан
    if (header && !(await this.tg.verifySecret(header))) throw new NotFoundException();
    await this.tg.dispatch(update);
    return { ok: true };
  }

  // ---- подключение бота из админ-панели
  @Get('admin/telegram') @Auth('ADMIN', 'DISPATCHER')
  tgStatus() { return this.tg.status(); }
  @Post('admin/telegram/connect') @Auth('ADMIN')
  tgConnect(@Body() dto: TgConnectDto) { return this.tg.connect(dto.token, dto.baseUrl); }
  @Post('admin/telegram/disconnect') @Auth('ADMIN')
  tgDisconnect() { return this.tg.disconnect(); }
  @Post('admin/telegram/test') @Auth('ADMIN', 'DISPATCHER')
  async tgTest(@Body() dto: TgTestDto) {
    if (!(await this.tg.enabled())) throw new BadRequestException('Бот не подключён');
    await this.tg.api('sendMessage', { chat_id: dto.chatId, text: dto.text ?? 'SuperTaxi: проверка связи. Бот подключён и может писать в этот чат.' });
    return { ok: true };
  }

  // ---- оператор
  @Get('admin/withdrawals') @Auth('ADMIN', 'DISPATCHER')
  adminWithdrawals(@Query('status') status?: string) { return this.wd.list({ status: status ? status.split(',') : undefined }, 300); }
  @Post('admin/withdrawals/:id/execute') @Auth('ADMIN')
  execute(@CurrentUser() u: JwtUser, @Param('id') id: string) { return this.wd.execute(id, u.sub); }
  @Post('admin/withdrawals/:id/paid') @Auth('ADMIN')
  paid(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: ReasonDto) { return this.wd.markPaid(id, u.sub, dto.reason); }
  @Post('admin/withdrawals/:id/reject') @Auth('ADMIN')
  reject(@CurrentUser() u: JwtUser, @Param('id') id: string, @Body() dto: ReasonDto) { return this.wd.reject(id, u.sub, dto.reason ?? 'Отклонено оператором'); }
  @Get('admin/payments') @Auth('ADMIN', 'DISPATCHER')
  payments(@Query('status') status?: string) { return this.pay.list(300, status ? status.split(',') : undefined); }
}

@Global()
@Module({
  imports: [OrdersModule],
  controllers: [FinanceController],
  providers: [PaymentsService, WithdrawalsService, TelegramService, TelegramBotService],
  exports: [WithdrawalsService, TelegramService],
})
export class FinanceModule {}
