import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { SpaceAccessService } from '@/modules/ai/access/services/space.service';
import type { ChatRepository } from '@/modules/ai/chat/chat.repository';
import { WorkspaceController } from '@/modules/ai/chat/controllers/workspace.controller';
import {
  isPublicIpAddress,
  isSafeResolvedExternalUrl,
} from '@/modules/ai/chat/domain/url.validator';
import { SessionService } from '@/modules/ai/chat/services/session.service';
import type { IAiEnginePort } from '@/modules/ai/engine/engine.port';

const lookupTo = (...addresses: string[]) =>
  jest.fn().mockResolvedValue(
    addresses.map((address) => ({
      address,
      family: address.includes(':') ? 6 : 4,
    })),
  );

describe('AI chat hardening', () => {
  describe('isSafeResolvedExternalUrl', () => {
    it('accepts hosts resolving only to public addresses', async () => {
      await expect(
        isSafeResolvedExternalUrl('https://api.example-llm.com/v1', {
          lookup: lookupTo('93.184.216.34'),
        }),
      ).resolves.toBe(true);
    });

    it('blocks hostnames resolving to private/loopback/metadata IPs', async () => {
      for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '::1']) {
        await expect(
          isSafeResolvedExternalUrl('https://rebind.example-llm.com/v1', {
            lookup: lookupTo(ip),
          }),
        ).resolves.toBe(false);
      }
    });

    it('blocks when any resolved address is private', async () => {
      await expect(
        isSafeResolvedExternalUrl('https://mixed.example-llm.com', {
          lookup: lookupTo('93.184.216.34', '192.168.0.9'),
        }),
      ).resolves.toBe(false);
    });

    it('fails closed on DNS errors and empty answers', async () => {
      await expect(
        isSafeResolvedExternalUrl('https://nx.example-llm.com', {
          lookup: jest.fn().mockRejectedValue(new Error('ENOTFOUND')),
        }),
      ).resolves.toBe(false);
      await expect(
        isSafeResolvedExternalUrl('https://empty.example-llm.com', {
          lookup: lookupTo(),
        }),
      ).resolves.toBe(false);
    });

    it('enforces https when requested without resolving http hosts', async () => {
      const lookup = lookupTo('93.184.216.34');
      await expect(
        isSafeResolvedExternalUrl('http://api.example-llm.com', {
          httpsOnly: true,
          lookup,
        }),
      ).resolves.toBe(false);
      expect(lookup).not.toHaveBeenCalled();
    });

    it('classifies IP literals', () => {
      expect(isPublicIpAddress('8.8.8.8')).toBe(true);
      expect(isPublicIpAddress('100.64.0.1')).toBe(false);
      expect(isPublicIpAddress('::ffff:10.0.0.1')).toBe(false);
      expect(isPublicIpAddress('not-an-ip')).toBe(false);
    });
  });

  describe('MCP role enforcement', () => {
    const build = (projectRole: string | null, projectId: string | null) => {
      const engine = fromPartial<IAiEnginePort>({
        upsertMcpServer: jest.fn().mockResolvedValue({ ok: true }),
        deleteMcpServer: jest.fn().mockResolvedValue({ ok: true }),
      });
      const spaceAccess = fromPartial<SpaceAccessService>({
        resolveSpace: jest
          .fn()
          .mockResolvedValue({ spaceId: 'space-1', projectId, projectRole }),
      });
      const controller = new WorkspaceController(
        spaceAccess,
        fromPartial({}),
        engine,
      );
      return { controller, engine };
    };

    it.each(['contributor', 'reviewer', null])(
      'rejects delete for project role %s',
      async (role) => {
        const { controller, engine } = build(role, 'project-1');
        await expect(
          controller.deleteMcpServer('user-1', 'slug', 'space-1'),
        ).rejects.toThrow(ForbiddenException);
        expect(engine.deleteMcpServer).not.toHaveBeenCalled();
      },
    );

    it.each(['owner', 'coordinator'])('allows delete for %s', async (role) => {
      const { controller, engine } = build(role, 'project-1');
      await controller.deleteMcpServer('user-1', 'slug', 'space-1');
      expect(engine.deleteMcpServer).toHaveBeenCalledWith('space-1', 'slug');
    });

    it('allows personal-space owner', async () => {
      const { controller, engine } = build(null, null);
      await controller.deleteMcpServer('user-1', 'slug');
      expect(engine.deleteMcpServer).toHaveBeenCalled();
    });
  });

  describe('SessionService space access and document scoping', () => {
    const chatRow = { id: 'c1', spaceId: 'space-1', createdById: 'user-1' };

    it('getChat denies cached chats once space access is revoked', async () => {
      const cache = {
        get: jest.fn().mockResolvedValue({ id: 'c1', spaceId: 'space-1' }),
        set: jest.fn(),
      };
      const spaceAccess = fromPartial<SpaceAccessService>({
        hasSpaceOrProjectAccess: jest.fn().mockResolvedValue(false),
      });
      const repo = fromPartial<ChatRepository>({
        findChatByIdAndUser: jest.fn(),
      });
      const service = new SessionService(repo, spaceAccess, fromPartial(cache));
      await expect(service.getChat('c1', 'user-1')).rejects.toThrow(
        NotFoundException,
      );
      expect(spaceAccess.hasSpaceOrProjectAccess).toHaveBeenCalledWith(
        'user-1',
        'space-1',
      );
    });

    it('getChatMessages denies when space access is revoked', async () => {
      const findChatMessagesPage = jest.fn();
      const service = new SessionService(
        fromPartial<ChatRepository>({
          findChatSpaceForUser: jest.fn().mockResolvedValue('space-1'),
          findChatMessagesPage,
        }),
        fromPartial<SpaceAccessService>({
          hasSpaceOrProjectAccess: jest.fn().mockResolvedValue(false),
        }),
      );
      await expect(service.getChatMessages('c1', 'user-1')).rejects.toThrow(
        NotFoundException,
      );
      expect(findChatMessagesPage).not.toHaveBeenCalled();
    });

    it('appendMessages persists only space-scoped documentIds', async () => {
      const createMessages = jest.fn().mockResolvedValue(null);
      const filterDocumentIdsToScope = jest.fn().mockResolvedValue(['own']);
      const service = new SessionService(
        fromPartial<ChatRepository>({
          findChatByIdAndUser: jest
            .fn()
            .mockResolvedValue({ ...chatRow, space: { projectId: 'p1' } }),
          filterDocumentIdsToScope,
          createMessages,
        }),
        fromPartial<SpaceAccessService>({}),
      );
      await expect(
        service.appendMessages('c1', 'user-1', {
          messages: [{ role: 'user', content: 'hi' }],
          documentIds: ['own', 'foreign'],
        }),
      ).rejects.toThrow(NotFoundException);
      expect(filterDocumentIdsToScope).toHaveBeenCalledWith(
        ['own', 'foreign'],
        { spaceId: 'space-1', userId: 'user-1', isPersonalScope: false },
      );
      expect(createMessages).toHaveBeenCalledWith('c1', expect.any(Array), [
        'own',
      ]);
    });
  });
});
