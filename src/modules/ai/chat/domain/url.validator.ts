import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const RESERVED_NON_PUBLIC_TLDS = new Set([
  'local',
  'localhost',
  'internal',
  'lan',
  'home',
  'corp',
  'intranet',
  'localdomain',
  'docker',
  'cluster',
  'svc',
  'invalid',
  'test',
  'example',
  'onion',
]);

function isPrivateOrReservedIpv4(octets: number[]): boolean {
  if (octets.length !== 4) return true;
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function parseIpv6Groups(rawHost: string): number[] | null {
  const host = rawHost.toLowerCase().split('%')[0];
  let work = host;

  const lastColon = work.lastIndexOf(':');
  if (lastColon !== -1 && work.slice(lastColon + 1).includes('.')) {
    const ipv4Part = work.slice(lastColon + 1);
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ipv4Part)) return null;
    const octets = ipv4Part.split('.').map(Number);
    if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    work = `${work.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = work.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const parts = segment.split(':');
    const out: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(Number.parseInt(part, 16));
    }
    return out;
  };

  const left = parseSegment(doubleColonParts[0]);
  if (!left) return null;

  if (doubleColonParts.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseSegment(doubleColonParts[1]);
  if (!right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isUnsafeIpv6(rawHost: string): boolean {
  const groups = parseIpv6Groups(rawHost);
  if (!groups) return true;

  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

  // Unspecified (::) and loopback (::1)
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    (g7 === 0 || g7 === 1)
  ) {
    return true;
  }

  // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8
  if (
    (g0 & 0xfe00) === 0xfc00 ||
    (g0 & 0xffc0) === 0xfe80 ||
    (g0 & 0xff00) === 0xff00
  ) {
    return true;
  }

  // IPv4-mapped (::ffff:0:0/96 & expanded 0:0:0:0:0:ffff:... forms),
  // IPv4-compatible (::/96), IPv4-translated (::ffff:0:0:0/96), NAT64 (64:ff9b::/96)
  const isIpv4Mapped =
    g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff;
  const isIpv4Compatible =
    g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
  const isIpv4Translated =
    g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0;
  const isNat64 =
    g0 === 0x0064 &&
    g1 === 0xff9b &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0;

  if (isIpv4Mapped || isIpv4Compatible || isIpv4Translated || isNat64) {
    return isPrivateOrReservedIpv4([
      (g6 >> 8) & 0xff,
      g6 & 0xff,
      (g7 >> 8) & 0xff,
      g7 & 0xff,
    ]);
  }

  return false;
}

export function isSafeExternalUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (_err) {
    // Malformed URL cannot be used as external endpoint
    return false;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }

  const rawHostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!rawHostname) return false;

  // Bracketed IPv6 literal from URL.hostname
  if (rawHostname.startsWith('[') && rawHostname.endsWith(']')) {
    const ipv6 = rawHostname.slice(1, -1);
    return !isUnsafeIpv6(ipv6);
  }
  if (rawHostname.includes(':')) {
    return !isUnsafeIpv6(rawHostname);
  }

  if (
    rawHostname === 'localhost' ||
    rawHostname.endsWith('.localhost') ||
    rawHostname === 'host.docker.internal' ||
    rawHostname.endsWith('.docker.internal')
  ) {
    return false;
  }

  // IPv4 literal check
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(rawHostname)) {
    const octets = rawHostname.split('.').map(Number);
    return !isPrivateOrReservedIpv4(octets);
  }

  // Reject single-label hostnames and partially numeric / octal-like hostnames
  const labels = rawHostname.split('.');
  if (labels.length < 2 || labels.some((label) => !label)) {
    return false;
  }

  const tld = labels[labels.length - 1];
  if (RESERVED_NON_PUBLIC_TLDS.has(tld)) {
    return false;
  }
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(tld)) {
    return false;
  }

  return true;
}

export function isPublicIpAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    return !isPrivateOrReservedIpv4(ip.split('.').map(Number));
  }
  if (family === 6) {
    return !isUnsafeIpv6(ip);
  }
  return false;
}

export interface ResolvedAddress {
  address: string;
  family: number;
}
export type HostLookup = (hostname: string) => Promise<ResolvedAddress[]>;

const defaultHostLookup: HostLookup = (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true });

const DNS_TIMEOUT_MS = 5_000;

/**
 * DNS-aware variant of `isSafeExternalUrl`: additionally resolves the host and
 * requires every returned address to be public. Fails closed on any error.
 * Note: the later fetch re-resolves the name, so this narrows (does not fully
 * eliminate) DNS-rebinding exposure.
 */
export async function isSafeResolvedExternalUrl(
  rawUrl: string,
  options: { httpsOnly?: boolean; lookup?: HostLookup } = {},
): Promise<boolean> {
  if (!isSafeExternalUrl(rawUrl)) return false;
  const parsed = new URL(rawUrl.trim());
  if (options.httpsOnly && parsed.protocol !== 'https:') return false;

  const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (isIP(host)) return isPublicIpAddress(host);

  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('dns timeout')),
        DNS_TIMEOUT_MS,
      );
    });
    const addresses = await Promise.race([
      (options.lookup ?? defaultHostLookup)(host),
      timeout,
    ]);
    return (
      addresses.length > 0 &&
      addresses.every((a) => isPublicIpAddress(a.address))
    );
  } catch (_err) {
    // Unresolvable host or lookup failure: fail closed
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
