# @adrianmross/appkit

appkit for apps whose server is TypeScript. It has no dependencies.

- `@adrianmross/appkit/core`: `AppError` and `errorResponse`, the error shape every appkit API answers with. Safe to import anywhere.
- `@adrianmross/appkit/server`: request protection for a server that keeps its data in Cloudflare D1. It uses only Web Crypto, so a Worker needs no compatibility flag.

It follows the same [contract](../contract/README.md) as the Go module. Go apps use the Go packages and don't need this one.

## Installing

Every appkit release after 0.7.2 carries the package as `appkit.tgz`:

```json
"@adrianmross/appkit": "https://github.com/adrianmross/appkit/releases/download/v<version>/appkit.tgz"
```

Copy `migrations/guards.sql` into the app's own D1 migrations. `idempotent` and `rateAllow` need its two tables; keys need none.

## Private keys

For a link or token that lets its holder in. Only the hash is stored.

```ts
import { generateKey, matchesKey } from "@adrianmross/appkit/server"

const { secret, hash } = await generateKey("shf_") // send secret once, save hash
const allowed = await matchesKey(row.key_hash, secretFromRequest)
```

## Safe repeats

A phone that loses its connection can't tell whether its request arrived. When it sends the same `Idempotency-Key` again, it gets the first answer back and nothing is saved twice.

```ts
import { idempotent, requestHash } from "@adrianmross/appkit/server"

const hash = await requestHash("POST", url.pathname, url.search.slice(1), body)
const { status, body: answer } = await idempotent(env.DB, { scope: `event:${id}`, key, hash }, async () => {
  const { secret, hash } = await generateKey()
  return {
    status: 201,
    body: { key: secret },
    writes: [env.DB.prepare("INSERT INTO entries (event, key_hash) VALUES (?, ?)").bind(id, hash)],
  }
})
```

- The function returns its writes and must not run them. D1 has no open transactions, so the writes and the key are saved in one batch.
- What the function reads is outside that batch. Guard a rule that must hold under a race, such as a unique name, with a constraint in the table.
- The key must be random, 16 to 200 characters, such as `crypto.randomUUID()`: whoever sends the same key and request gets the answer.
- Keys are remembered for a day. The answer is stored encrypted with the key, and the key only as a hash.

## Rate limits

```ts
import { rateAllow } from "@adrianmross/appkit/server"

if (!(await rateAllow(env.DB, "sign-in-code", address, 5, 60))) // 5 a minute
  throw new AppError("rate_limited", "too many requests", 429)
```

The count is exact across locations and costs one database write per request. To slow down general abuse, where an approximate count will do, Cloudflare's own rate limiting binding is cheaper.

## Working on it

```sh
npm install
```

```sh
npm run typecheck
```

```sh
npm test
```

The tests run against Cloudflare's runtime and D1 on this machine. They use no account.
