// Lossless JSON bridge. Plain JSON cannot carry bin / ext / BigInt /
// timestamp / non-string map keys, so those use tagged wrappers:
//   {"$bin":"<base64>"}  {"$ext":{"type":5,"data":"<base64>"}}
//   {"$bigint":"123"}    {"$timestamp":"2026-01-01T00:00:00.000Z"}
//   {"$map":[[key,value],...]}   (only when a key is not a string)
// Everything else maps to ordinary JSON, so typical payloads stay readable.
import { Ext, MsgPackError } from './msgpack.js';

const b64 = (u8) => Buffer.from(u8).toString('base64');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));

export function toJsonValue(v) {
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : { $float: String(v) };
  if (typeof v === 'bigint') return { $bigint: v.toString() };
  if (v instanceof Uint8Array) return { $bin: b64(v) };
  if (v instanceof Date) return { $timestamp: v.toISOString() };
  if (v instanceof Ext) return { $ext: { type: v.type, data: b64(v.data) } };
  if (Array.isArray(v)) return v.map(toJsonValue);
  if (v instanceof Map) {
    if ([...v.keys()].every((k) => typeof k === 'string')) {
      const o = {};
      for (const [k, val] of v) Object.defineProperty(o, k, { value: toJsonValue(val), enumerable: true, writable: true, configurable: true });
      return o;
    }
    return { $map: [...v].map(([k, val]) => [toJsonValue(k), toJsonValue(val)]) };
  }
  if (typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) Object.defineProperty(o, k, { value: toJsonValue(v[k]), enumerable: true, writable: true, configurable: true });
    return o;
  }
  throw new MsgPackError(`cannot represent ${typeof v} in JSON`);
}

export function fromJsonValue(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(fromJsonValue);
  const keys = Object.keys(v);
  if (keys.length === 1) {
    switch (keys[0]) {
      case '$bin': return unb64(v.$bin);
      case '$bigint': return BigInt(v.$bigint);
      case '$timestamp': {
        const d = new Date(v.$timestamp);
        if (Number.isNaN(d.getTime())) throw new MsgPackError(`invalid $timestamp ${JSON.stringify(v.$timestamp)}`);
        return d;
      }
      case '$float': return Number(v.$float);
      case '$ext': return new Ext(v.$ext.type, unb64(v.$ext.data ?? ''));
      case '$map': return new Map(v.$map.map(([k, val]) => [fromJsonValue(k), fromJsonValue(val)]));
    }
  }
  const o = {};
  for (const k of keys) Object.defineProperty(o, k, { value: fromJsonValue(v[k]), enumerable: true, writable: true, configurable: true });
  return o;
}
