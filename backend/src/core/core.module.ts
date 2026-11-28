import { Global, Module } from '@nestjs/common';
import { RealtimeGateway, RealtimeService, LocationSink } from './realtime';
import { PresenceService } from './presence.service';
import { DispatchService } from './dispatch.service';
import { OrderViewService } from './order-view.service';

@Global()
@Module({
  providers: [
    RealtimeService, PresenceService, DispatchService, OrderViewService, RealtimeGateway,
    { provide: LocationSink, useExisting: PresenceService },
  ],
  exports: [RealtimeService, PresenceService, DispatchService, OrderViewService],
})
export class CoreModule {}
