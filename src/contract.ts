// @morojs/client/contract — the shared API contract.
//
// A contract is the one piece of code a module's server and web halves share:
// a route table plus zod schemas. The typed HTTP client (`./http`) is derived
// from it, and a server binding can validate with it and require one handler
// per route via `Handlers`.
//
// zod is imported for TYPES only. Nothing here calls zod at runtime, so this
// entry adds no runtime dependency and is safe to bundle into a browser.

import type { z } from 'zod';

type Schema = z.ZodType;

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface Route {
  method: HttpMethod;
  /** Relative to `/<module>`; `:name` segments are path params. */
  path: string;
  params?: Schema;
  query?: Schema;
  body?: Schema;
  response?: Schema;
  /** `'required'` is the server-side default. */
  auth?: 'required' | 'optional' | 'public';
  /** Checked by the server before the handler runs. */
  permission?: string;
}

export interface Contract {
  module: string;
  routes: Record<string, Route>;
  /** Payload schema per emitted event; names must start with `<module>.`. */
  events?: Record<string, Schema>;
}

type Flatten<T> = { [K in keyof T]: T[K] } & {};

// A key is optional when its schema accepts `undefined`; `query` is also
// optional when every field in it is (`{}` is a valid input).
type ParamsKey<R> = R extends { params: infer S extends Schema } ? { params: z.input<S> } : {};
type QueryKey<R> = R extends { query: infer S extends Schema }
  ? {} extends z.input<S>
    ? { query?: z.input<S> }
    : { query: z.input<S> }
  : {};
type BodyKey<R> = R extends { body: infer S extends Schema }
  ? undefined extends z.input<S>
    ? { body?: z.input<S> }
    : { body: z.input<S> }
  : {};

/** What a caller passes: `params`, `query` and `body` appear only if declared. */
export type RouteInput<R extends Route> = Flatten<ParamsKey<R> & QueryKey<R> & BodyKey<R>>;

/** The success payload: `z.output` of `response`, or `void` when there is none. */
export type RouteOutput<R extends Route> = R extends { response: infer S extends Schema }
  ? z.output<S>
  : void;

type ParsedParams<R> = R extends { params: infer S extends Schema } ? { params: z.output<S> } : {};
type ParsedQuery<R> = R extends { query: infer S extends Schema } ? { query: z.output<S> } : {};
type ParsedBody<R> = R extends { body: infer S extends Schema } ? { body: z.output<S> } : {};

/** What a server handler receives: the PARSED values, plus the raw request/response. */
export type HandlerArgs<R extends Route> = Flatten<
  ParsedParams<R> & ParsedQuery<R> & ParsedBody<R> & { req: any; res: any }
>;

export type Handler<R extends Route> = (
  args: HandlerArgs<R>,
) => RouteOutput<R> | Promise<RouteOutput<R>>;

/** One handler per route; a missing or extra key is a type error. */
export type Handlers<C extends Contract> = {
  [K in keyof C['routes']]: C['routes'][K] extends infer R extends Route ? Handler<R> : never;
};

const METHODS: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const AUTH_MODES: readonly string[] = ['required', 'optional', 'public'];
const MODULE_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const PERMISSION = /^[a-z0-9-]+:[a-z0-9-]+$/;
const PARAM = /:[A-Za-z_][A-Za-z0-9_]*/g;

/**
 * Returns `definition` unchanged, typed exactly (route names, methods, paths and
 * schemas are preserved), after checking it for mistakes that would otherwise
 * surface as confusing runtime failures on the server or client.
 */
export function defineContract<const C extends Contract>(definition: C): C {
  const mod = definition.module;
  const fail = (msg: string): never => {
    throw new Error(`defineContract("${mod}"): ${msg}`);
  };
  // Runtime values can differ from the types (JS callers, casts); an unknown
  // `auth` must never silently fall through to a server's default.
  if (typeof mod !== 'string' || !MODULE_NAME.test(mod)) {
    fail(`module ${JSON.stringify(mod)} must be kebab-case (e.g. "billing-core")`);
  }
  const seen = new Map<string, string>();

  for (const [name, route] of Object.entries(definition.routes)) {
    const where = `route "${name}"`;
    if (!METHODS.includes(route.method)) {
      fail(`${where} method ${JSON.stringify(route.method)} must be one of ${METHODS.join(', ')}`);
    }
    if (route.auth !== undefined && !AUTH_MODES.includes(route.auth)) {
      fail(`${where} auth ${JSON.stringify(route.auth)} must be 'required', 'optional' or 'public'`);
    }
    if (
      route.permission !== undefined &&
      (typeof route.permission !== 'string' || !PERMISSION.test(route.permission))
    ) {
      fail(
        `${where} permission ${JSON.stringify(route.permission)} must look like "resource:action"`,
      );
    }
    if (!route.path.startsWith('/')) {
      fail(`${where} path "${route.path}" must start with "/"`);
    }
    if (route.params === undefined && route.path.search(PARAM) !== -1) {
      fail(`${where} path "${route.path}" has a :param but the route declares no params schema`);
    }
    if (route.body !== undefined && (route.method === 'GET' || route.method === 'DELETE')) {
      fail(`${where} is a ${route.method} route and cannot declare a body`);
    }
    // `/orgs/:id` and `/orgs/:slug` match the same requests, so compare shapes.
    const key = `${route.method} ${route.path.replace(PARAM, ':')}`;
    const prior = seen.get(key);
    if (prior !== undefined) {
      fail(`routes "${prior}" and "${name}" both declare ${route.method} ${route.path}`);
    }
    seen.set(key, name);
  }

  for (const event of Object.keys(definition.events ?? {})) {
    if (!event.startsWith(`${mod}.`)) {
      fail(`event "${event}" must start with "${mod}."`);
    }
  }
  return definition;
}
