// MsgPackForge — zero-dependency MessagePack codec.
// Spec: https://github.com/msgpack/msgpack/blob/master/spec.md
// Canonical encoding (smallest representation), strict decoding with
// byte-offset errors, BigInt / Map / Date (timestamp ext) / Ext support.

export class MsgPackError extends Error {
  constructor(message, offset = -1) {
    super(offset >= 0 ? `${message} at offset ${offset}` : message);
    this.name = 'MsgPackError';
    this.offset = offset;
  }
}

/** Extension value: type in [-128, 127], data is a Uint8Array. */
export class Ext {
  constructor(type, data) {
    if (!Number.isInteger(type) || type < -128 || type > 127)
      throw new MsgPackError(`ext type must be an integer in [-128, 127], got ${type}`);
    if (!(data instanceof Uint8Array)) throw new MsgPackError('ext data must be a Uint8Array');
    this.type = type;
    this.data = data;
  }
}

const te = new TextEncoder();
const tdStrict = new TextDecoder('utf-8', { fatal: true });

// ---------------------------------------------------------------- encoder
class Writer {
  constructor() { this.chunks = []; this.length = 0; }
  bytes(u8) { this.chunks.push(u8); this.length += u8.length; }
  byte(b) { this.bytes(Uint8Array.of(b & 0xff)); }
  u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v); this.bytes(b); }
  u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v); this.bytes(b); }
  u64(v) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, v); this.bytes(b); }
  i8(v) { const b = new Uint8Array(1); new DataView(b.buffer).setInt8(0, v); this.bytes(b); }
  i16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setInt16(0, v); this.bytes(b); }
  i32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v); this.bytes(b); }
  i64(v) { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, v); this.bytes(b); }
  f32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v); this.bytes(b); }
  f64(v) { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); this.bytes(b); }
  finish() {
    const out = new Uint8Array(this.length);
    let p = 0;
    for (const c of this.chunks) { out.set(c, p); p += c.length; }
    return out;
  }
}

function writeInt(w, v) { // v: BigInt, canonical smallest form
  if (v >= 0n) {
    if (v < 128n) w.byte(Number(v));
    else if (v <= 0xffn) { w.byte(0xcc); w.byte(Number(v)); }
    else if (v <= 0xffffn) { w.byte(0xcd); w.u16(Number(v)); }
    else if (v <= 0xffffffffn) { w.byte(0xce); w.u32(Number(v)); }
    else if (v <= 0xffffffffffffffffn) { w.byte(0xcf); w.u64(v); }
    else throw new MsgPackError(`integer ${v} exceeds uint64 range`);
  } else {
    if (v >= -32n) w.byte(Number(v) & 0xff);
    else if (v >= -128n) { w.byte(0xd0); w.i8(Number(v)); }
    else if (v >= -32768n) { w.byte(0xd1); w.i16(Number(v)); }
    else if (v >= -2147483648n) { w.byte(0xd2); w.i32(Number(v)); }
    else if (v >= -9223372036854775808n) { w.byte(0xd3); w.i64(v); }
    else throw new MsgPackError(`integer ${v} exceeds int64 range`);
  }
}

function writeStrHeader(w, n) {
  if (n < 32) w.byte(0xa0 | n);
  else if (n <= 0xff) { w.byte(0xd9); w.byte(n); }
  else if (n <= 0xffff) { w.byte(0xda); w.u16(n); }
  else { w.byte(0xdb); w.u32(n); }
}
function writeBinHeader(w, n) {
  if (n <= 0xff) { w.byte(0xc4); w.byte(n); }
  else if (n <= 0xffff) { w.byte(0xc5); w.u16(n); }
  else { w.byte(0xc6); w.u32(n); }
}
function writeArrayHeader(w, n) {
  if (n < 16) w.byte(0x90 | n);
  else if (n <= 0xffff) { w.byte(0xdc); w.u16(n); }
  else { w.byte(0xdd); w.u32(n); }
}
function writeMapHeader(w, n) {
  if (n < 16) w.byte(0x80 | n);
  else if (n <= 0xffff) { w.byte(0xde); w.u16(n); }
  else { w.byte(0xdf); w.u32(n); }
}
function writeExtHeader(w, type, n) {
  const fix = { 1: 0xd4, 2: 0xd5, 4: 0xd6, 8: 0xd7, 16: 0xd8 }[n];
  if (fix !== undefined) w.byte(fix);
  else if (n <= 0xff) { w.byte(0xc7); w.byte(n); }
  else if (n <= 0xffff) { w.byte(0xc8); w.u16(n); }
  else { w.byte(0xc9); w.u32(n); }
  w.i8(type);
}

// Timestamp extension (type -1): 32 / 64 / 96-bit forms per spec.
function writeTimestamp(w, date) {
  const ms = date.getTime();
  if (!Number.isFinite(ms)) throw new MsgPackError('cannot encode an invalid Date');
  let sec = Math.floor(ms / 1000);
  let nsec = (ms - sec * 1000) * 1e6;
  if (nsec < 0) { nsec += 1e9; sec -= 1; }
  if (nsec === 0 && sec >= 0 && sec <= 0xffffffff) {
    w.byte(0xd6); w.i8(-1); w.u32(sec);
  } else if (sec >= 0 && sec < 2 ** 34) {
    w.byte(0xd7); w.i8(-1);
    w.u64((BigInt(nsec) << 34n) | BigInt(sec));
  } else {
    w.byte(0xc7); w.byte(12); w.i8(-1); w.u32(nsec); w.i64(BigInt(sec));
  }
}

function writeValue(w, v, opts, depth, seen) {
  if (depth > opts.maxDepth) throw new MsgPackError(`nesting deeper than maxDepth ${opts.maxDepth}`);
  if (v === null || v === undefined) { w.byte(0xc0); return; }
  if (v === false) { w.byte(0xc2); return; }
  if (v === true) { w.byte(0xc3); return; }
  const t = typeof v;
  if (t === 'bigint') { writeInt(w, v); return; }
  if (t === 'number') {
    if (Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER && !(Object.is(v, -0))) {
      writeInt(w, BigInt(v));
    } else if (opts.float32 && Math.fround(v) === v) { w.byte(0xca); w.f32(v); }
    else { w.byte(0xcb); w.f64(v); }
    return;
  }
  if (t === 'string') {
    const b = te.encode(v);
    writeStrHeader(w, b.length); w.bytes(b); return;
  }
  if (v instanceof Uint8Array) { writeBinHeader(w, v.length); w.bytes(v); return; }
  if (v instanceof Date) { writeTimestamp(w, v); return; }
  if (v instanceof Ext) { writeExtHeader(w, v.type, v.data.length); w.bytes(v.data); return; }
  if (Array.isArray(v)) {
    if (seen.has(v)) throw new MsgPackError('cannot encode a circular structure');
    seen.add(v);
    writeArrayHeader(w, v.length);
    for (const item of v) writeValue(w, item, opts, depth + 1, seen);
    seen.delete(v);
    return;
  }
  if (v instanceof Map) {
    if (seen.has(v)) throw new MsgPackError('cannot encode a circular structure');
    seen.add(v);
    writeMapHeader(w, v.size);
    for (const [k, val] of v) { writeValue(w, k, opts, depth + 1, seen); writeValue(w, val, opts, depth + 1, seen); }
    seen.delete(v);
    return;
  }
  if (t === 'object') {
    if (seen.has(v)) throw new MsgPackError('cannot encode a circular structure');
    seen.add(v);
    const keys = Object.keys(v);
    writeMapHeader(w, keys.length);
    for (const k of keys) { writeValue(w, k, opts, depth + 1, seen); writeValue(w, v[k], opts, depth + 1, seen); }
    seen.delete(v);
    return;
  }
  throw new MsgPackError(`cannot encode value of type ${t}`);
}

/**
 * Encode a JS value to MessagePack bytes.
 * Options: { float32=false, maxDepth=512 }.
 * Integers use the smallest representation; Date -> timestamp ext;
 * Uint8Array -> bin; Map keeps non-string keys; Ext for extensions.
 */
export function encode(value, options = {}) {
  const opts = { float32: false, maxDepth: 512, ...options };
  const w = new Writer();
  writeValue(w, value, opts, 0, new Set());
  return w.finish();
}

// ---------------------------------------------------------------- decoder
export class Reader {
  constructor(buf, opts) {
    this.buf = buf; this.pos = 0; this.opts = opts; this.items = 0;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  need(n, at) {
    if (this.pos + n > this.buf.length)
      throw new MsgPackError(`unexpected end of input (needed ${n} byte(s))`, at ?? this.pos);
  }
  u8() { this.need(1); return this.buf[this.pos++]; }
  take(n, at) { this.need(n, at); const s = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return s; }
  u16() { this.need(2); const v = this.view.getUint16(this.pos); this.pos += 2; return v; }
  u32() { this.need(4); const v = this.view.getUint32(this.pos); this.pos += 4; return v; }
  u64() { this.need(8); const v = this.view.getBigUint64(this.pos); this.pos += 8; return v; }
  i8() { this.need(1); const v = this.view.getInt8(this.pos); this.pos += 1; return v; }
  i16() { this.need(2); const v = this.view.getInt16(this.pos); this.pos += 2; return v; }
  i32() { this.need(4); const v = this.view.getInt32(this.pos); this.pos += 4; return v; }
  i64() { this.need(8); const v = this.view.getBigInt64(this.pos); this.pos += 8; return v; }
  f32() { this.need(4); const v = this.view.getFloat32(this.pos); this.pos += 4; return v; }
  f64() { this.need(8); const v = this.view.getFloat64(this.pos); this.pos += 8; return v; }
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);
function intOut(v, opts) { // BigInt -> Number when safe (unless bigint:'always')
  if (opts.bigint === 'always') return v;
  return v >= MIN_SAFE && v <= MAX_SAFE ? Number(v) : v;
}

function readTimestamp(r, n, at) {
  if (n === 4) return new Date(r.u32() * 1000);
  if (n === 8) {
    const v = r.u64();
    const nsec = Number(v >> 34n);
    const sec = Number(v & 0x3ffffffffn);
    if (nsec >= 1e9) throw new MsgPackError(`timestamp nanoseconds out of range (${nsec})`, at);
    return new Date(sec * 1000 + Math.floor(nsec / 1e6));
  }
  if (n === 12) {
    const nsec = r.u32();
    const sec = r.i64();
    if (nsec >= 1e9) throw new MsgPackError(`timestamp nanoseconds out of range (${nsec})`, at);
    return new Date(Number(sec) * 1000 + Math.floor(nsec / 1e6));
  }
  throw new MsgPackError(`invalid timestamp ext length ${n}`, at);
}

export function readValue(r, depth = 0) {
  const opts = r.opts;
  if (depth > opts.maxDepth) throw new MsgPackError(`nesting deeper than maxDepth ${opts.maxDepth}`, r.pos);
  if (++r.items > opts.maxItems) throw new MsgPackError(`more than maxItems ${opts.maxItems} values`, r.pos);
  const at = r.pos;
  const b = r.u8();
  if (b <= 0x7f) return intOut(BigInt(b), opts);                                   // positive fixint
  if (b >= 0xe0) return intOut(BigInt(b - 256), opts);                             // negative fixint
  if ((b & 0xf0) === 0x90) return readArray(r, b & 0x0f, depth);
  if ((b & 0xf0) === 0x80) return readMap(r, b & 0x0f, depth, at);
  if ((b & 0xe0) === 0xa0) return readStr(r, b & 0x1f, at);
  switch (b) {
    case 0xc0: return null;
    case 0xc1: throw new MsgPackError('0xc1 is reserved and never used', at);
    case 0xc2: return false;
    case 0xc3: return true;
    case 0xc4: return new Uint8Array(r.take(r.u8(), at));
    case 0xc5: return new Uint8Array(r.take(r.u16(), at));
    case 0xc6: return new Uint8Array(r.take(r.u32(), at));
    case 0xc7: { const n = r.u8(); return readExt(r, n, at); }
    case 0xc8: { const n = r.u16(); return readExt(r, n, at); }
    case 0xc9: { const n = r.u32(); return readExt(r, n, at); }
    case 0xca: return r.f32();
    case 0xcb: return r.f64();
    case 0xcc: return intOut(BigInt(r.u8()), opts);
    case 0xcd: return intOut(BigInt(r.u16()), opts);
    case 0xce: return intOut(BigInt(r.u32()), opts);
    case 0xcf: return intOut(r.u64(), opts);
    case 0xd0: return intOut(BigInt(r.i8()), opts);
    case 0xd1: return intOut(BigInt(r.i16()), opts);
    case 0xd2: return intOut(BigInt(r.i32()), opts);
    case 0xd3: return intOut(r.i64(), opts);
    case 0xd4: return readExt(r, 1, at);
    case 0xd5: return readExt(r, 2, at);
    case 0xd6: return readExt(r, 4, at);
    case 0xd7: return readExt(r, 8, at);
    case 0xd8: return readExt(r, 16, at);
    case 0xd9: return readStr(r, r.u8(), at);
    case 0xda: return readStr(r, r.u16(), at);
    case 0xdb: return readStr(r, r.u32(), at);
    case 0xdc: return readArray(r, r.u16(), depth);
    case 0xdd: return readArray(r, r.u32(), depth);
    case 0xde: return readMap(r, r.u16(), depth, at);
    case 0xdf: return readMap(r, r.u32(), depth, at);
    default: throw new MsgPackError(`unknown type byte 0x${b.toString(16)}`, at);
  }
}

function readStr(r, n, at) {
  const bytes = r.take(n, at);
  try { return tdStrict.decode(bytes); }
  catch { throw new MsgPackError('invalid UTF-8 in str value', at); }
}
function readExt(r, n, at) {
  const type = r.i8();
  if (type === -1 && r.opts.timestamp !== 'ext') return readTimestamp(r, n, at);
  return new Ext(type, new Uint8Array(r.take(n, at)));
}
function readArray(r, n, depth) {
  if (n > r.opts.maxItems) throw new MsgPackError(`array length ${n} exceeds maxItems`, r.pos);
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = readValue(r, depth + 1);
  return out;
}
function readMap(r, n, depth, at) {
  if (n > r.opts.maxItems) throw new MsgPackError(`map length ${n} exceeds maxItems`, r.pos);
  const pairs = [];
  let allString = true;
  for (let i = 0; i < n; i++) {
    const k = readValue(r, depth + 1);
    const v = readValue(r, depth + 1);
    if (typeof k !== 'string') allString = false;
    pairs.push([k, v]);
  }
  if (r.opts.map === 'always' || !allString) {
    const m = new Map();
    for (const [k, v] of pairs) {
      if (m.has(k) && r.opts.duplicateKeys === 'error')
        throw new MsgPackError(`duplicate map key ${JSON.stringify(String(k))}`, at);
      m.set(k, v);
    }
    return m;
  }
  const obj = {};
  for (const [k, v] of pairs) {
    if (Object.hasOwn(obj, k) && r.opts.duplicateKeys === 'error')
      throw new MsgPackError(`duplicate map key ${JSON.stringify(k)}`, at);
    // defineProperty so "__proto__" is a plain key, never a prototype write
    Object.defineProperty(obj, k, { value: v, enumerable: true, writable: true, configurable: true });
  }
  return obj;
}

export const DEFAULT_DECODE_OPTIONS = { maxDepth: 512, maxItems: 1_000_000, bigint: 'auto', map: 'auto', timestamp: 'date', duplicateKeys: 'last' };

/**
 * Decode exactly one MessagePack value. Trailing bytes are an error
 * unless { allowTrailing: true } — then returns { value, bytesRead }.
 */
export function decode(buf, options = {}) {
  if (!(buf instanceof Uint8Array)) throw new MsgPackError('decode expects a Uint8Array');
  const opts = { ...DEFAULT_DECODE_OPTIONS, ...options };
  const r = new Reader(buf, opts);
  const value = readValue(r);
  if (r.pos !== buf.length) {
    if (options.allowTrailing) return { value, bytesRead: r.pos };
    throw new MsgPackError(`${buf.length - r.pos} trailing byte(s) after value`, r.pos);
  }
  return options.allowTrailing ? { value, bytesRead: r.pos } : value;
}

/** Decode a buffer holding several concatenated values. */
export function decodeAll(buf, options = {}) {
  if (!(buf instanceof Uint8Array)) throw new MsgPackError('decodeAll expects a Uint8Array');
  const opts = { ...DEFAULT_DECODE_OPTIONS, ...options };
  const r = new Reader(buf, opts);
  const out = [];
  while (r.pos < buf.length) out.push(readValue(r));
  return out;
}
