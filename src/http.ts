// @morojs/client/http — a typed HTTP client derived from API contracts.
//
// `createClient({ tenancy }, { baseUrl: '/api' })` gives `api.tenancy.getOrg(…)`
// with input and output types taken from the contract. Responses use the MoroJS
// envelope `{ success: true, data }` / `{ success: false, error, code?, details? }`;
// a call resolves with `data` or rejects with `ApiError`.
//
// No dependencies and no Node-only APIs (only `fetch`), so it runs in browsers,
// Node 20+ and edge runtimes.

import type { Contract, Route, RouteInput, RouteOutput } from './contract.js';

/** Thrown for every failed call. `status` is 0 when the request never completed. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly cause?: unknown;

  constructor(init: {
    status: number;
    code: string;
    message: string;
    details?: unknown;
    cause?: unknown;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.cause = init.cause;
  }
}

type Awaitable<T> = T | Promise<T>;
type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** e.g. `/api` or `https://api.example.com/api`. */
  baseUrl: string;
  /** Sent as `Authorization: Bearer …`. */
  token?: string | (() => Awaitable<string | undefined>);
  headers?: Record<string, string> | (() => Awaitable<Record<string, string>>);
  /** Defaults to `'include'` so session cookies are sent. */
  credentials?: RequestCredentials;
  /** Defaults to the global `fetch`. */
  fetch?: FetchFn;
}

type RouteFn<R extends Route> = [keyof RouteInput<R>] extends [never]
  ? () => Promise<RouteOutput<R>>
  : {} extends RouteInput<R>
    ? (input?: RouteInput<R>) => Promise<RouteOutput<R>>
    : (input: RouteInput<R>) => Promise<RouteOutput<R>>;

export type ContractClient<C extends Contract> = {
  [K in keyof C['routes']]: C['routes'][K] extends infer R extends Route ? RouteFn<R> : never;
};

export type Client<Cs extends Record<string, Contract>> = {
  [N in keyof Cs]: ContractClient<Cs[N]>;
};

interface CallInput {
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
}

function buildUrl(baseUrl: string, mod: string, route: Route, input: CallInput): string {
  const path = route.path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_, name: string) => {
    const value = input.params?.[name];
    if (value === undefined || value === null) {
      throw new TypeError(`Missing path param "${name}" for ${route.method} ${route.path}`);
    }
    return encodeURIComponent(String(value));
  });

  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) if (item !== undefined) qs.append(key, String(item));
    } else {
      qs.append(key, String(value));
    }
  }
  const query = qs.toString();
  return `${baseUrl.replace(/\/+$/, '')}/${mod}${path}${query ? `?${query}` : ''}`;
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') {
    if (res.ok) return undefined;
    throw new ApiError({
      status: res.status,
      code: 'http_error',
      message: res.statusText || `Request failed with status ${res.status}`,
    });
  }

  let json: any;
  try {
    json = JSON.parse(text);
  } catch (cause) {
    throw new ApiError({
      status: res.status,
      code: 'invalid_response',
      message: `Expected a JSON response (HTTP ${res.status})`,
      cause,
    });
  }

  if (json !== null && typeof json === 'object' && json.success === false) {
    throw new ApiError({
      status: res.status,
      code: typeof json.code === 'string' ? json.code : 'http_error',
      message: typeof json.error === 'string' ? json.error : `Request failed (HTTP ${res.status})`,
      details: json.details,
    });
  }
  if (!res.ok) {
    throw new ApiError({
      status: res.status,
      code: 'http_error',
      message: res.statusText || `Request failed with status ${res.status}`,
      details: json,
    });
  }
  if (json === null || typeof json !== 'object' || json.success !== true) {
    throw new ApiError({
      status: res.status,
      code: 'invalid_response',
      message: 'Response is not a { success, data } envelope',
      details: json,
    });
  }
  return json.data;
}

interface Resolved {
  baseUrl: string;
  credentials?: RequestCredentials;
  fetch?: FetchFn;
  headers: () => Awaitable<Record<string, string>>;
}

function build<Cs extends Record<string, Contract>>(contracts: Cs, o: Resolved): Client<Cs> {
  const client: Record<string, Record<string, unknown>> = {};
  for (const [name, contract] of Object.entries(contracts)) {
    const methods: Record<string, unknown> = {};
    for (const [routeName, route] of Object.entries(contract.routes)) {
      methods[routeName] = async (input: CallInput = {}) => {
        const url = buildUrl(o.baseUrl, contract.module, route, input);
        const headers: Record<string, string> = {
          Accept: 'application/json',
          ...(await o.headers()),
        };
        const init: RequestInit = { method: route.method, headers };
        if (input.body !== undefined) {
          headers['Content-Type'] = 'application/json';
          init.body = JSON.stringify(input.body);
        }
        if (o.credentials !== undefined) init.credentials = o.credentials;

        let res: Response;
        try {
          res = await (o.fetch ?? globalThis.fetch)(url, init);
        } catch (cause) {
          throw new ApiError({
            status: 0,
            code: 'network_error',
            message: cause instanceof Error ? cause.message : 'Network request failed',
            cause,
          });
        }
        return parse(res);
      };
    }
    client[name] = methods;
  }
  return client as Client<Cs>;
}

/** A typed client for browsers and other callers with their own credentials. */
export function createClient<const Cs extends Record<string, Contract>>(
  contracts: Cs,
  options: ClientOptions,
): Client<Cs> {
  return build(contracts, {
    baseUrl: options.baseUrl,
    credentials: options.credentials ?? 'include',
    fetch: options.fetch,
    headers: async () => {
      const extra =
        typeof options.headers === 'function' ? await options.headers() : options.headers;
      const token = typeof options.token === 'function' ? await options.token() : options.token;
      return { ...extra, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    },
  });
}

/** Anything that exposes incoming request headers: `Headers`, a plain object, or `{ get }`. */
export type HeadersLike =
  | Headers
  | { get(name: string): string | null | undefined }
  | Record<string, string | string[] | undefined>;

export interface ServerClientOptions {
  /** The in-cluster address of the API. */
  baseUrl: string;
  /** The incoming request's headers; only the allow-listed ones are forwarded. */
  headers?: HeadersLike;
  fetch?: FetchFn;
}

// Forwarding everything would leak hop-by-hop and host-specific headers
// (`host`, `content-length`, …) to the API.
const FORWARDED = ['cookie', 'authorization', 'accept-language', 'x-forwarded-for', 'x-request-id'];

function readHeader(source: HeadersLike, name: string): string | undefined {
  if (typeof (source as { get?: unknown }).get === 'function') {
    return (source as { get(n: string): string | null | undefined }).get(name) ?? undefined;
  }
  for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
    if (key.toLowerCase() !== name) continue;
    if (Array.isArray(value)) return value.join(', ');
    if (typeof value === 'string') return value;
  }
  return undefined;
}

/**
 * Like `createClient`, for server-side rendering: forwards the caller's cookie,
 * authorization, language, client IP chain and request id to the API. Create it
 * per request.
 */
export function createServerClient<const Cs extends Record<string, Contract>>(
  contracts: Cs,
  options: ServerClientOptions,
): Client<Cs> {
  return build(contracts, {
    baseUrl: options.baseUrl,
    fetch: options.fetch,
    headers: () => {
      const out: Record<string, string> = {};
      if (options.headers) {
        for (const name of FORWARDED) {
          const value = readHeader(options.headers, name);
          if (value) out[name] = value;
        }
      }
      return out;
    },
  });
}
