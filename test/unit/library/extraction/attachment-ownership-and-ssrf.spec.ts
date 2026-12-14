import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import { SsrfGuardService } from '@/modules/library/core';
import { AttachmentStorageController } from '@/modules/library/extraction/controllers/attachment-storage.controller';
import { AttachmentsService } from '@/modules/library/extraction/services/attachments.service';

describe('Library Attachment Ownership & SSRF Pinned Lookup', () => {
  const USER_B = '22222222-2222-4222-8222-222222222222';
  const PROJECT_SPACE = '33333333-3333-4333-8333-333333333333';
  const ITEM_ID = '55555555-5555-4555-8555-555555555555';
  const BLOB_ID = '66666666-6666-4666-8666-666666666666';

  describe('Blob Ownership & SSRF Pinned Lookup (S-1, S-2, S-3, S-11)', () => {
    it('blocks cross-tenant blob attachment, cross-space file streaming, and open redirects', async () => {
      const service = new AttachmentsService(
        fromPartial({
          findFirst: jest.fn().mockResolvedValue(null),
        }),
        fromPartial({ executeInTransaction: jest.fn() }),
        fromPartial({ itemExists: jest.fn().mockResolvedValue(true) }),
        fromPartial({
          verifyBlobOwnership: jest.fn().mockResolvedValue(false),
        }),
      );

      await expect(
        service.createAttachment(
          {
            userId: USER_B,
            itemId: ITEM_ID,
            filename: 'stolen.pdf',
            fileId: BLOB_ID,
          },
          PROJECT_SPACE,
        ),
      ).rejects.toThrow(ForbiddenException);

      const storageController = new AttachmentStorageController(
        fromPartial({
          verifyBlobOwnership: jest.fn().mockResolvedValue(false),
          readOwnedFile: jest.fn(),
        }),
        fromPartial({
          hasActiveAttachmentForFileInSpace: jest.fn().mockResolvedValue(false),
          getItemAttachment: jest.fn().mockResolvedValue({
            attachment: {
              id: 'att-ext',
              filename: 'link.pdf',
              fileId: null,
              url: 'https://evil.example.com/phishing',
            },
          }),
        }),
      );

      await expect(
        storageController.streamLibraryFile(
          USER_B,
          BLOB_ID,
          fromPartial({}),
          PROJECT_SPACE,
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        storageController.streamAttachmentContent(
          USER_B,
          'att-ext',
          fromPartial({ headers: {} }),
          fromPartial({ redirect: jest.fn() }),
          undefined,
          PROJECT_SPACE,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('pins outbound HTTP requests directly to the pre-validated IP without re-querying DNS', async () => {
      const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            hostHeader: req.headers.host,
            ok: true,
          }),
        );
      });

      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', () => resolve()),
      );

      try {
        const addr = server.address() as AddressInfo;
        // Hostname .invalid never resolves in real DNS; fetchWithPinnedIp must connect using pinned 127.0.0.1
        const response = await SsrfGuardService.fetchWithPinnedIp(
          `http://rebind-test.invalid:${addr.port}/feed.json`,
          '127.0.0.1',
          {
            method: 'GET',
            headers: new Headers({ Accept: 'application/json' }),
            signal: AbortSignal.timeout(5000),
          },
        );
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
          hostHeader: string;
          ok: boolean;
        };
        expect(body).toEqual({
          hostHeader: `rebind-test.invalid:${addr.port}`,
          ok: true,
        });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});
