import { BuildInfoService, HealthCheckServiceModule, RedisCacheModule } from '@arcaai/applications';
import { CoreDatabaseModule } from '@arcaai/domains';
import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { AdminHealthServicesController } from './admin-health-services.controller';
import { ApiHealthController } from './health.controller';
import { DatabaseReadinessMonitor } from './database-readiness.monitor';
import { RedisReadinessMonitor } from './redis-readiness.monitor';

@Module({
  // `RedisCacheModule` (deduplicated, @Global) gives the readiness monitor the cache connection to PING.
  // `CoreDatabaseModule` gives the database readiness monitor the request-path Prisma client
  // (`CORE_DATABASE_SERVICE`; the module instance is shared with the app's, so no second pool).
  imports: [HealthCheckServiceModule, HttpModule, RedisCacheModule.register(), CoreDatabaseModule],
  // Two controllers, one module: the public k8s probes (`health`) and the
  // admin-plane downstream probes (`admin/health/services`) split by
  // but still share this module's `HttpModule` + config wiring.
  controllers: [ApiHealthController, AdminHealthServicesController],
  // `BuildInfoService` is a plain class (no `@Injectable()` — its constructor
  // takes a path + test seams, not injectable services), so it is provided
  // via factory rather than relying on Nest's constructor-param reflection.
  // Read once at boot and cached.
  providers: [{ provide: BuildInfoService, useFactory: () => new BuildInfoService() }, RedisReadinessMonitor, DatabaseReadinessMonitor],
})
export class HealthModule {}
