import {
  decodeRunCursor,
  encodeRunCursor,
  extractKeysetSortValue,
} from '@/modules/experiments/runs/domain/run-cursor.domain';

describe('run-cursor.domain', () => {
  it('roundtrips keyset cursors cleanly for standard column sorts', () => {
    const encoded = encodeRunCursor({
      v: 1,
      mode: 'keyset',
      sortBy: 'createdAt',
      sortDir: 'desc',
      sortValue: '2026-12-17T10:00:00.000Z',
      id: 'run-123',
    });

    expect(typeof encoded).toBe('string');
    expect(encoded.length).toBeGreaterThan(10);

    const decoded = decodeRunCursor(encoded);
    expect(decoded).toEqual({
      v: 1,
      mode: 'keyset',
      sortBy: 'createdAt',
      sortDir: 'desc',
      sortValue: '2026-12-17T10:00:00.000Z',
      id: 'run-123',
    });
  });

  it('roundtrips offset cursors cleanly for dynamic JSONB and nullable sorts', () => {
    const encoded = encodeRunCursor({
      v: 1,
      mode: 'offset',
      sortBy: 'metric:val_loss',
      sortDir: 'asc',
      offset: 100,
    });

    const decoded = decodeRunCursor(encoded);
    expect(decoded).toEqual({
      v: 1,
      mode: 'offset',
      sortBy: 'metric:val_loss',
      sortDir: 'asc',
      offset: 100,
    });
  });

  it('returns null for malformed, tampered, or unsupported cursors', () => {
    expect(decodeRunCursor('')).toBeNull();
    expect(decodeRunCursor('not-valid-base64!!!')).toBeNull();
    expect(
      decodeRunCursor(
        Buffer.from(JSON.stringify({ v: 2, mode: 'offset' })).toString(
          'base64url',
        ),
      ),
    ).toBeNull();
    expect(
      decodeRunCursor(
        Buffer.from(
          JSON.stringify({
            v: 1,
            mode: 'keyset',
            sortBy: 'createdAt',
            sortDir: 'desc',
            sortValue: 'not-a-date',
            id: 'run-1',
          }),
        ).toString('base64url'),
      ),
    ).toBeNull();
    expect(
      decodeRunCursor(
        Buffer.from(
          JSON.stringify({
            v: 1,
            mode: 'offset',
            sortBy: 'createdAt',
            sortDir: 'desc',
            offset: -5,
          }),
        ).toString('base64url'),
      ),
    ).toBeNull();
  });

  it('extracts serializable keyset values per sort field', () => {
    const createdAt = new Date('2026-12-17T08:00:00.000Z');
    const updatedAt = new Date('2026-12-17T09:00:00.000Z');
    const row = { createdAt, updatedAt, durationMs: 4200, name: 'trial-01' };

    expect(extractKeysetSortValue(row, 'createdAt')).toBe(
      createdAt.toISOString(),
    );
    expect(extractKeysetSortValue(row, 'updatedAt')).toBe(
      updatedAt.toISOString(),
    );
    expect(extractKeysetSortValue(row, 'durationMs')).toBe(4200);
    expect(extractKeysetSortValue(row, 'name')).toBe('trial-01');
    expect(
      extractKeysetSortValue({ ...row, durationMs: null }, 'durationMs'),
    ).toBeNull();
  });
});
