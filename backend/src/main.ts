import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger, RequestMethod } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';

async function bootstrap() {
  // на публичном сервере (https) без надёжного JWT_SECRET любой сможет подделать токен администратора
  const secret = process.env.JWT_SECRET ?? '';
  if (/^https:/i.test(process.env.PUBLIC_URL ?? '') && (secret.length < 32 || secret === 'dev-secret')) {
    throw new Error('JWT_SECRET не задан или слишком короткий (нужно 32+ символа). Запуск на публичном сервере остановлен');
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // публичные страницы без префикса: скачивание приложений и ссылка отслеживания поездки
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback, uniquelocal'); // реальный IP клиента за Caddy/nginx — для лимита попыток входа
  app.setGlobalPrefix('api', { exclude: ['health', { path: 'download', method: RequestMethod.GET },
    { path: 'download/:file', method: RequestMethod.GET }, { path: 't/:token', method: RequestMethod.GET }] });
  app.enableCors({ origin: (process.env.CORS_ORIGINS ?? '*').split(',') });
  // Click присылает вебхуки как application/x-www-form-urlencoded
  app.useBodyParser('urlencoded', { extended: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidUnknownValues: false }));
  app.getHttpAdapter().get('/health', (_req: any, res: any) => res.json({ ok: true }));
  app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  Logger.log(`SuperTaxi API: http://localhost:${port}/api`, 'Bootstrap');
}
bootstrap();
