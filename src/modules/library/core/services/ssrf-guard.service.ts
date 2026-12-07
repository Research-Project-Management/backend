import {
  Injectable,
  Logger,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { createRequire } from 'node:module';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import * as zlib from 'node:zlib';
import { libraryConfig } from '@/modules/library/core/config/library.config';
import { SingleFlightCoalescer } from '@/modules/library/core/resilience/circuit-breaker';
import {
  callOptionalMethod,
  getArrayField,
  getBooleanField,
  getProp,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';

interface SsrfGuardOptions {
  requireHttps?: boolean;
  allowedSchemes?: string[];
  maxRedirects?: number;
}

export const DEFAULT_SAFE_REDIRECT_MAX_HOPS = 5;

export const DEFAULT_BROWSER_FETCH_HEADERS: Record<string, string> = {
  get 'User-Agent'() {
    const email = libraryConfig().academic.contactEmail;
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 (Academic Client; mailto:${email})`;
  },
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

/** Thrown when a redirect hop targets an unsafe destination. */
export class UnsafeRedirectError extends Error {}

type SafeUrlResult = URL & { resolvedIps?: string[] };

@Injectable()
export class SsrfGuardService {
  private readonly logger = new Logger(SsrfGuardService.name);
  private readonly defaultAllowedSchemes = new Set(['http:', 'https:']);

  /**
   * OS Networking Optimization: Short-TTL DNS Cache + SingleFlight Coalescer.
   * `dns.lookup` invokes `uv_getaddrinfo` on the libuv threadpool (4 threads by default).
   * Coalescing in-flight lookups and caching validated public host IPs for 10 seconds
   * prevents libuv threadpool starvation under bursty outbound traffic while preserving
   * strict SSRF / DNS-rebinding defenses.
   */
  private static readonly DNS_CACHE_TTL_MS = 10_000;
  private static readonly DNS_CACHE_MAX_SIZE = 500;
  private readonly dnsCache = new Map<
    string,
    { ips: string[]; expiresAt: number }
  >();
  private readonly dnsSingleFlight = new SingleFlightCoalescer();

  private async resolveAndValidateHostIps(
    rawHostname: string,
  ): Promise<string[]> {
    const now = Date.now();
    const cached = this.dnsCache.get(rawHostname);
    if (cached && cached.expiresAt > now) {
      return cached.ips;
    }

    return this.dnsSingleFlight.execute(rawHostname, async () => {
      const recheck = this.dnsCache.get(rawHostname);
      if (recheck && recheck.expiresAt > Date.now()) {
        return recheck.ips;
      }

      const resolvedIps: string[] = [];
      try {
        const addresses = await lookup(rawHostname, { all: true });
        if (!addresses || addresses.length === 0) {
          throw new BadRequestException(
            `Unable to resolve host '${rawHostname}'.`,
          );
        }

        for (const record of addresses) {
          if (this.isPrivateOrReservedIp(record.address)) {
            this.logger.warn(
              `SSRF attempt detected: ${rawHostname} resolved to private/reserved IP ${record.address}`,
            );
            throw new ForbiddenException(
              `Host '${rawHostname}' resolves to a private or reserved IP address.`,
            );
          }
          resolvedIps.push(record.address);
        }
      } catch (err: unknown) {
        if (
          err instanceof ForbiddenException ||
          err instanceof BadRequestException
        ) {
          throw err;
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        this.logger.debug(
          `DNS resolution failed for ${rawHostname}: ${errMsg}`,
        );
        throw new BadRequestException(
          `Unable to resolve host '${rawHostname}'.`,
        );
      }

      // Bounded LRU cache insertion
      const cacheNow = Date.now();
      if (this.dnsCache.size >= SsrfGuardService.DNS_CACHE_MAX_SIZE) {
        for (const [k, v] of this.dnsCache.entries()) {
          if (v.expiresAt <= cacheNow) this.dnsCache.delete(k);
        }
        if (this.dnsCache.size >= SsrfGuardService.DNS_CACHE_MAX_SIZE) {
          const oldestKey = this.dnsCache.keys().next().value;
          if (oldestKey) this.dnsCache.delete(oldestKey);
        }
      }
      this.dnsCache.set(rawHostname, {
        ips: resolvedIps,
        expiresAt: cacheNow + SsrfGuardService.DNS_CACHE_TTL_MS,
      });

      return resolvedIps;
    });
  }

  /**
   * Validates a URL against SSRF vectors:
   * 1. Protocol whitelist (HTTP/HTTPS)
   * 2. Hostname blocklist (localhost, internal, metadata)
   * 3. DNS resolution of all A/AAAA records
   * 4. IP blocklist: Loopback, RFC 1918, Link-local, CGNAT, Multicast, Cloud metadata
   */
  async assertSafeUrl(
    rawUrl: string,
    options: SsrfGuardOptions = {},
  ): Promise<SafeUrlResult> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new BadRequestException(`Malformed URL provided: ${rawUrl}`);
    }

    const allowedSchemes = options.allowedSchemes
      ? new Set(options.allowedSchemes)
      : this.defaultAllowedSchemes;

    if (!allowedSchemes.has(url.protocol)) {
      throw new ForbiddenException(
        `Protocol '${url.protocol}' is forbidden. Allowed: ${Array.from(allowedSchemes).join(', ')}`,
      );
    }

    if (options.requireHttps && url.protocol !== 'https:') {
      throw new ForbiddenException(
        `HTTPS is required for external queries, got '${url.protocol}'.`,
      );
    }

    // Disallow userinfo (e.g. http://user:pass@domain) which can be used to obfuscate destinations
    if (url.username || url.password) {
      throw new ForbiddenException(
        'URLs containing user credentials are not allowed.',
      );
    }

    const rawHostname = url.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '');
    if (!rawHostname) {
      throw new BadRequestException('URL must have a valid hostname.');
    }

    // Hostname domain blocklist
    if (
      rawHostname === 'localhost' ||
      rawHostname.endsWith('.localhost') ||
      rawHostname.endsWith('.local') ||
      rawHostname.endsWith('.internal') ||
      rawHostname.endsWith('.cluster.local') ||
      rawHostname === 'metadata.google.internal'
    ) {
      throw new ForbiddenException(
        `Access to local/internal host '${rawHostname}' is denied.`,
      );
    }

    // Block non-standard IPv4 notations (decimal integer, hex, octal)
    if (
      /^\d+$/.test(rawHostname) ||
      /^0x[0-9a-f]+$/i.test(rawHostname) ||
      rawHostname
        .split('.')
        .every((part) => /^\d+$/.test(part) || /^0x[0-9a-f]+$/i.test(part))
    ) {
      if (isIP(rawHostname) !== 4) {
        throw new ForbiddenException(
          `Non-standard IPv4 notation '${rawHostname}' is forbidden.`,
        );
      }
    }

    // If direct IP literal
    if (isIP(rawHostname)) {
      if (this.isPrivateOrReservedIp(rawHostname)) {
        throw new ForbiddenException(
          `Direct access to private or reserved IP address '${rawHostname}' is forbidden.`,
        );
      }
      return Object.assign(url, { resolvedIps: [rawHostname] });
    }

    // Resolve all DNS records (A and AAAA) with SingleFlight coalescing & short-TTL cache
    const resolvedIps = await this.resolveAndValidateHostIps(rawHostname);

    return Object.assign(url, { resolvedIps });
  }

  private static createPinnedDispatcher(
    targetUrl: string,
    resolvedIps?: string[],
  ): { close?: () => Promise<void> } | undefined {
    if (!resolvedIps || resolvedIps.length === 0) return undefined;
    let parsedHostname: string;
    try {
      parsedHostname = new URL(targetUrl).hostname.toLowerCase();
    } catch {
      return undefined;
    }
    const pinnedIp = resolvedIps[0];
    const family = isIP(pinnedIp);
    if (!family) return undefined;

    try {
      const req = createRequire(__filename);
      const undici: unknown = req('undici');
      const agentCtor = getProp(undici, 'Agent');
      if (typeof agentCtor !== 'function') return undefined;
      const lookupFn = (
        hostname: string,
        opts: { all?: boolean } | undefined,
        cb: (
          err: NodeJS.ErrnoException | null,
          address: string | Array<{ address: string; family: number }>,
          family?: number,
        ) => void,
      ) => {
        if (hostname.toLowerCase() === parsedHostname) {
          if (opts?.all) {
            cb(null, [{ address: pinnedIp, family }]);
          } else {
            cb(null, pinnedIp, family);
          }
          return;
        }
        cb(
          new Error(`Unexpected DNS lookup for unpinned host: ${hostname}`),
          '',
        );
      };
      const instance: unknown = Reflect.construct(agentCtor, [
        { connect: { lookup: lookupFn } },
      ]);
      if (!isRecord(instance)) return undefined;
      return {
        close: async () => {
          await Promise.resolve(callOptionalMethod(instance, 'close'));
        },
      };
    } catch {
      // If undici is unavailable in this runtime, fall back to standard fetch
      return undefined;
    }
  }

  private static isFetchMockedInTest(): boolean {
    const fetchCandidate: object | ((...args: never[]) => unknown) =
      globalThis.fetch;
    if (typeof fetchCandidate !== 'function') {
      return false;
    }
    return (
      getProp(fetchCandidate, '_isMockFunction') === true ||
      ('mock' in fetchCandidate && fetchCandidate.mock !== undefined)
    );
  }

  public static fetchWithPinnedIp(
    rawUrl: string,
    pinnedIp: string,
    init: RequestInit & {
      method?: string;
      headers?: Headers;
      body?: BodyInit | null;
      signal?: AbortSignal;
    },
  ): Promise<Response> {
    return new Promise((resolve, reject) => {
      let targetUrl: URL;
      try {
        targetUrl = new URL(rawUrl);
      } catch (_err) {
        reject(new BadRequestException(`Malformed URL provided: ${rawUrl}`));
        return;
      }

      const rawFamily = isIP(pinnedIp);
      if (rawFamily !== 4 && rawFamily !== 6) {
        reject(
          new ForbiddenException(
            `SSRF Protection: Cannot pin invalid IP literal '${pinnedIp}'.`,
          ),
        );
        return;
      }
      const family: 4 | 6 = rawFamily;
      const expectedHostname = targetUrl.hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, '')
        .replace(/\.+$/, '');

      const isHttps = targetUrl.protocol === 'https:';
      const transport = isHttps ? https : http;
      const reqHeaders: Record<string, string> = {};
      if (init.headers) {
        init.headers.forEach((v, k) => {
          reqHeaders[k] = v;
        });
      }
      if (!reqHeaders.host && !reqHeaders.Host) {
        reqHeaders.Host = targetUrl.host;
      }

      const req = transport.request(
        {
          protocol: targetUrl.protocol,
          hostname: targetUrl.hostname,
          port: targetUrl.port || (isHttps ? 443 : 80),
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method: init.method || 'GET',
          headers: reqHeaders,
          signal: init.signal,
          lookup: (hostname, opts, callback) => {
            const cleanLookupHost = (hostname || '')
              .toLowerCase()
              .replace(/^\[|\]$/g, '')
              .replace(/\.+$/, '');
            if (cleanLookupHost !== expectedHostname) {
              callback(
                new Error(
                  `Unexpected DNS lookup for unpinned host: ${hostname}`,
                ),
                '',
                family,
              );
              return;
            }
            const wantsAll = getBooleanField(opts, 'all') === true;
            if (wantsAll) {
              callback(null, [{ address: pinnedIp, family }]);
            } else {
              callback(null, pinnedIp, family);
            }
          },
          ...(isHttps ? { servername: targetUrl.hostname } : {}),
        },
        (res) => {
          const status = res.statusCode ?? 502;
          const resHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) {
              for (const item of v) resHeaders.append(k, item);
            } else if (typeof v === 'string') {
              resHeaders.set(k, v);
            }
          }

          const isNullBodyStatus =
            status === 101 ||
            status === 204 ||
            status === 205 ||
            status === 304;
          const isHead = (init.method || 'GET').toUpperCase() === 'HEAD';
          if (isNullBodyStatus || isHead) {
            res.resume();
            resolve(
              new Response(null, {
                status,
                statusText: res.statusMessage || '',
                headers: resHeaders,
              }),
            );
            return;
          }

          let stream: Readable = res;
          const contentEncoding = (resHeaders.get('content-encoding') || '')
            .trim()
            .toLowerCase();
          if (contentEncoding === 'gzip' || contentEncoding === 'x-gzip') {
            stream = res.pipe(zlib.createGunzip());
            resHeaders.delete('content-encoding');
            resHeaders.delete('content-length');
          } else if (contentEncoding === 'deflate') {
            stream = res.pipe(zlib.createInflate());
            resHeaders.delete('content-encoding');
            resHeaders.delete('content-length');
          } else if (contentEncoding === 'br') {
            stream = res.pipe(zlib.createBrotliDecompress());
            resHeaders.delete('content-encoding');
            resHeaders.delete('content-length');
          }

          const webBody = new ReadableStream<Uint8Array>({
            start(controller) {
              let settled = false;
              stream.on('data', (chunk: Buffer | Uint8Array | string) => {
                if (settled) return;
                const bytes =
                  typeof chunk === 'string'
                    ? Buffer.from(chunk)
                    : chunk instanceof Uint8Array
                      ? chunk
                      : new Uint8Array(chunk);
                controller.enqueue(bytes);
              });
              stream.on('end', () => {
                if (settled) return;
                settled = true;
                controller.close();
              });
              stream.on('error', (streamErr: Error) => {
                if (settled) return;
                settled = true;
                controller.error(streamErr);
              });
            },
            cancel() {
              stream.destroy();
              res.destroy();
            },
          });
          resolve(
            new Response(webBody, {
              status,
              statusText: res.statusMessage || '',
              headers: resHeaders,
            }),
          );
        },
      );

      req.on('error', reject);

      const body = init.body;
      if (body === undefined || body === null) {
        req.end();
      } else if (typeof body === 'string' || Buffer.isBuffer(body)) {
        req.end(body);
      } else if (body instanceof Uint8Array) {
        req.end(Buffer.from(body));
      } else if (body instanceof ArrayBuffer) {
        req.end(Buffer.from(body));
      } else if (body instanceof URLSearchParams) {
        req.end(body.toString());
      } else {
        void new Response(body)
          .arrayBuffer()
          .then((ab) => req.end(Buffer.from(ab)))
          .catch((err: unknown) => {
            req.destroy(err instanceof Error ? err : new Error(String(err)));
            reject(err);
          });
      }
    });
  }

  /**
   * Shared multi-hop redirect fetch loop that validates every hop using the provided validator
   * (or this.assertSafeUrl) and returns both the final Response and resolved finalUrl.
   */
  static async executeSafeRedirectFetch(
    startUrl: string,
    init: RequestInit = {},
    options: {
      maxRedirects?: number;
      validateUrl?: (url: string) => Promise<unknown>;
      beforeHop?: (url: string, signal?: AbortSignal | null) => Promise<void>;
    } = {},
  ): Promise<{ response: Response; finalUrl: string; resolvedIps?: string[] }> {
    const maxRedirects = options.maxRedirects ?? 5;
    let currentUrl = startUrl;
    let lastResolvedIps: string[] | undefined;
    const currentHeaders = init.headers
      ? new Headers(init.headers)
      : new Headers();
    let currentMethod = init.method || 'GET';
    let currentBody = init.body;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      lastResolvedIps = undefined;
      if (options.validateUrl) {
        const validated = await options.validateUrl(currentUrl);
        const rawResolvedIps = getArrayField(validated, 'resolvedIps');
        if (rawResolvedIps) {
          lastResolvedIps = rawResolvedIps.filter(
            (ip): ip is string => typeof ip === 'string',
          );
        }
      }

      if (options.beforeHop) {
        await options.beforeHop(currentUrl, init.signal);
      }

      const effectiveSignal = init.signal ?? AbortSignal.timeout(15000);
      const pinnedIp = lastResolvedIps?.[0];
      const usePinnedTransport =
        Boolean(pinnedIp) && !SsrfGuardService.isFetchMockedInTest();

      let res: Response;
      if (usePinnedTransport && pinnedIp) {
        const pinnedDispatcher = SsrfGuardService.createPinnedDispatcher(
          currentUrl,
          lastResolvedIps,
        );
        if (pinnedDispatcher) {
          try {
            const fetchInit: RequestInit & { dispatcher?: unknown } = {
              ...init,
              method: currentMethod,
              headers: currentHeaders,
              body: currentBody,
              signal: effectiveSignal,
              redirect: 'manual',
              dispatcher: pinnedDispatcher,
            };
            res = await fetch(currentUrl, fetchInit);
          } finally {
            if (typeof pinnedDispatcher.close === 'function') {
              void pinnedDispatcher.close().catch(() => undefined);
            }
          }
        } else {
          res = await SsrfGuardService.fetchWithPinnedIp(currentUrl, pinnedIp, {
            ...init,
            method: currentMethod,
            headers: currentHeaders,
            body: currentBody,
            signal: effectiveSignal,
          });
        }
      } else {
        res = await fetch(currentUrl, {
          ...init,
          method: currentMethod,
          headers: currentHeaders,
          body: currentBody,
          signal: effectiveSignal,
          redirect: 'manual',
        });
      }

      const status = res.status;
      const isRedirect =
        typeof status === 'number' && status >= 300 && status < 400;
      const location = isRedirect ? res.headers?.get?.('location') : null;

      if (!location) {
        return {
          response: res,
          finalUrl: currentUrl,
          ...(lastResolvedIps ? { resolvedIps: lastResolvedIps } : {}),
        };
      }

      try {
        await res.body?.cancel();
      } catch {
        /* ignore body cancel errors on redirect hops */
      }

      if (hop >= maxRedirects) {
        throw new ForbiddenException(
          `SSRF Protection: Maximum redirect limit (${maxRedirects}) exceeded.`,
        );
      }

      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new BadRequestException(
          `Invalid redirect URL in Location header: ${location}`,
        );
      }

      if (!/^https?:$/i.test(new URL(nextUrl).protocol)) {
        throw new ForbiddenException(
          `Redirect to non-HTTP scheme rejected: "${nextUrl}"`,
        );
      }

      // Security: Strip authentication credentials on cross-origin redirects
      const currentOrigin = new URL(currentUrl).origin;
      const nextOrigin = new URL(nextUrl).origin;
      if (nextOrigin !== currentOrigin) {
        currentHeaders.delete('authorization');
        currentHeaders.delete('cookie');
        currentHeaders.delete('x-api-key');
        currentHeaders.delete('proxy-authorization');
      }

      // RFC 7231: 301, 302, 303 redirects should switch method to GET and drop payload
      if (status === 301 || status === 302 || status === 303) {
        currentMethod = 'GET';
        currentBody = undefined;
      }

      currentUrl = nextUrl;
    }

    throw new ForbiddenException('Too many redirects.');
  }

  /**
   * Safe fetch that validates the destination URL and all subsequent redirect hops
   * against SSRF protections with redirect: 'manual'.
   */
  async safeFetch(
    rawUrl: string,
    init: RequestInit = {},
    options: SsrfGuardOptions = {},
  ): Promise<Response> {
    const { response } = await this.safeFetchWithRedirects(
      rawUrl,
      init,
      options,
    );
    return response;
  }

  async safeFetchWithRedirects(
    rawUrl: string,
    init: RequestInit = {},
    options: SsrfGuardOptions & {
      beforeHop?: (url: string, signal?: AbortSignal | null) => Promise<void>;
    } = {},
  ): Promise<{ response: Response; finalUrl: string; resolvedIps?: string[] }> {
    let lastResolvedIps: string[] | undefined;

    const result = await SsrfGuardService.executeSafeRedirectFetch(
      rawUrl,
      init,
      {
        maxRedirects: options.maxRedirects,
        validateUrl: async (nextUrl) => {
          const safeHop = await this.assertSafeUrl(nextUrl, options);
          lastResolvedIps = safeHop.resolvedIps;
          return safeHop;
        },
        beforeHop: options.beforeHop,
      },
    );
    return {
      ...result,
      ...(lastResolvedIps ? { resolvedIps: lastResolvedIps } : {}),
    };
  }

  /**
   * Checks if an IP is in loopback, RFC 1918 private, link-local, CGNAT, multicast,
   * cloud metadata, or reserved ranges.
   */
  isPrivateOrReservedIp(ip: string): boolean {
    const normalized = ip.toLowerCase().trim();

    // IPv4 Checks (only if not an IPv6 / IPv4-mapped address)
    if (!normalized.includes(':') && normalized.includes('.')) {
      const parts = normalized.split('.').map((p) => parseInt(p, 10));
      if (
        parts.length !== 4 ||
        parts.some((p) => isNaN(p) || p < 0 || p > 255)
      ) {
        return true;
      }

      // 0.0.0.0/8 (Current network)
      if (parts[0] === 0) return true;

      // 10.0.0.0/8 (RFC 1918 Private)
      if (parts[0] === 10) return true;

      // 100.64.0.0/10 (RFC 6598 Carrier-Grade NAT)
      if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;

      // 100.100.100.200 (Alibaba Cloud Metadata)
      if (
        parts[0] === 100 &&
        parts[1] === 100 &&
        parts[2] === 100 &&
        parts[3] === 200
      )
        return true;

      // 127.0.0.0/8 (Loopback)
      if (parts[0] === 127) return true;

      // 169.254.0.0/16 (Link-Local, includes 169.254.169.254 Cloud Metadata)
      if (parts[0] === 169 && parts[1] === 254) return true;

      // 172.16.0.0/12 (RFC 1918 Private)
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;

      // 192.0.0.0/24 (IETF Protocol Assignments)
      if (parts[0] === 192 && parts[1] === 0 && parts[2] === 0) return true;

      // 192.0.2.0/24 (Documentation / TEST-NET-1)
      if (parts[0] === 192 && parts[1] === 0 && parts[2] === 2) return true;

      // 192.168.0.0/16 (RFC 1918 Private)
      if (parts[0] === 192 && parts[1] === 168) return true;

      // 198.18.0.0/15 (Benchmarking)
      if (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)) return true;

      // 198.51.100.0/24 (Documentation / TEST-NET-2)
      if (parts[0] === 198 && parts[1] === 51 && parts[2] === 100) return true;

      // 203.0.113.0/24 (Documentation / TEST-NET-3)
      if (parts[0] === 203 && parts[1] === 0 && parts[2] === 113) return true;

      // 224.0.0.0/4 (Multicast)
      if (parts[0] >= 224 && parts[0] <= 239) return true;

      // 240.0.0.0/4 (Reserved / Future Use, includes broadcast 255.255.255.255)
      if (parts[0] >= 240) return true;

      return false;
    }

    // IPv6 Checks
    return this.isPrivateIPv6(normalized);
  }

  /**
   * Checks if an IPv6 address is loopback, unspecified, link-local, unique-local,
   * Teredo, 6to4, NAT64, documentation, multicast, or embeds a private IPv4 address.
   */
  isPrivateIPv6(normalized: string): boolean {
    if (normalized === '::1' || normalized === '::') return true;
    if (/^(?:0{1,4}:){7}0*1$/i.test(normalized)) return true;
    if (/^(?:0{1,4}:){7}0{1,4}$/i.test(normalized)) return true;

    // Discard prefix (100::/64 RFC 6666)
    if (normalized.startsWith('100:') || /^0?100:/i.test(normalized))
      return true;

    // Teredo tunneling (2001:0000::/32 or 2001::/32 RFC 4380)
    if (
      normalized === '2001::' ||
      normalized.startsWith('2001::') ||
      /^2001:0{1,4}:/i.test(normalized) ||
      /^2001:0{1,4}$/i.test(normalized)
    ) {
      return true;
    }

    // Documentation prefix (2001:db8::/32 RFC 3849)
    if (
      normalized.startsWith('2001:db8:') ||
      normalized.startsWith('2001:0db8:')
    )
      return true;

    // 6to4 prefix (2002::/16 RFC 3056) - extracts embedded IPv4 in 2nd and 3rd 16-bit blocks
    if (normalized.startsWith('2002:')) {
      const parts = normalized.split(':');
      if (parts.length >= 3) {
        const h1 = parseInt(parts[1], 16);
        const h2 = parseInt(parts[2], 16);
        if (!isNaN(h1) && !isNaN(h2)) {
          const b1 = (h1 >> 8) & 0xff;
          const b2 = h1 & 0xff;
          const b3 = (h2 >> 8) & 0xff;
          const b4 = h2 & 0xff;
          if (this.isPrivateOrReservedIp(`${b1}.${b2}.${b3}.${b4}`)) {
            return true;
          }
        }
      }
    }

    // NAT64 Local-Use Translation Prefix (64:ff9b:1::/48 RFC 8215)
    if (/^0*64:ff9b:0*1(?::|$)/i.test(normalized)) {
      return true;
    }

    // NAT64 Well-Known Prefix (64:ff9b::/96 RFC 6052)
    if (
      normalized.startsWith('64:ff9b::') ||
      normalized.startsWith('0064:ff9b::') ||
      /^0*64:ff9b:(?:0{1,4}:){4}/i.test(normalized)
    ) {
      const remainder = normalized.replace(
        /^(?:0*64:ff9b::|0*64:ff9b:(?:0{1,4}:){4})/i,
        '',
      );
      if (isIP(remainder) === 4) {
        return this.isPrivateOrReservedIp(remainder);
      }
      const hexParts = remainder.split(':');
      if (hexParts.length === 2) {
        const h1 = parseInt(hexParts[0], 16);
        const h2 = parseInt(hexParts[1], 16);
        if (!isNaN(h1) && !isNaN(h2)) {
          const b1 = (h1 >> 8) & 0xff;
          const b2 = h1 & 0xff;
          const b3 = (h2 >> 8) & 0xff;
          const b4 = h2 & 0xff;
          return this.isPrivateOrReservedIp(`${b1}.${b2}.${b3}.${b4}`);
        }
      }
      return true; // Fail closed for NAT64 gateway prefix
    }

    // IPv4-mapped IPv6 (::ffff:x.x.x.x, ::ffff:hhhh:hhhh, or expanded 0:0:0:0:0:ffff:...)
    const mappedMatch = normalized.match(
      /^(?:::ffff:|(?:0{1,4}:){1,5}ffff:)(.+)$/i,
    );
    if (mappedMatch) {
      const remainder = mappedMatch[1];
      if (isIP(remainder) === 4) {
        return this.isPrivateOrReservedIp(remainder);
      }
      // Hex representation e.g. ::ffff:7f00:1 or ::ffff:7f00:0001
      const hexParts = remainder.split(':');
      if (hexParts.length === 2) {
        const h1 = parseInt(hexParts[0], 16);
        const h2 = parseInt(hexParts[1], 16);
        if (
          !isNaN(h1) &&
          !isNaN(h2) &&
          h1 >= 0 &&
          h1 <= 0xffff &&
          h2 >= 0 &&
          h2 <= 0xffff
        ) {
          const b1 = (h1 >> 8) & 0xff;
          const b2 = h1 & 0xff;
          const b3 = (h2 >> 8) & 0xff;
          const b4 = h2 & 0xff;
          return this.isPrivateOrReservedIp(`${b1}.${b2}.${b3}.${b4}`);
        }
      }
      return true; // Fail closed for any other ::ffff: pattern
    }

    // IPv4-compatible IPv6 (::x.x.x.x, ::hhhh:hhhh, or expanded 0:0:0:0:0:0:...)
    const compatMatch = normalized.match(
      /^(?:::|(?:0{1,4}:){5,6})([^:]+(?::[^:]+)?)$/i,
    );
    if (compatMatch) {
      const remainder = compatMatch[1];
      if (isIP(remainder) === 4) {
        return this.isPrivateOrReservedIp(remainder);
      }
      const hexParts = remainder.split(':');
      if (hexParts.length === 2) {
        const h1 = parseInt(hexParts[0], 16);
        const h2 = parseInt(hexParts[1], 16);
        if (!isNaN(h1) && !isNaN(h2)) {
          const b1 = (h1 >> 8) & 0xff;
          const b2 = h1 & 0xff;
          const b3 = (h2 >> 8) & 0xff;
          const b4 = h2 & 0xff;
          return this.isPrivateOrReservedIp(`${b1}.${b2}.${b3}.${b4}`);
        }
      }
    }

    // Link-local (fe80::/10)
    if (
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true;
    }

    // Site-local (fec0::/10 RFC 3879 deprecated)
    if (
      normalized.startsWith('fec') ||
      normalized.startsWith('fed') ||
      normalized.startsWith('fee') ||
      normalized.startsWith('fef')
    ) {
      return true;
    }

    // Unique Local Addresses (fc00::/7 -> fc00:: to fdff::)
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) {
      return true;
    }

    // Multicast (ff00::/8)
    if (normalized.startsWith('ff')) {
      return true;
    }

    return false;
  }
}
