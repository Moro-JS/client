import { describe, it, expect, expectTypeOf } from 'vitest';
import { z } from 'zod';
import {
  defineContract,
  type Contract,
  type HandlerArgs,
  type Handlers,
  type RouteInput,
  type RouteOutput,
} from './contract.js';

const Org = z.object({ id: z.string(), name: z.string() });

const contract = defineContract({
  module: 'tenancy',
  routes: {
    listOrgs: {
      method: 'GET',
      path: '/orgs',
      query: z.object({ limit: z.coerce.number().optional() }),
      response: z.array(Org),
    },
    createOrg: {
      method: 'POST',
      path: '/orgs',
      body: z.object({ name: z.string() }),
      response: Org,
    },
    getOrg: {
      method: 'GET',
      path: '/orgs/:id',
      params: z.object({ id: z.string() }),
      response: Org,
    },
    ping: { method: 'GET', path: '/ping' },
  },
  events: { 'tenancy.org.created': z.object({ orgId: z.string() }) },
});

describe('defineContract', () => {
  it('returns its argument unchanged', () => {
    const def = { module: 'm', routes: { a: { method: 'GET', path: '/a' } } } as const;
    expect(defineContract(def)).toBe(def);
  });

  it('rejects a path that does not start with "/"', () => {
    expect(() =>
      defineContract({ module: 'm', routes: { a: { method: 'GET', path: 'a' } } }),
    ).toThrow(/route "a" path "a" must start with "\/"/);
  });

  it('rejects a :param with no params schema', () => {
    expect(() =>
      defineContract({ module: 'm', routes: { a: { method: 'GET', path: '/a/:id' } } }),
    ).toThrow(/has a :param but the route declares no params schema/);
  });

  it.each(['GET', 'DELETE'] as const)('rejects a body on %s', (method) => {
    expect(() =>
      defineContract({
        module: 'm',
        routes: { a: { method, path: '/a', body: z.object({}) } },
      }),
    ).toThrow(new RegExp(`${method} route and cannot declare a body`));
  });

  it('rejects duplicate method + path pairs, even with different param names', () => {
    const p = z.object({ id: z.string() });
    expect(() =>
      defineContract({
        module: 'm',
        routes: {
          a: { method: 'GET', path: '/x' },
          b: { method: 'GET', path: '/x' },
        },
      }),
    ).toThrow(/"a" and "b" both declare GET \/x/);
    expect(() =>
      defineContract({
        module: 'm',
        routes: {
          a: { method: 'GET', path: '/x/:id', params: p },
          b: { method: 'GET', path: '/x/:slug', params: p },
        },
      }),
    ).toThrow(/both declare GET/);
  });

  it('allows the same path with different methods', () => {
    expect(() =>
      defineContract({
        module: 'm',
        routes: {
          a: { method: 'GET', path: '/x' },
          b: { method: 'POST', path: '/x' },
        },
      }),
    ).not.toThrow();
  });

  it.each(['Billing', 'billing_core', '-a', 'a-', 'a--b', '', 'a b'])(
    'rejects module %j that is not kebab-case',
    (module) => {
      expect(() => defineContract({ module, routes: {} })).toThrow(/must be kebab-case/);
    },
  );

  it('accepts a kebab-case module', () => {
    expect(() => defineContract({ module: 'billing-core2', routes: {} })).not.toThrow();
  });

  it.each(['GET ', 'get', 'HEAD', undefined, 5])('rejects method %j', (method) => {
    expect(() =>
      defineContract({ module: 'm', routes: { a: { method: method as any, path: '/a' } } }),
    ).toThrow(/defineContract\("m"\): route "a" method/);
  });

  it.each(['Required', 'none', '', 'public ', true, null])('rejects auth %j', (auth) => {
    expect(() =>
      defineContract({
        module: 'm',
        routes: { a: { method: 'GET', path: '/a', auth: auth as any } },
      }),
    ).toThrow(/route "a" auth/);
  });

  it.each(['required', 'optional', 'public'] as const)('accepts auth %s', (auth) => {
    expect(() =>
      defineContract({ module: 'm', routes: { a: { method: 'GET', path: '/a', auth } } }),
    ).not.toThrow();
  });

  it.each(['org', 'org:', ':manage', 'Org:manage', 'org:manage:all', 'org manage', '', 7, null])(
    'rejects permission %j',
    (permission) => {
      expect(() =>
        defineContract({
          module: 'm',
          routes: { a: { method: 'GET', path: '/a', permission: permission as any } },
        }),
      ).toThrow(/route "a" permission/);
    },
  );

  it('accepts a resource:action permission', () => {
    expect(() =>
      defineContract({
        module: 'm',
        routes: { a: { method: 'GET', path: '/a', permission: 'org-unit:read-all2' } },
      }),
    ).not.toThrow();
  });

  it('rejects an event name outside the module namespace', () => {
    expect(() =>
      defineContract({
        module: 'm',
        routes: {},
        events: { 'other.thing': z.object({}) },
      }),
    ).toThrow(/event "other.thing" must start with "m\."/);
  });
});

describe('types', () => {
  type R = (typeof contract)['routes'];

  it('preserves route names, methods and paths', () => {
    expectTypeOf(contract.module).toEqualTypeOf<'tenancy'>();
    expectTypeOf(contract.routes.getOrg.method).toEqualTypeOf<'GET'>();
    expectTypeOf(contract.routes.getOrg.path).toEqualTypeOf<'/orgs/:id'>();
    expectTypeOf(contract).toExtend<Contract>();
  });

  it('RouteInput has only the declared keys', () => {
    expectTypeOf<RouteInput<R['getOrg']>>().toEqualTypeOf<{ params: { id: string } }>();
    expectTypeOf<RouteInput<R['createOrg']>>().toEqualTypeOf<{ body: { name: string } }>();
    expectTypeOf<RouteInput<R['ping']>>().toEqualTypeOf<{}>();
  });

  it('RouteInput uses z.input and relaxes an all-optional query', () => {
    // z.coerce.number() accepts unknown on input.
    expectTypeOf<RouteInput<R['listOrgs']>>().toEqualTypeOf<{
      query?: { limit?: unknown };
    }>();
  });

  it('RouteOutput is the response output, or void', () => {
    expectTypeOf<RouteOutput<R['getOrg']>>().toEqualTypeOf<{ id: string; name: string }>();
    expectTypeOf<RouteOutput<R['listOrgs']>>().toEqualTypeOf<{ id: string; name: string }[]>();
    expectTypeOf<RouteOutput<R['ping']>>().toEqualTypeOf<void>();
  });

  it('HandlerArgs carries parsed values plus req and res', () => {
    expectTypeOf<HandlerArgs<R['listOrgs']>>().toEqualTypeOf<{
      query: { limit?: number | undefined };
      req: any;
      res: any;
    }>();
    expectTypeOf<HandlerArgs<R['createOrg']>['body']>().toEqualTypeOf<{ name: string }>();
    expectTypeOf<HandlerArgs<R['ping']>>().toEqualTypeOf<{ req: any; res: any }>();
  });

  it('Handlers requires one correctly typed handler per route', () => {
    const org = { id: '1', name: 'Acme' };
    const ok: Handlers<typeof contract> = {
      listOrgs: () => [org],
      createOrg: async ({ body }) => ({ id: '2', name: body.name }),
      getOrg: ({ params }) => ({ id: params.id, name: 'x' }),
      ping: () => {},
    };
    expect(Object.keys(ok)).toHaveLength(4);

    // @ts-expect-error getOrg and ping are missing
    const missing: Handlers<typeof contract> = {
      listOrgs: () => [org],
      createOrg: () => org,
    };
    const wrong: Handlers<typeof contract> = {
      listOrgs: () => [org],
      createOrg: () => org,
      // @ts-expect-error getOrg returns the wrong shape
      getOrg: () => ({ id: 1 }),
      ping: () => {},
    };
    // @ts-expect-error extra handler
    const extra: Handlers<typeof contract> = { ...ok, nope: () => {} };
    void [missing, wrong, extra];
  });
});
