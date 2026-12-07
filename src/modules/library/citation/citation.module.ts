import { Global, Module } from '@nestjs/common';
import { CoreModule } from '@/core';
import { LibraryCoreModule } from '@/modules/library/core/core.module';
import { FilesModule } from '@/modules/files/files.module';
import { CitationFacade, CITATION_FACADE } from './services/citation.facade';

// Presentation
import { CitationController } from './controllers/citation.controller';
import { ExportsController } from './controllers/exports.controller';

// Services
import { CitationService } from './services/citation.service';
import { QueryResolverService } from './services/query-resolver.service';
import { DoiContentNegotiationService } from './services/doi-negotiation.service';
import {
  CslEngineService,
  CslLocaleLoaderService,
  CslStyleFormatterService,
} from './services/csl-engine.service';
import { TcvnCitationFormatterService } from './domain/tcvn-citation.domain';
import { CslRepositoryService } from './services/csl-repository.service';
import { ExportsService } from './services/exports.service';
import { PdfBakerService } from './services/pdf-baker.service';
import { ExportsRepository } from './repositories/exports.repository';

// Domain
import { CslStyleRegistry } from './domain/citation.domain';

/**
 * Citation Bounded Context Unified Module (Supporting Domain).
 *
 * Dedicated strictly to Academic Citation & Publishing:
 * - CSL (Citation Style Language) Execution Engine
 * - Citation Formatting across 10,000+ Journal Styles (APA, IEEE, Nature, Harvard...)
 * - Dynamic CSL Repository & Style Catalog Fetcher
 * - DOI Content Negotiation
 * - Bibliography & Library Exporting (BibTeX, RIS, CSV, CSL-JSON)
 * - PDF Annotation Baking
 */
@Global()
@Module({
  imports: [CoreModule, LibraryCoreModule, FilesModule],
  controllers: [CitationController, ExportsController],
  providers: [
    CitationFacade,
    {
      provide: CITATION_FACADE,
      useExisting: CitationFacade,
    },
    CslRepositoryService,
    CitationService,
    QueryResolverService,
    DoiContentNegotiationService,
    CslEngineService,
    CslLocaleLoaderService,
    CslStyleFormatterService,
    TcvnCitationFormatterService,
    CslStyleRegistry,
    ExportsService,
    ExportsRepository,
    PdfBakerService,
  ],
  exports: [
    CITATION_FACADE,
    CitationFacade,
    DoiContentNegotiationService,
    QueryResolverService,
  ],
})
export class CitationModule {
  readonly moduleName = 'CitationModule';
}
