# MsgPackForge

A zero-dependency MessagePack codec, streaming decoder, lossless JSON
bridge, and structural inspector/auditor CLI for Node.js.

MessagePack is the binary serialization format behind a lot of RPC and
cache traffic (Redis modules, Fluentd, msgpack-rpc). It is compact, but
debugging a payload usually means reaching for a hex dump and the spec.
MsgPackForge gives you both sides: a strict codec for your code, and an
inspector that shows exactly what every byte means — plus an auditor
that flags encoders wasting bytes on non-canonical forms.

## Features

- **Canonical encoder** — integers always use the smallest
  representation; `str` vs `bin` stay distinct; `Date` encodes as the
  timestamp extension (32/64/96-bit forms chosen by range); `Map`
  keeps non-string keys; `Ext` carries application extension types;
  `BigInt` covers the full int64/uint64 range.
- **Strict decoder** — byte-offset errors, reserved `0xc1` rejected,
  invalid UTF-8 in `str` rejected, trailing bytes rejected, depth and
  item caps against hostile payloads, `__proto__` keys cannot pollute
  prototypes, duplicate-key policy configurable.
- **Streaming decoder** — feed socket/file chunks at arbitrary
  boundaries; completed values come out, partial tails are buffered,
  malformed bytes fail immediately with an absolute stream offset.
- **Lossless JSON bridge** — plain values stay plain JSON; `bin`,
  `ext`, `BigInt`, timestamps, non-finite floats and non-string-key
  maps use tagged wrappers (`$bin`, `$ext`, `$bigint`, `$timestamp`,
  `$float`, `$map`) that round-trip exactly.
- **Inspector / auditor** — offset/type/size tree for any payload, and
  a canonical-form audit (wider-than-needed integers, length prefixes
  that fit a fix form, duplicate map keys) with CI exit codes.

## Library usage

```js
import { encode, decode, Ext } from 'msgpackforge';
import { StreamDecoder } from 'msgpackforge/stream';

const bytes = encode({ service: 'billing', retries: 3, when: new Date() });
const value = decode(bytes);

const sd = new StreamDecoder();
socket.on('data', (chunk) => {
  for (const msg of sd.push(chunk)) handle(msg);
});
```

Decode options: `{ maxDepth, maxItems, bigint: 'auto' | 'always',
map: 'auto' | 'always', timestamp: 'date' | 'ext',
duplicateKeys: 'last' | 'error', allowTrailing }`.
Encode options: `{ float32, maxDepth }`.

## CLI

```bash
node src/cli.js demo
echo '{"a":1,"b":[1,2]}' | node src/cli.js encode --hex
echo 82a16101a162920102 | node src/cli.js decode --hex
node src/cli.js inspect payload.mp
node src/cli.js check payload.mp --strict   # exit 1 on non-canonical bytes
```

Input defaults to stdin; `--hex` / `--base64` accept text-encoded
payloads, `--json` switches reports to JSON. Exit codes: `0` ok,
`1` check issues under `--strict`, `2` usage/parse error.

## Design decisions

- **Canonical by construction.** The encoder never emits a wider form
  than needed, and the auditor checks other encoders against the same
  rule — that asymmetry is the point of the `check` command.
- **Numbers stay numbers until they can't.** Integers inside the JS
  safe range decode as `Number`; only true 64-bit values become
  `BigInt` (opt into `bigint: 'always'` if you prefer uniformity).
- **Maps decode to objects only when every key is a string.** Anything
  else becomes a real `Map`, so no key is ever silently stringified.
- **No dependencies.** The whole format is a few hundred lines; pulling
  in a package to read it would defeat the purpose.

## Tests

```bash
npm test   # 23 node:test tests: spec vectors, tiers, timestamps,
           # streaming boundaries, JSON bridge, auditor rules
```

## Tech stack

Node.js >= 18, ES modules, `node:test`. No runtime dependencies.

## License

MIT
