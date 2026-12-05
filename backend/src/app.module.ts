import { RadioModule } from './radio/radio.module';
import { RoutesModule } from './routes/routes.module';
import { MapsModule } from './maps/maps.module';
import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { InfraModule } from './common/infra';
import { NotificationsModule } from './notifications/notifications';
import { AuthModule } from './auth/auth.module';
import { BillingModule } from './billing/billing.module';
import { CoreModule } from './core/core.module';
import { OrdersModule } from './orders/orders.module';
import { FinanceModule } from './finance/finance.module';
import { AdminModule } from './admin/admin.module';
import { ServiceModule } from './service/service.module';
import { AppsModule } from './system/apps.module';
import { SystemModule } from './system/system.module';
import { AuditModule } from './audit/audit.module';

@Module({
  imports: [
    ScheduleModule.forRoot(), InfraModule, AuditModule, NotificationsModule, AuthModule, BillingModule, CoreModule,
    OrdersModule, FinanceModule, AdminModule, ServiceModule, AppsModule, SystemModule, MapsModule, RoutesModule, RadioModule,
  ],
})
export class AppModule {}
