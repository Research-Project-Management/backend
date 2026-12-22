import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const API_BASE = (
  process.env.FLUX_API_URL || 'http://127.0.0.1:18300'
).replace(/\/$/, '');

export const TEPO_SPACE_ID =
  process.env.FLUX_SIM_SPACE_ID || 'c3ab53e1-8bda-4e2a-86fc-10ed8c3f77cc';
export const FLUX_SPACE_ID = process.env.FLUX_SPACE_ID || '';
export const TEPO_SYNC_PAGE_ID = process.env.FLUX_SYNC_PAGE_ID || randomUUID();

export function requireHealthcheckEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value)
    throw new Error(`${name} is required for the live use-case verifier`);
  return value;
}

export interface UsecaseResult {
  readonly story: string;
  readonly usecase: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface HttpResponse<T> {
  readonly status: number;
  readonly ok: boolean;
  readonly data: T;
  readonly rawText: string;
}

export interface SharedCtx {
  readonly ownerJwt: string;
  readonly ownerUserId: string;
  readonly reviewerJwt: string;
  readonly spaceId: string;
  readonly edgeExpId: string;
  readonly sdkToken: string;
  readonly tmpDir: string;
  readonly results: UsecaseResult[];
}

export function assertCond(
  condition: unknown,
  message: string,
): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

export function recordResult(
  results: UsecaseResult[],
  story: string,
  usecase: string,
  detail: string,
): void {
  results.push({ story, usecase, passed: true, detail });
  console.log(`  [PASS] ${story} / ${usecase}: ${detail}`);
}

export async function rawRequest<T>(
  route: string,
  opts: {
    method?: string;
    token?: string;
    sdkToken?: string;
    body?: unknown;
  } = {},
): Promise<HttpResponse<T>> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.sdkToken) headers['x-experiment-token'] = opts.sdkToken;

  const res = await fetch(`${API_BASE}${route}`, {
    method: opts.method ?? 'GET',
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const rawText = await res.text();
  let parsed: unknown = null;
  if (rawText) {
    try {
      parsed = JSON.parse(rawText);
    } catch (_err) {
      // Non-JSON responses (e.g. health or binary download errors) fall back to raw text
      parsed = rawText;
    }
  }
  const unwrapped =
    parsed &&
    typeof parsed === 'object' &&
    'data' in parsed &&
    (parsed as { data?: unknown }).data !== undefined
      ? (parsed as { data: T }).data
      : (parsed as T);

  return {
    status: res.status,
    ok: res.ok,
    data: unwrapped,
    rawText,
  };
}

export async function apiOk<T>(
  route: string,
  opts: {
    method?: string;
    token?: string;
    sdkToken?: string;
    body?: unknown;
  } = {},
): Promise<T> {
  const res = await rawRequest<T>(route, opts);
  if (!res.ok) {
    throw new Error(
      `${opts.method ?? 'GET'} ${route} failed (${res.status}): ${res.rawText}`,
    );
  }
  return res.data;
}

export async function loginAs(
  email: string,
  password: string,
): Promise<{ jwt: string; userId: string }> {
  const res = await apiOk<{
    accessToken?: string;
    tokens?: { accessToken?: string };
    user?: { id?: string };
  }>('/api/v1/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  const jwt = res.accessToken || res.tokens?.accessToken;
  if (!jwt || !res.user?.id) {
    throw new Error(`Failed login for ${email}`);
  }
  return { jwt, userId: res.user.id };
}

export function runPythonJson<T>(
  tmpDir: string,
  filename: string,
  pythonCode: string,
  envOverrides: Record<string, string> = {},
): T {
  const scriptPath = path.join(tmpDir, filename);
  fs.writeFileSync(scriptPath, pythonCode, 'utf8');
  const proc = spawnSync('python', [scriptPath], {
    cwd: tmpDir,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      ...envOverrides,
    },
  });
  if (proc.status !== 0) {
    throw new Error(
      `Python script ${filename} exited ${proc.status}:\nSTDERR:\n${proc.stderr}\nSTDOUT:\n${proc.stdout}`,
    );
  }
  const lines = proc.stdout
    .trim()
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  const lastLine = lines[lines.length - 1] ?? '{}';
  return JSON.parse(lastLine) as T;
}
