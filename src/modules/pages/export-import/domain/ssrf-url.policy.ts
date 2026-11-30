/**
 * modules/pages/export-import/domain/ssrf-url.policy.ts
 * Pure domain anti-SSRF URL and private/loopback IPv4/IPv6 validation policy.
 */

const PRIVATE_172_HOST_RE = /^172\.(1[6-9]|2\d|3[01])\./;

function decodeMappedIpv4(ip: string): string {
  if (!ip.startsWith('::ffff:')) return ip;
  const tail = ip.slice(7);
  if (tail.includes('.')) return tail;
  const parts = tail.split(':');
  if (parts.length === 2) {
    const hi = Number.parseInt(parts[0]!, 16);
    const lo = Number.parseInt(parts[1]!, 16);
    if (
      Number.isFinite(hi) &&
      Number.isFinite(lo) &&
      hi >= 0 &&
      hi <= 0xffff &&
      lo >= 0 &&
      lo <= 0xffff
    ) {
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return tail;
}

function isPrivateIpv4(v4: string): boolean {
  const octets = v4.split('.');
  if (octets.length !== 4) return false;
  const nums = octets.map((o) => (/^\d{1,3}$/.test(o) ? Number(o) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = nums;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b! >= 64 && b! <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && b === 168)
  );
}

export function isPrivateIpAddress(rawIp: string): boolean {
  const ip = rawIp
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!ip) return true;
  if (ip === '::1' || ip === '::' || /^fe[89ab][0-9a-f]:/.test(ip)) {
    return true;
  }
  if (ip.startsWith('fc') || ip.startsWith('fd')) {
    return true;
  }
  const v4 = decodeMappedIpv4(ip);
  if (isPrivateIpv4(v4)) {
    return true;
  }
  return v4 === '::1' || v4 === '::' || PRIVATE_172_HOST_RE.test(v4);
}

export function isBlockedSsrfUrl(rawUrl: string): {
  parsed: URL | null;
  reason?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { parsed: null, reason: 'Invalid URL format.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      parsed: null,
      reason: 'Only http:// and https:// URLs are allowed.',
    };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isPrivate =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    /^\d+$/.test(host) ||
    /^0x[0-9a-f]+$/i.test(host) ||
    isPrivateIpAddress(host);
  if (isPrivate) {
    return {
      parsed: null,
      reason: 'Private or loopback URLs are not permitted.',
    };
  }
  return { parsed };
}
