import { ForbiddenException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { AuthzContext } from '@/modules/identity/authz';
import { IngestionController } from '@/modules/library/ingestion/controllers/ingestion.controller';
import { CurationController } from '@/modules/library/ingestion/controllers/curation.controller';
import { FeedsController } from '@/modules/library/ingestion/controllers/feeds.controller';
import { RetractionController } from '@/modules/library/ingestion/controllers/retraction.controller';
import type { IngestionService } from '@/modules/library/ingestion/services/ingestion.service';
import type { UrlCaptureService } from '@/modules/library/ingestion/services/url-capture.service';
import type { DuplicateDetectorService } from '@/modules/library/ingestion/services/duplicate-detector.service';
import type { DuplicateMergerService } from '@/modules/library/ingestion/services/duplicate-merger.service';
import type { QualityService } from '@/modules/library/ingestion/services/ingestion-verifier.service';
import type { FeedsService } from '@/modules/library/ingestion/services/feeds.service';
import type { RetractionService } from '@/modules/library/ingestion/services/retraction.service';
import type {
  IngestionSubmissionDto,
  CaptureUrlDto,
} from '@/modules/library/ingestion/dto/ingestion.dto';
import type { MergeDuplicatesDto } from '@/modules/library/ingestion/dto/curation.dto';

describe('library ingestion controller canonical space scope', () => {
  const USER_SPACE = '11111111-1111-4111-8111-111111111111';
  const PROJECT_SPACE = '22222222-2222-4222-8222-222222222222';
  const FORGED_SPACE = '33333333-3333-4333-8333-333333333333';
  const USER_ID = USER_SPACE;

  const authz = (spaceId: string, isPersonalSpace: boolean) =>
    fromPartial<AuthzContext>({ spaceId, isPersonalSpace });

  it('uses the authorized project space and ignores a forged body space', async () => {
    const submitFromDto = jest.fn().mockResolvedValue({ runId: 'run-1' });
    const ingestionService = fromPartial<IngestionService>({ submitFromDto });
    const urlCaptureService = fromPartial<UrlCaptureService>({});
    const controller = new IngestionController(
      ingestionService,
      urlCaptureService,
    );
    const dto = Object.assign(
      fromPartial<IngestionSubmissionDto>({ idempotencyKey: 'key-1' }),
      { spaceId: FORGED_SPACE },
    );

    await controller.submit(
      USER_ID,
      undefined,
      dto,
      PROJECT_SPACE,
      authz(PROJECT_SPACE, false),
    );

    expect(submitFromDto).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, projectId: PROJECT_SPACE }),
    );
  });

  it('maps a personal space to the personal service scope', async () => {
    const submitFromDto = jest.fn().mockResolvedValue({ runId: 'run-1' });
    const ingestionService = fromPartial<IngestionService>({ submitFromDto });
    const controller = new IngestionController(
      ingestionService,
      fromPartial<UrlCaptureService>({}),
    );

    await controller.submit(
      USER_ID,
      undefined,
      fromPartial<IngestionSubmissionDto>({}),
      USER_SPACE,
      authz(USER_SPACE, true),
    );

    expect(submitFromDto).toHaveBeenCalledWith(
      expect.objectContaining({ userId: USER_ID, projectId: undefined }),
    );
  });

  it('rejects a scope that is not the authorized authz context', async () => {
    const ingestionService = fromPartial<IngestionService>({
      submitFromDto: jest.fn(),
    });
    const controller = new IngestionController(
      ingestionService,
      fromPartial<UrlCaptureService>({}),
    );

    await expect(
      controller.submit(
        USER_ID,
        undefined,
        fromPartial<IngestionSubmissionDto>({}),
        PROJECT_SPACE,
        authz(FORGED_SPACE, false),
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('passes the canonical route space to URL capture for personal and project flows', async () => {
    const captureUrl = jest.fn().mockResolvedValue({ previewToken: 'token' });
    const controller = new IngestionController(
      fromPartial<IngestionService>({}),
      fromPartial<UrlCaptureService>({ captureUrl }),
    );
    const dto = fromPartial<CaptureUrlDto>({
      url: 'https://example.org/paper',
    });

    await controller.captureUrl(
      USER_ID,
      dto,
      USER_SPACE,
      authz(USER_SPACE, true),
    );
    await controller.captureUrl(
      USER_ID,
      dto,
      PROJECT_SPACE,
      authz(PROJECT_SPACE, false),
    );

    expect(captureUrl).toHaveBeenNthCalledWith(1, dto.url, {
      spaceId: USER_SPACE,
      projectId: undefined,
      userId: USER_ID,
    });
    expect(captureUrl).toHaveBeenNthCalledWith(2, dto.url, {
      spaceId: PROJECT_SPACE,
      projectId: PROJECT_SPACE,
      userId: USER_ID,
    });
  });

  it('uses the route space for curation and never the DTO scope', async () => {
    const detectDuplicates = jest.fn().mockResolvedValue([]);
    const mergeDuplicates = jest.fn().mockResolvedValue({ merged: true });
    const controller = new CurationController(
      fromPartial<DuplicateDetectorService>({ detectDuplicates }),
      fromPartial<DuplicateMergerService>({ mergeDuplicates }),
      fromPartial<QualityService>({}),
    );
    const dto = Object.assign(
      fromPartial<MergeDuplicatesDto>({
        primaryItemId: '44444444-4444-4444-8444-444444444444',
        duplicateItemIds: ['55555555-5555-4555-8555-555555555555'],
      }),
      { spaceId: FORGED_SPACE },
    );

    await controller.getDuplicates(
      USER_ID,
      PROJECT_SPACE,
      authz(PROJECT_SPACE, false),
    );
    await controller.mergeDuplicates(
      USER_ID,
      dto,
      PROJECT_SPACE,
      authz(PROJECT_SPACE, false),
    );

    expect(detectDuplicates).toHaveBeenCalledWith(USER_ID, PROJECT_SPACE);
    expect(mergeDuplicates).toHaveBeenCalledWith(USER_ID, dto, PROJECT_SPACE);
  });

  it('uses the authorized route space for feeds and retractions', async () => {
    const getSubscriptions = jest.fn().mockResolvedValue([]);
    const feedsController = new FeedsController(
      fromPartial<FeedsService>({ getSubscriptions }),
    );
    const getStats = jest.fn().mockResolvedValue({});
    const retractionController = new RetractionController(
      fromPartial<RetractionService>({ getStats }),
    );

    await feedsController.getSubscriptions(USER_ID, PROJECT_SPACE);
    await retractionController.getStats(
      USER_ID,
      PROJECT_SPACE,
      authz(PROJECT_SPACE, false),
    );

    expect(getSubscriptions).toHaveBeenCalledWith(PROJECT_SPACE);
    expect(getStats).toHaveBeenCalledWith(USER_ID, PROJECT_SPACE);
  });
});
