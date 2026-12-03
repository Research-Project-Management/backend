import {
  canTransitionCallStatus,
  computeCallDurationSeconds,
  formatCallLogContent,
  resolveCallMode,
} from '@/modules/project/call/domain/call-state.domain';
import {
  buildIceServers,
  createEphemeralTurnCredentials,
  parseCsvUrls,
} from '@/modules/project/call/domain/turn-credentials.domain';

describe('Call Domain Unit Tests', () => {
  describe('call-state.domain', () => {
    it('maps direct conversations to direct mode and groups/channels to huddle mode', () => {
      expect(resolveCallMode('direct')).toBe('direct');
      expect(resolveCallMode('group')).toBe('huddle');
      expect(resolveCallMode('project_channel')).toBe('huddle');
    });

    it('enforces valid call state machine transitions', () => {
      expect(canTransitionCallStatus('ringing', 'active')).toBe(true);
      expect(canTransitionCallStatus('ringing', 'missed')).toBe(true);
      expect(canTransitionCallStatus('ringing', 'declined')).toBe(true);
      expect(canTransitionCallStatus('active', 'ended')).toBe(true);
      expect(canTransitionCallStatus('ended', 'active')).toBe(false);
      expect(canTransitionCallStatus('missed', 'active')).toBe(false);
    });

    it('computes non-negative call duration in seconds', () => {
      const start = new Date('2026-12-03T10:00:00.000Z');
      const end = new Date('2026-12-03T10:02:15.000Z');
      expect(computeCallDurationSeconds(start, end)).toBe(135);
      expect(computeCallDurationSeconds(null, end)).toBe(0);
    });

    it('formats human-readable call log content', () => {
      expect(formatCallLogContent('video', 'ended', 135)).toBe(
        'Video call • 02:15',
      );
      expect(formatCallLogContent('audio', 'missed', 0)).toBe(
        'Voice call missed',
      );
      expect(formatCallLogContent('audio', 'declined', 0)).toBe(
        'Voice call declined',
      );
    });
  });

  describe('turn-credentials.domain', () => {
    it('creates deterministic HMAC-SHA1 ephemeral coturn credentials', () => {
      const creds = createEphemeralTurnCredentials(
        'user-123',
        'super-secret',
        3600,
        1_700_000_000,
      );
      expect(creds.username).toBe('1700003600:user-123');
      expect(creds.ttlSeconds).toBe(3600);
      expect(creds.credential.length).toBeGreaterThan(10);
    });

    it('builds STUN-only servers when TURN_SECRET is absent, and adds TURN when configured', () => {
      const stunOnly = buildIceServers({
        stunUrls: [],
        turnUrls: ['turn:turn.example.com:3478'],
        turnSecret: '',
        userId: 'user-1',
        ttlSeconds: 3600,
      });
      expect(stunOnly).toHaveLength(1);
      expect(stunOnly[0].username).toBeUndefined();

      const withTurn = buildIceServers({
        stunUrls: parseCsvUrls('stun:stun.l.google.com:19302'),
        turnUrls: ['turn:turn.example.com:3478'],
        turnSecret: 'my-secret',
        userId: 'user-1',
        ttlSeconds: 3600,
        nowSeconds: 1_700_000_000,
      });
      expect(withTurn).toHaveLength(2);
      expect(withTurn[1].username).toBe('1700003600:user-1');
      expect(withTurn[1].credential).toBeDefined();
    });
  });
});
