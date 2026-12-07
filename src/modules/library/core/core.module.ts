import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CoreModule as AppCoreModule } from '@/core';
import { AccessModule } from '@/modules/project/project/access';

// Configuration
import { libraryConfig, LibraryConfigService } from './config/library.config';

// Core Cross-Cutting Concerns
import { SsrfGuardService } from './services/ssrf-guard.service';
import { HttpClient } from './services/http-client.service';

// Resilience Patterns
import { ResilienceRegistryService } from './resilience/resilience-registry.service';

/**
 * Library Core Module — Lean Infrastructure, Domain Primitives & Cross-Cutting Concerns.
 *
 * Provides:
 * - Domain Primitives (Zotero v42 schema, Bibliographic mappings, CSL utilities)
 * - Resilience (Circuit Breaker, Rate Limiter, Resilience Registry)
 * - Security (SSRF Guard)
 * - 12-Factor Typed Configuration
 */
@Module({
  imports: [
    ConfigModule.forFeature(libraryConfig),
    AppCoreModule,
    AccessModule,
  ],
  providers: [
    LibraryConfigService,
    SsrfGuardService,
    HttpClient,
    ResilienceRegistryService,
  ],
  exports: [
    AccessModule,
    LibraryConfigService,
    SsrfGuardService,
    HttpClient,
    ResilienceRegistryService,
  ],
})
export class LibraryCoreModule {
  readonly moduleName = 'LibraryCoreModule';
}
