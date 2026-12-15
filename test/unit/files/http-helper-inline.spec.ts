import type { FastifyReply } from 'fastify';
import { applyBinaryHeaders } from '@/modules/files/controllers/http.helper';

function run(mimeType: string, isDownload = false) {
  const headers: Record<string, unknown> = {};
  const res = {
    header: (k: string, v: unknown) => {
      headers[k] = v;
      return res;
    },
  } as unknown as FastifyReply;
  applyBinaryHeaders(res, {
    mimeType,
    filename: 'a.bin',
    isDownload,
    cacheControl: 'private',
    varyHeader: 'Range',
  });
  return headers;
}

describe('applyBinaryHeaders inline safety', () => {
  it.each(['text/html', 'image/svg+xml', 'text/xsl', 'application/x-foo', ''])(
    'forces attachment for %p',
    (mime) => {
      const h = run(mime);
      expect(String(h['Content-Disposition'])).toMatch(/^attachment/);
      expect(h['X-Content-Type-Options']).toBe('nosniff');
    },
  );

  it.each(['image/png', 'application/pdf', 'text/plain; charset=utf-8'])(
    'allows inline for %p',
    (mime) => {
      expect(String(run(mime)['Content-Disposition'])).toMatch(/^inline/);
    },
  );
});
