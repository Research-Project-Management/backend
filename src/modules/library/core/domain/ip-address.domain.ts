/**
 * Pure IPv4/IPv6 Canonical Parsing and SSRF Private/Reserved Range Policy.
 * Zero framework or I/O dependencies.
 */

const OCTET_PATTERN = /^(?:0|[1-9]\d{0,2})$/;
const HEX_GROUP_PATTERN = /^[0-9a-f]{1,4}$/;

/**
 * Parses a strict dotted-quad IPv4 address into 4 byte values (0..255).
 * Rejects leading-zero / octal / hex ambiguity by failing closed (returns null).
 */
export function parseIPv4Bytes(
  rawIp: string,
): readonly [number, number, number, number] | null {
  const trimmed = rawIp.trim();
  const segments = trimmed.split('.');
  if (segments.length !== 4) return null;

  const bytes: number[] = [];
  for (const seg of segments) {
    if (!OCTET_PATTERN.test(seg)) return null;
    const val = Number(seg);
    if (!Number.isInteger(val) || val < 0 || val > 255) return null;
    bytes.push(val);
  }
  return [bytes[0], bytes[1], bytes[2], bytes[3]];
}

/**
 * Checks whether 4 IPv4 bytes belong to loopback, RFC 1918 private, CGNAT,
 * link-local, metadata, documentation, multicast, or reserved ranges.
 */
export function isPrivateIPv4Bytes(
  bytes: readonly [number, number, number, number],
): boolean {
  const [b0, b1, b2, b3] = bytes;

  if (b0 === 0) return true; // 0.0.0.0/8 (Current network)
  if (b0 === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (b0 === 100 && b1 >= 64 && b1 <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (b0 === 100 && b1 === 100 && b2 === 100 && b3 === 200) return true; // Alibaba metadata
  if (b0 === 127) return true; // 127.0.0.0/8 (Loopback)
  if (b0 === 169 && b1 === 254) return true; // 169.254.0.0/16 (Link-local / Cloud metadata)
  if (b0 === 172 && b1 >= 16 && b1 <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (b0 === 192 && b1 === 0 && b2 === 0) return true; // 192.0.0.0/24 (IETF Protocol)
  if (b0 === 192 && b1 === 0 && b2 === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (b0 === 192 && b1 === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (b0 === 198 && (b1 === 18 || b1 === 19)) return true; // 198.18.0.0/15 (Benchmarking)
  if (b0 === 198 && b1 === 51 && b2 === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (b0 === 203 && b1 === 0 && b2 === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (b0 >= 224) return true; // 224.0.0.0/4 Multicast + 240.0.0.0/4 Reserved/Broadcast

  return false;
}

function isPrivateIPv4FromHextets(hi: number, lo: number): boolean {
  return isPrivateIPv4Bytes([
    (hi >> 8) & 0xff,
    hi & 0xff,
    (lo >> 8) & 0xff,
    lo & 0xff,
  ]);
}

/**
 * Expands any valid IPv6 literal (compressed `::`, leading zeros, or embedded
 * dotted-quad IPv4 suffix) into 8 canonical 16-bit unsigned integers.
 * Returns null if the input is malformed or carries a zone ID (`%`).
 */
export function expandIPv6ToHextets(rawIp: string): Uint16Array | null {
  let addr = rawIp.trim().toLowerCase();
  if (addr.startsWith('[') && addr.endsWith(']')) {
    addr = addr.slice(1, -1);
  }
  if (!addr || addr.includes('%')) {
    return null;
  }

  let embeddedHextets: [string, string] | null = null;
  if (addr.includes('.')) {
    const lastColon = addr.lastIndexOf(':');
    if (lastColon === -1) return null;
    const ipv4Tail = addr.slice(lastColon + 1);
    const bytes = parseIPv4Bytes(ipv4Tail);
    if (!bytes) return null;
    embeddedHextets = [
      ((bytes[0] << 8) | bytes[1]).toString(16),
      ((bytes[2] << 8) | bytes[3]).toString(16),
    ];
    addr =
      lastColon > 0 && addr[lastColon - 1] === ':'
        ? addr.slice(0, lastColon + 1)
        : addr.slice(0, lastColon);
  }

  const dblColonParts = addr.split('::');
  if (dblColonParts.length > 2) return null;

  let left: string[];
  let right: string[];

  if (dblColonParts.length === 2) {
    left = dblColonParts[0] ? dblColonParts[0].split(':') : [];
    right = dblColonParts[1] ? dblColonParts[1].split(':') : [];
    if (embeddedHextets) {
      right = [...right, ...embeddedHextets];
    }
    const zeroCount = 8 - (left.length + right.length);
    if (zeroCount < 1) return null;
    const all = [...left, ...Array<string>(zeroCount).fill('0'), ...right];
    return parseEightHexGroups(all);
  }

  const groups = addr ? addr.split(':') : [];
  if (embeddedHextets) {
    groups.push(...embeddedHextets);
  }
  if (groups.length !== 8) return null;
  return parseEightHexGroups(groups);
}

function parseEightHexGroups(groups: string[]): Uint16Array | null {
  if (groups.length !== 8) return null;
  const out = new Uint16Array(8);
  for (let i = 0; i < 8; i++) {
    const g = groups[i];
    if (!HEX_GROUP_PATTERN.test(g)) return null;
    out[i] = parseInt(g, 16);
  }
  return out;
}

/**
 * Evaluates private/reserved IPv6 status using canonical 8-hextet bitmasks.
 * Fails closed (returns true) for malformed addresses or zone-scoped literals.
 */
export function isPrivateOrReservedIPv6(rawIp: string): boolean {
  const h = expandIPv6ToHextets(rawIp);
  if (!h) {
    return true;
  }

  const prefix0To5Zero =
    h[0] === 0 &&
    h[1] === 0 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0;

  // Unspecified (::/128), Loopback (::1/128), and deprecated IPv4-compatible (::/96)
  if (prefix0To5Zero) {
    return true;
  }

  // IPv4-mapped IPv6 (::ffff:0:0/96)
  if (
    h[0] === 0 &&
    h[1] === 0 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0xffff
  ) {
    return isPrivateIPv4FromHextets(h[6], h[7]);
  }

  // IPv4-translated SIIT (::ffff:0:0:0/96)
  if (
    h[0] === 0 &&
    h[1] === 0 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0xffff &&
    h[5] === 0
  ) {
    return isPrivateIPv4FromHextets(h[6], h[7]);
  }

  // Discard prefix (100::/64 RFC 6666)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
    return true;
  }

  // 2001::/16 special-purpose sub-ranges (Teredo, Benchmarking, ORCHID, Documentation)
  if (h[0] === 0x2001) {
    if (h[1] === 0x0000) return true; // Teredo 2001::/32
    if (h[1] === 0x0002 && h[2] === 0x0000) return true; // Benchmarking 2001:2::/48
    if ((h[1] & 0xfff0) === 0x0010 || (h[1] & 0xfff0) === 0x0020) return true; // ORCHID / ORCHIDv2
    if (h[1] === 0x0db8) return true; // Documentation 2001:db8::/32
  }

  // 6to4 prefix (2002::/16 RFC 3056) - embedded IPv4 in h[1], h[2]
  if (h[0] === 0x2002 && isPrivateIPv4FromHextets(h[1], h[2])) {
    return true;
  }

  // NAT64 Local-Use Translation Prefix (64:ff9b:1::/48 RFC 8215)
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) {
    return true;
  }

  // NAT64 Well-Known Prefix (64:ff9b::/96 RFC 6052)
  if (
    h[0] === 0x0064 &&
    h[1] === 0xff9b &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0
  ) {
    return isPrivateIPv4FromHextets(h[6], h[7]);
  }

  // Unique Local Addresses (fc00::/7)
  if ((h[0] & 0xfe00) === 0xfc00) return true;

  // Link-Local (fe80::/10)
  if ((h[0] & 0xffc0) === 0xfe80) return true;

  // Site-Local deprecated (fec0::/10)
  if ((h[0] & 0xffc0) === 0xfec0) return true;

  // Multicast (ff00::/8)
  if ((h[0] & 0xff00) === 0xff00) return true;

  return false;
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to any private, loopback,
 * link-local, CGNAT, metadata, tunneling, multicast, or reserved range.
 */
export function isPrivateOrReservedIpAddress(ip: string): boolean {
  const normalized = ip.toLowerCase().trim();
  if (!normalized) return true;

  if (!normalized.includes(':') && normalized.includes('.')) {
    const bytes = parseIPv4Bytes(normalized);
    if (!bytes) return true;
    return isPrivateIPv4Bytes(bytes);
  }

  return isPrivateOrReservedIPv6(normalized);
}
