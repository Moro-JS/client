import { describe, it, expect, expectTypeOf, vi } from 'vitest';
import { z } from 'zod';
import { defineContract } from './contract.js';
import { ApiError, createClient, createServerClient } from './http.js';

const Org = z.object({ id: z.string(), name: z.string() });

const tenancy = defineContract({
  module: 'tenancy',
  routes: {
    listOrgs: {
      method: 'GET',
      path: '/orgs',
      query: z.object({
        tag: z.array(z.string()).optional(),
        q: z.string().optional(),
        n: z.number().optional(),
      }),
      response: z.array(Org),
    },
    createOrg: { method: 'POST', path: '/orgs', body: z.object({ name: z.string() }), response: Org },
    getOrg: {
      method: 'GET',
      path: '/orgs/:id',
      params: z.object({ id: z.string() }),
      response: Org,
    },
    updateOrg: {
      method: 'PATCH',
      path: '/orgs/:id',
      params: z.object({ id: z.string() }),
      body: z.object({ name: z.string() }),
      response: Org,
    },
    deleteOrg: {
      method: 'DELETE',
      path: '/orgs/:id',
      params: z.object({ id: z.string() }),
    },
    ping: { method: 'GET', path: '/ping' },
  },
});

type Call = { url: string; init: RequestInit };

function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const call = { url, init: init ?? {} };
    calls.push(call);
    return respond(call);
  });
  return { fetch, calls };
}

const ok = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: true, data }), { status });

function setup(options: Partial<Parameters<typeof createClient>[1]> = {}) {
  const f = fakeFetch(() => ok([]));
  const api = createClient({ tenancy }, { baseUrl: '/api', fetch: f.fetch, ...options });
  return { api, ...f };
}

const headersOf = (c: Call) => c.init.headers as Record<string, string>;

describe('URL building', () => {
  it('replaces and URL-encodes params', async () => {
    const { api, calls } = setup();
    await api.tenancy.getOrg({ params: { id: 'a b/c?d' } });
    expect(calls[0]!.url).toBe('/api/tenancy/orgs/a%20b%2Fc%3Fd');
  });

  it('serialises query: skips undefined, repeats arrays, stringifies the rest', async () => {
    const { api, calls } = setup();
    await api.tenancy.listOrgs({ query: { tag: ['a', 'b'], q: undefined, n: 3 } });
    expect(calls[0]!.url).toBe('/api/tenancy/orgs?tag=a&tag=b&n=3');
  });

  it('adds no "?" when the query is empty', async () => {
    const { api, calls } = setup();
    await api.tenancy.listOrgs({ query: { q: undefined } });
    await api.tenancy.listOrgs();
    expect(calls.map((c) => c.url)).toEqual(['/api/tenancy/orgs', '/api/tenancy/orgs']);
  });

  it('handles baseUrl with and without a trailing slash, relative and absolute', async () => {
    for (const [base, expected] of [
      ['/api', '/api/tenancy/ping'],
      ['/api/', '/api/tenancy/ping'],
      ['https://api.example.com/api', 'https://api.example.com/api/tenancy/ping'],
      ['https://api.example.com/api/', 'https://api.example.com/api/tenancy/ping'],
    ] as const) {
      const { api, calls } = setup({ baseUrl: base });
      await api.tenancy.ping();
      expect(calls[0]!.url).toBe(expected);
    }
  });

  it('rejects when a path param is missing at runtime', async () => {
    const { api, fetch } = setup();
    await expect((api.tenancy.getOrg as any)({})).rejects.toThrow(/Missing path param "id"/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('request shape', () => {
  it('uses the route method and a JSON body', async () => {
    const { api, calls } = setup();
    await api.tenancy.createOrg({ body: { name: 'Acme' } });
    await api.tenancy.updateOrg({ params: { id: '1' }, body: { name: 'B' } });
    await api.tenancy.deleteOrg({ params: { id: '1' } });
    expect(calls.map((c) => c.init.method)).toEqual(['POST', 'PATCH', 'DELETE']);
    expect(calls[0]!.init.body).toBe('{"name":"Acme"}');
    expect(calls[1]!.init.body).toBe('{"name":"B"}');
    expect(calls[2]!.init.body).toBeUndefined();
  });

  it('sends Content-Type only when there is a body', async () => {
    const { api, calls } = setup();
    await api.tenancy.createOrg({ body: { name: 'A' } });
    await api.tenancy.listOrgs();
    expect(headersOf(calls[0]!)['Content-Type']).toBe('application/json');
    expect(headersOf(calls[1]!)['Content-Type']).toBeUndefined();
  });

  it('sends a bearer token from a string', async () => {
    const { api, calls } = setup({ token: 'abc' });
    await api.tenancy.ping();
    expect(headersOf(calls[0]!).Authorization).toBe('Bearer abc');
  });

  it('sends a bearer token from an async function, read per call', async () => {
    let n = 0;
    const { api, calls } = setup({ token: async () => `t${++n}` });
    await api.tenancy.ping();
    await api.tenancy.ping();
    expect(calls.map((c) => headersOf(c).Authorization)).toEqual(['Bearer t1', 'Bearer t2']);
  });

  it('sends no Authorization when the token function returns nothing', async () => {
    const { api, calls } = setup({ token: () => undefined });
    await api.tenancy.ping();
    expect(headersOf(calls[0]!).Authorization).toBeUndefined();
  });

  it('merges custom headers from an object and from a function', async () => {
    const a = setup({ headers: { 'X-App': '1' } });
    await a.api.tenancy.ping();
    expect(headersOf(a.calls[0]!)['X-App']).toBe('1');
    const b = setup({ headers: async () => ({ 'X-Dyn': '2' }) });
    await b.api.tenancy.ping();
    expect(headersOf(b.calls[0]!)['X-Dyn']).toBe('2');
  });

  it('defaults credentials to include and honours an override', async () => {
    const a = setup();
    await a.api.tenancy.ping();
    expect(a.calls[0]!.init.credentials).toBe('include');
    const b = setup({ credentials: 'same-origin' });
    await b.api.tenancy.ping();
    expect(b.calls[0]!.init.credentials).toBe('same-origin');
  });

  it('falls back to the global fetch', async () => {
    const f = fakeFetch(() => ok(null));
    vi.stubGlobal('fetch', f.fetch);
    try {
      await createClient({ tenancy }, { baseUrl: '/api' }).tenancy.ping();
      expect(f.calls).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('responses', () => {
  it('resolves with data from the envelope', async () => {
    const f = fakeFetch(() => ok({ id: '1', name: 'Acme' }));
    const api = createClient({ tenancy }, { baseUrl: '/api', fetch: f.fetch });
    await expect(api.tenancy.getOrg({ params: { id: '1' } })).resolves.toEqual({
      id: '1',
      name: 'Acme',
    });
  });

  it('resolves undefined for 204 and for an empty 2xx body', async () => {
    for (const res of [() => new Response(null, { status: 204 }), () => new Response('')]) {
      const f = fakeFetch(res);
      const api = createClient({ tenancy }, { baseUrl: '/api', fetch: f.fetch });
      await expect(api.tenancy.deleteOrg({ params: { id: '1' } })).resolves.toBeUndefined();
    }
  });

  async function failure(res: Response | (() => Promise<Response>)) {
    const f = fakeFetch(typeof res === 'function' ? res : () => res);
    const api = createClient({ tenancy }, { baseUrl: '/api', fetch: f.fetch });
    const err = await api.tenancy.ping().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    return err as ApiError;
  }

  it('rejects with code, details and message from an error envelope', async () => {
    const details = [{ path: ['name'], message: 'Required' }];
    const err = await failure(
      new Response(
        JSON.stringify({ success: false, error: 'Bad input', code: 'validation_failed', details }),
        { status: 400 },
      ),
    );
    expect(err).toMatchObject({
      name: 'ApiError',
      status: 400,
      code: 'validation_failed',
      message: 'Bad input',
      details,
    });
  });

  it('rejects on success:false even with a 2xx status', async () => {
    const err = await failure(
      new Response(JSON.stringify({ success: false, error: 'nope' }), { status: 200 }),
    );
    expect(err.status).toBe(200);
    expect(err.message).toBe('nope');
  });

  it('rejects a non-JSON 500', async () => {
    const err = await failure(new Response('<html>boom</html>', { status: 500 }));
    expect(err).toMatchObject({ status: 500, code: 'invalid_response' });
  });

  it('rejects a non-2xx JSON body that is not an envelope', async () => {
    const err = await failure(new Response('{"x":1}', { status: 502 }));
    expect(err).toMatchObject({ status: 502, code: 'http_error', details: { x: 1 } });
  });

  it('rejects a 2xx JSON body that is not an envelope', async () => {
    const err = await failure(new Response('{"x":1}', { status: 200 }));
    expect(err.code).toBe('invalid_response');
  });

  it('rejects a non-2xx empty body', async () => {
    const err = await failure(new Response(null, { status: 503 }));
    expect(err).toMatchObject({ status: 503, code: 'http_error' });
  });

  it('wraps a network failure with status 0 and the cause', async () => {
    const cause = new TypeError('Failed to fetch');
    const err = await failure(async () => {
      throw cause;
    });
    expect(err).toMatchObject({ status: 0, code: 'network_error', message: 'Failed to fetch' });
    expect(err.cause).toBe(cause);
  });
});

describe('typing', () => {
  it('makes the argument optional only when nothing is required', () => {
    const { api } = setup();
    // Compile-time only: never invoked.
    const types = () => {
      void api.tenancy.listOrgs();
      void api.tenancy.listOrgs({ query: { q: 'x' } });
      void api.tenancy.ping();
      // @ts-expect-error params are required
      void api.tenancy.getOrg();
      // @ts-expect-error params.id must be a string
      void api.tenancy.getOrg({ params: { id: 1 } });
      // @ts-expect-error body is required
      void api.tenancy.createOrg();
      // @ts-expect-error unknown route
      void api.tenancy.nope();
    };
    void types;
    expectTypeOf(api.tenancy.ping).toEqualTypeOf<() => Promise<void>>();
    expectTypeOf(api.tenancy.getOrg).returns.resolves.toEqualTypeOf<{ id: string; name: string }>();
    expectTypeOf(api.tenancy.listOrgs).parameter(0).toEqualTypeOf<
      { query?: { tag?: string[]; q?: string; n?: number } } | undefined
    >();
  });
});

describe('createServerClient', () => {
  const incoming = {
    cookie: 'sid=1',
    authorization: 'Bearer x',
    'accept-language': 'en',
    'x-forwarded-for': '1.2.3.4',
    'x-request-id': 'r1',
    host: 'web.internal',
    'content-length': '12',
    connection: 'keep-alive',
  };
  const allowed = {
    cookie: 'sid=1',
    authorization: 'Bearer x',
    'accept-language': 'en',
    'x-forwarded-for': '1.2.3.4',
    'x-request-id': 'r1',
  };

  async function forwarded(headers: any) {
    const f = fakeFetch(() => ok(null));
    const api = createServerClient(
      { tenancy },
      { baseUrl: 'http://api.internal/api', headers, fetch: f.fetch },
    );
    await api.tenancy.ping();
    const sent = f.calls[0]!;
    expect(sent.url).toBe('http://api.internal/api/tenancy/ping');
    expect(sent.init.credentials).toBeUndefined();
    const { Accept, ...rest } = headersOf(sent);
    expect(Accept).toBe('application/json');
    return rest;
  }

  it('forwards only the allowed headers from a Headers instance', async () => {
    expect(await forwarded(new Headers(incoming))).toEqual(allowed);
  });

  it('forwards only the allowed headers from a plain object, case-insensitively', async () => {
    expect(
      await forwarded({ ...incoming, cookie: undefined, 'X-Request-Id': 'r1', 'x-request-id': undefined }),
    ).toEqual({
      authorization: 'Bearer x',
      'accept-language': 'en',
      'x-forwarded-for': '1.2.3.4',
      'x-request-id': 'r1',
    });
    expect(await forwarded({ Cookie: 'sid=1', Host: 'h', 'Set-Cookie': ['a'] })).toEqual({
      cookie: 'sid=1',
    });
  });

  it('forwards only the allowed headers from a { get } object', async () => {
    const map = new Map(Object.entries(incoming));
    expect(await forwarded({ get: (n: string) => map.get(n) ?? null })).toEqual(allowed);
  });

  it('sends nothing extra when no headers are given', async () => {
    expect(await forwarded(undefined)).toEqual({});
  });
});
