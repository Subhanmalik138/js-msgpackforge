import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode, Ext } from '../src/msgpack.js';
import { StreamDecoder } from '../src/stream.js';
import { toJsonValue, fromJsonValue } from '../src/json.js';
import { inspect, formatTree } from '../src/inspect.js';

const unhex = (s) => new Uint8Array(Buffer.from(s, 'hex'));

test('stream decoder handles arbitrary chunk boundaries', () => {
  const values = [{ a: [1, 2, 3] }, 'hello world', 42, [true, null]];
  const buf = new Uint8Array(values.flatMap((v) => [...encode(v)]));
  const sd = new StreamDecoder();
  const out = [];
  for (let i = 0; i < buf.length; i++) out.push(...sd.push(buf.subarray(i, i + 1)));
  assert.deepEqual(out, values);
  assert.deepEqual(sd.end(), []);
});

test('stream decoder buffers partials and rejects truncation at end', () => {
  const sd = new StreamDecoder();
  assert.deepEqual(sd.push(unhex('a36162')), []); // "ab" of "abc"
  assert.equal(sd.buffered, 3);
  assert.throws(() => sd.end(), /incomplete value/);
  const sd2 = new StreamDecoder();
  assert.throws(() => sd2.push(unhex('c1')), /reserved.*offset 0/);
});

test('JSON bridge round-trips every tagged type', () => {
  const v = {
    plain: [1, 'two', null],
    blob: new Uint8Array([0xde, 0xad]),
    big: 12345678901234567890n,
    when: new Date('2026-01-01T00:00:00.000Z'),
    ext: new Ext(7, new Uint8Array([1])),
    inf: Infinity,
  };
  const json = JSON.parse(JSON.stringify(toJsonValue(v)));
  assert.deepEqual(fromJsonValue(json), v);
});

test('JSON bridge keeps non-string-key maps', () => {
  const m = new Map([[1, 'one'], ['two', 2]]);
  const back = fromJsonValue(JSON.parse(JSON.stringify(toJsonValue(m))));
  assert.ok(back instanceof Map);
  assert.equal(back.get(1), 'one');
});

test('inspector reports offsets, types and sizes', () => {
  const report = inspect(encode({ a: [1, 2] }));
  assert.equal(report.issues.length, 0);
  const root = report.values[0];
  assert.equal(root.type, 'map');
  assert.equal(root.children[0].value, 'a');
  assert.equal(root.children[1].type, 'array');
  assert.match(formatTree(report), /@0 map/);
});

test('auditor flags non-canonical encodings', () => {
  // uint16 holding 5, str8 holding "ab", array16 holding 1 element
  const cases = ['cd0005', 'd9026162', 'dc000101', 'd005', 'c500020102'];
  for (const c of cases) {
    const report = inspect(unhex(c));
    assert.equal(report.issues.length, 1, c);
    assert.equal(report.issues[0].code, 'non-canonical');
  }
});

test('auditor flags duplicate map keys', () => {
  const report = inspect(unhex('82a16101a16102'));
  assert.equal(report.issues[0].code, 'duplicate-key');
});

test('inspector rejects reserved byte and truncation', () => {
  assert.throws(() => inspect(unhex('c1')), /reserved/);
  assert.throws(() => inspect(unhex('9301')), /unexpected end/);
});
