import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, decode, decodeAll, Ext, MsgPackError } from '../src/msgpack.js';
import { StreamDecoder } from '../src/stream.js';
import { toJsonValue, fromJsonValue } from '../src/json.js';
import { inspect } from '../src/inspect.js';

const hex = (u8) => Buffer.from(u8).toString('hex');
const unhex = (s) => new Uint8Array(Buffer.from(s, 'hex'));

// Canonical vectors from the MessagePack spec examples.
test('spec vectors encode canonically', () => {
  assert.equal(hex(encode(null)), 'c0');
  assert.equal(hex(encode(false)), 'c2');
  assert.equal(hex(encode(true)), 'c3');
  assert.equal(hex(encode(0)), '00');
  assert.equal(hex(encode(127)), '7f');
  assert.equal(hex(encode(128)), 'cc80');
  assert.equal(hex(encode(256)), 'cd0100');
  assert.equal(hex(encode(65536)), 'ce00010000');
  assert.equal(hex(encode(-1)), 'ff');
  assert.equal(hex(encode(-32)), 'e0');
  assert.equal(hex(encode(-33)), 'd0df');
  assert.equal(hex(encode(-129)), 'd1ff7f');
  assert.equal(hex(encode('')), 'a0');
  assert.equal(hex(encode('abc')), 'a3616263');
  assert.equal(hex(encode([1, 2, 3])), '93010203');
  assert.equal(hex(encode({ a: 1 })), '81a16101');
  assert.equal(hex(encode(new Uint8Array([1, 2]))), 'c4020102');
});

test('round-trips nested structures', () => {
  const v = { name: 'Ada', scores: [9.5, 7, null, true], meta: { deep: { list: [{ x: -5000 }] } } };
  assert.deepEqual(decode(encode(v)), v);
});

test('bigint beyond safe range survives', () => {
  const big = (1n << 62n) + 12345n;
  assert.equal(decode(encode(big)), big);
  assert.equal(decode(encode(-(1n << 62n))), -(1n << 62n));
  assert.equal(decode(encode(5), { bigint: 'always' }), 5n);
  assert.throws(() => encode(1n << 65n), MsgPackError);
});

test('floats: float64 default, float32 opt-in, -0 and NaN preserved', () => {
  assert.equal(hex(encode(1.5)), 'cb3ff8000000000000');
  assert.equal(hex(encode(1.5, { float32: true })), 'ca3fc00000');
  assert.ok(Object.is(decode(encode(-0)), -0));
  assert.ok(Number.isNaN(decode(encode(NaN))));
  assert.equal(decode(unhex('ca7f800000')), Infinity);
});

test('string length tiers and unicode', () => {
  assert.equal(encode('x'.repeat(31))[0], 0xbf);
  assert.equal(encode('x'.repeat(32))[0], 0xd9);
  assert.equal(encode('x'.repeat(256))[0], 0xda);
  assert.equal(decode(encode('héllo → 世界')), 'héllo → 世界');
});

test('bin vs str stay distinct', () => {
  const out = decode(encode(new Uint8Array([0xff, 0x00])));
  assert.ok(out instanceof Uint8Array);
  assert.deepEqual([...out], [0xff, 0x00]);
});

test('ext values and fixext forms', () => {
  const e = new Ext(5, new Uint8Array([9, 9]));
  assert.equal(hex(encode(e)), 'd5050909');
  const back = decode(encode(e));
  assert.ok(back instanceof Ext);
  assert.equal(back.type, 5);
  assert.deepEqual([...back.data], [9, 9]);
  assert.throws(() => new Ext(200, new Uint8Array()), MsgPackError);
});

test('timestamp ext: 32/64/96-bit forms', () => {
  const epoch = new Date(0);
  assert.equal(hex(encode(epoch)), 'd6ff00000000');
  assert.equal(decode(encode(epoch)).getTime(), 0);
  const modern = new Date('2026-12-30T11:00:00.123Z');
  assert.equal(encode(modern)[0], 0xd7);
  assert.equal(decode(encode(modern)).getTime(), modern.getTime());
  const ancient = new Date('1900-01-01T00:00:00.000Z');
  assert.equal(encode(ancient)[0], 0xc7);
  assert.equal(decode(encode(ancient)).getTime(), ancient.getTime());
});

test('maps with non-string keys decode as Map', () => {
  const m = new Map([[1, 'one'], [[2], 'arr'], [null, 'nil']]);
  const back = decode(encode(m));
  assert.ok(back instanceof Map);
  assert.equal(back.get(1), 'one');
  assert.equal(back.get(null), 'nil');
  assert.equal(decode(encode({ a: 1 }), { map: 'always' }).get('a'), 1);
});

test('__proto__ key cannot pollute prototypes', () => {
  const back = decode(encode(JSON.parse('{"__proto__":{"polluted":true}}')));
  assert.equal({}.polluted, undefined);
  assert.deepEqual(back.__proto__, { polluted: true });
});

test('strict decoding errors carry offsets', () => {
  assert.throws(() => decode(unhex('c1')), /reserved.*offset 0/);
  assert.throws(() => decode(unhex('a36162')), /unexpected end/);
  assert.throws(() => decode(unhex('a1ff')), /invalid UTF-8/);
  assert.throws(() => decode(unhex('0102')), /trailing/);
  assert.deepEqual(decode(unhex('0102'), { allowTrailing: true }), { value: 1, bytesRead: 1 });
});

test('duplicate keys: last wins by default, error on request', () => {
  const dup = unhex('82a16101a16102'); // {"a":1,"a":2}
  assert.deepEqual(decode(dup), { a: 2 });
  assert.throws(() => decode(dup, { duplicateKeys: 'error' }), /duplicate map key/);
});

test('depth and item caps stop hostile payloads', () => {
  let deep = 1;
  for (let i = 0; i < 600; i++) deep = [deep];
  assert.throws(() => encode(deep), /maxDepth/);
  const deepBytes = new Uint8Array(600).fill(0x91);
  assert.throws(() => decode(deepBytes), /maxDepth/);
  assert.throws(() => decode(encode([1, 2, 3]), { maxItems: 2 }), /maxItems/);
});

test('circular structures are rejected', () => {
  const a = { self: null };
  a.self = a;
  assert.throws(() => encode(a), /circular/);
});

test('decodeAll reads concatenated values', () => {
  const buf = new Uint8Array([...encode(1), ...encode('two'), ...encode([3])]);
  assert.deepEqual(decodeAll(buf), [1, 'two', [3]]);
});
