# @morojs/client

The **MoroJS client SDK** — the browser-first, zero-dependency way for any
frontend to talk to a [MoroJS](https://morojs.com) backend. It ships a
**realtime** module (a `socket.io-client`-compatible API over the native
engine's WebSocket protocol), an **API contract** (`@morojs/client/contract`)
and a **typed HTTP client** derived from it (`@morojs/client/http`). See the
[Roadmap](#roadmap).

The MoroJS engine terminates WebSockets natively in C++ (no Engine.IO framing,
no long-polling) and routes the upgrade URL path to the matching
`app.websocket('/path', …)` namespace. This package gives the browser a familiar
`io()` / `socket.on()` / `socket.emit()` API over that protocol — so migrating an
app off `socket.io-client` is (usually) just changing an import.

## Install

```bash
npm install @morojs/client
```

## Quick start

```ts
import { io } from '@morojs/client';

const socket = io('wss://api.example.com/command-center', {
  query: { orgId: '42' }, // → handshake query (server reads socket.handshake.query.orgId)
});

socket.on('connect', () => socket.emit('subscribe'));
socket.on('event', (payload) => console.log(payload));
socket.on('disconnect', () => console.log('offline'));
```

Cookies are sent automatically on the upgrade (same-site), so cookie-based auth
works with no extra config. `query`, `auth`, and `extraHeaders` are folded into
the URL query string (browsers can't set headers on a WebSocket), so the server
can read them from the handshake.

## Migrating from `socket.io-client`

For the common case, change only the import:

```diff
- import { io, type Socket } from 'socket.io-client';
+ import { io, type Socket } from '@morojs/client';
```

Supported: `io(url, opts)`, `.on/.off/.once/.emit`, `.connected`, `.id`,
`.disconnect()/.close()`, `.io.on('reconnect', …)`, and the `connect` /
`disconnect` / `connect_error` lifecycle events. Reconnection (exponential
backoff + jitter) is built in.

Not supported (by design — the engine protocol doesn't have them): HTTP
long-polling fallback, multiplexed namespaces over one connection (each path is
its own WebSocket), and acknowledgement callbacks.

## Typed events

Pass server→client and client→server event maps for end-to-end type safety:

```ts
interface ServerEvents {
  ready: (data: { orgId: string; userId: number }) => void;
  event: (data: { type: string; payload: unknown }) => void;
}
interface ClientEvents {
  subscribe: (data?: void) => void;
}

const socket = io<ServerEvents, ClientEvents>('wss://api.example.com/command-center');

socket.on('ready', (data) => data.orgId); // data is typed
socket.emit('subscribe');                  // event name + payload checked
```

## React

`@morojs/client/react` provides hooks (React is an optional peer dependency):

```tsx
import { useSocket, useSocketEvent } from '@morojs/client/react';

function CommandCenter({ orgId }: { orgId: string }) {
  const { socket, connected } = useSocket('wss://api.example.com/command-center', {
    query: { orgId },
  });

  useSocketEvent(socket, 'event', (payload) => {
    // handle a live event; auto-unsubscribes on unmount / socket change
  });

  return <span>{connected ? 'live' : 'connecting…'}</span>;
}
```

## API contract

`@morojs/client/contract` holds the one piece of code a module's server and
client share: a route table with [zod](https://zod.dev) schemas. zod (v4) is an
optional peer dependency (`npm install zod`) used for types only; the contract
entry has no runtime dependency and is safe to bundle into a browser.

```ts
import { z } from 'zod';
import { defineContract } from '@morojs/client/contract';

const Org = z.object({ id: z.string(), name: z.string() });

export const tenancy = defineContract({
  module: 'tenancy',
  routes: {
    listOrgs: { method: 'GET', path: '/orgs', response: z.array(Org) },
    createOrg: {
      method: 'POST',
      path: '/orgs',
      body: z.object({ name: z.string().min(1) }),
      response: Org,
      permission: 'org:manage',
    },
    getOrg: {
      method: 'GET',
      path: '/orgs/:id',
      params: z.object({ id: z.string() }),
      response: Org,
    },
  },
  events: { 'tenancy.org.created': z.object({ orgId: z.string() }) },
});
```

A route has `method`, `path` and optional `params`, `query`, `body`, `response`,
`auth` (`'required' | 'optional' | 'public'`) and `permission`. `defineContract`
returns its argument with exact types and throws at definition time if a path
does not start with `/`, a `:param` has no `params` schema, a `GET` or `DELETE`
route has a `body`, two routes share a method and path, or an event name does
not start with `<module>.`.

The package also exports the types `Contract`, `Route`, `RouteInput<R>`,
`RouteOutput<R>`, `HandlerArgs<R>` and `Handlers<C>`. The contract is designed
so that a server can be bound to it: `Handlers<C>` requires exactly one handler
per route, and each receives the parsed `params`, `query` and `body`. This
package does not include a server binding.

## Typed HTTP client

`@morojs/client/http` builds a client from contracts. It has no dependencies and
uses only `fetch`, so it works in browsers, Node 20+ and edge runtimes.

```ts
import { createClient, ApiError } from '@morojs/client/http';
import { tenancy } from './tenancy-contract';

const api = createClient({ tenancy }, { baseUrl: '/api' });

const orgs = await api.tenancy.listOrgs();
const org = await api.tenancy.createOrg({ body: { name: 'Acme' } });
const one = await api.tenancy.getOrg({ params: { id: org.id } });

try {
  await api.tenancy.getOrg({ params: { id: 'missing' } });
} catch (err) {
  if (err instanceof ApiError) console.log(err.status, err.code, err.message, err.details);
}
```

Requests go to `<baseUrl>/<module><path>`. `:params` are URL-encoded into the
path, `query` is serialised (`undefined` skipped, arrays as repeated keys), and
`body` is sent as JSON. The argument is typed from the route and is optional
only when nothing is required, so `listOrgs()` compiles and `getOrg()` does not.

Options:

| Option | Default | |
|---|---|---|
| `baseUrl` | required | e.g. `/api` or `https://api.example.com/api` |
| `token` | none | string, or a function returning a string or a promise; sent as `Authorization: Bearer …` |
| `headers` | none | object, or a function returning one (or a promise) |
| `credentials` | `'include'` | passed to `fetch` |
| `fetch` | global `fetch` | any `fetch`-compatible function |

Responses use the MoroJS envelope: `{ "success": true, "data": … }` or
`{ "success": false, "error": "…", "code": "…", "details": … }`. A call
resolves with `data` (`undefined` for a 204 or an empty 2xx body) and otherwise
rejects with an `ApiError` carrying `status`, `code`, `message` and `details`.
A request that never completed has `status` `0`, `code` `'network_error'` and
the original error as `cause`; a response that is not the envelope has code
`'invalid_response'` or `'http_error'`.

For a script or mobile app, pass a bearer token:

```ts
const api = createClient({ tenancy }, { baseUrl: 'https://api.example.com/api', token: 'secret' });
```

### Server-side rendering

`createServerClient` takes the incoming request's headers and forwards only
`cookie`, `authorization`, `accept-language`, `x-forwarded-for` and
`x-request-id`, so a server-rendered page calls the API as the signed-in user.
`headers` can be a `Headers` instance, a plain object, or anything with
`.get(name)`; `baseUrl` is the API's internal address. Create it per request.

```ts
import { createServerClient } from '@morojs/client/http';

export async function load(request: Request) {
  const api = createServerClient(
    { tenancy },
    { baseUrl: 'http://api.internal:3000/api', headers: request.headers },
  );
  return api.tenancy.listOrgs();
}
```

## The wire protocol

Every frame is a UTF-8 JSON envelope:

```json
{ "event": "subscribe", "data": { "…": "…" } }
```

`socket.emit('event', data)` sends `{ event, data }`; an inbound `{ event, data }`
is dispatched to the matching `.on('event', …)` handlers with `data` as the first
argument. That's the whole protocol.

## Roadmap

`@morojs/client` is the umbrella SDK for talking to a MoroJS backend — realtime
is the first module.

- ✅ **Realtime** — `io()` / `MoroSocket`, typed events, `/react` hooks
- ✅ **API contract** — `defineContract` and the shared route/handler types
  (`@morojs/client/contract`)
- ✅ **Typed HTTP client** — `createClient` / `createServerClient` with
  credentials, bearer tokens and normalized `ApiError`s (`@morojs/client/http`)
- ✅ **Shared types** — `MoroEnvelope` plus the contract types
- ⬜ **Auth / session helpers** and additional React hooks

The surface is intentionally `0.x` while these land.

## License

MIT © Moro Framework Team
