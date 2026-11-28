// Guards и декораторы авторизации.
import {
  CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata,
  UnauthorizedException, createParamDecorator, applyDecorators, UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Role } from '../db/schema';

export interface JwtUser { sub: string; role: Role; driverId?: string }

export const ROLES_KEY = 'roles';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private jwt: JwtService, private reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers['authorization'];
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Нет токена');
    try {
      req.user = this.jwt.verify<JwtUser>(header.slice(7));
    } catch {
      throw new UnauthorizedException('Токен недействителен или истёк');
    }
    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (roles?.length && !roles.includes(req.user.role)) throw new ForbiddenException('Недостаточно прав');
    return true;
  }
}

/** @Auth() — любой авторизованный; @Auth('ADMIN','DISPATCHER') — только указанные роли. */
export const Auth = (...roles: Role[]) => applyDecorators(SetMetadata(ROLES_KEY, roles), UseGuards(JwtAuthGuard));

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): JwtUser =>
  ctx.switchToHttp().getRequest().user);
