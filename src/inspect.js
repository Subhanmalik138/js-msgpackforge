// Structural inspector + canonical-form auditor. Walks the raw bytes
// without materialising values, recording offset / type / size per node
// and flagging non-canonical encodings (wider-than-needed integers,
// length prefixes that could have used a fix form, float32 NaNs aside,
// duplicate map keys) so `check` can gate CI on encoder quality.
import { MsgPackError } from './msgpack.js';

const td = new TextDecoder('utf-8', { fatal: true });

export function inspect(buf) {
  if (!(buf instanceof Uint8Array)) throw new MsgPackError('inspect expects a Uint8Array');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const issues = [];
  let pos = 0;
  const need = (n, at) => { if (pos + n > buf.length) throw new MsgPackError(`unexpected end of input (needed ${n} byte(s))`, at); };
  const u8 = () => { need(1, pos); return buf[pos++]; };
  const u16 = () => { need(2, pos); const v = view.getUint16(pos); pos += 2; return v; };
  const u32 = () => { need(4, pos); const v = view.getUint32(pos); pos += 4; return v; };

  function node(depth) {
    if (depth > 512) throw new MsgPackError('nesting deeper than 512', pos);
    const at = pos;
    const b = u8();
    const done = (type, extra = {}) => ({ offset: at, type, size: pos - at, ...extra });
    if (b <= 0x7f) return done('uint', { value: b });
    if (b >= 0xe0) return done('int', { value: b - 256 });
    if ((b & 0xf0) === 0x90) return container('array', b & 0x0f, at, depth);
    if ((b & 0xf0) === 0x80) return container('map', b & 0x0f, at, depth);
    if ((b & 0xe0) === 0xa0) return str(b & 0x1f, at, 'fixstr');
    switch (b) {
      case 0xc0: return done('nil', { value: null });
      case 0xc1: throw new MsgPackError('0xc1 is reserved and never used', at);
      case 0xc2: return done('bool', { value: false });
      case 0xc3: return done('bool', { value: true });
      case 0xc4: return bin(u8(), at, 'bin8');
      case 0xc5: { const n = u16(); if (n <= 0xff) issues.push(issue(at, 'non-canonical', `bin16 length ${n} fits bin8`)); return bin(n, at, 'bin16'); }
      case 0xc6: { const n = u32(); if (n <= 0xffff) issues.push(issue(at, 'non-canonical', `bin32 length ${n} fits bin16`)); return bin(n, at, 'bin32'); }
      case 0xc7: return ext(u8(), at, 'ext8');
      case 0xc8: { const n = u16(); if (n <= 0xff) issues.push(issue(at, 'non-canonical', `ext16 length ${n} fits ext8`)); return ext(n, at, 'ext16'); }
      case 0xc9: { const n = u32(); if (n <= 0xffff) issues.push(issue(at, 'non-canonical', `ext32 length ${n} fits ext16`)); return ext(n, at, 'ext32'); }
      case 0xca: need(4, at); { const v = view.getFloat32(pos); pos += 4; return done('float32', { value: v }); }
      case 0xcb: need(8, at); { const v = view.getFloat64(pos); pos += 8; return done('float64', { value: v }); }
      case 0xcc: { const v = u8(); if (v < 128) issues.push(issue(at, 'non-canonical', `uint8 ${v} fits positive fixint`)); return done('uint', { value: v }); }
      case 0xcd: { const v = u16(); if (v <= 0xff) issues.push(issue(at, 'non-canonical', `uint16 ${v} fits uint8`)); return done('uint', { value: v }); }
      case 0xce: { const v = u32(); if (v <= 0xffff) issues.push(issue(at, 'non-canonical', `uint32 ${v} fits uint16`)); return done('uint', { value: v }); }
      case 0xcf: need(8, at); { const v = view.getBigUint64(pos); pos += 8; if (v <= 0xffffffffn) issues.push(issue(at, 'non-canonical', `uint64 ${v} fits uint32`)); return done('uint', { value: v.toString() }); }
      case 0xd0: need(1, at); { const v = view.getInt8(pos); pos += 1; if (v >= -32) issues.push(issue(at, 'non-canonical', `int8 ${v} fits fixint`)); return done('int', { value: v }); }
      case 0xd1: need(2, at); { const v = view.getInt16(pos); pos += 2; if (v >= -128 && v < 128) issues.push(issue(at, 'non-canonical', `int16 ${v} fits int8/fixint`)); return done('int', { value: v }); }
      case 0xd2: need(4, at); { const v = view.getInt32(pos); pos += 4; if (v >= -32768 && v < 32768) issues.push(issue(at, 'non-canonical', `int32 ${v} fits int16`)); return done('int', { value: v }); }
      case 0xd3: need(8, at); { const v = view.getBigInt64(pos); pos += 8; if (v >= -2147483648n && v < 2147483648n) issues.push(issue(at, 'non-canonical', `int64 ${v} fits int32`)); return done('int', { value: v.toString() }); }
      case 0xd4: return ext(1, at, 'fixext1');
      case 0xd5: return ext(2, at, 'fixext2');
      case 0xd6: return ext(4, at, 'fixext4');
      case 0xd7: return ext(8, at, 'fixext8');
      case 0xd8: return ext(16, at, 'fixext16');
      case 0xd9: { const n = u8(); if (n < 32) issues.push(issue(at, 'non-canonical', `str8 length ${n} fits fixstr`)); return str(n, at, 'str8'); }
      case 0xda: { const n = u16(); if (n <= 0xff) issues.push(issue(at, 'non-canonical', `str16 length ${n} fits str8`)); return str(n, at, 'str16'); }
      case 0xdb: { const n = u32(); if (n <= 0xffff) issues.push(issue(at, 'non-canonical', `str32 length ${n} fits str16`)); return str(n, at, 'str32'); }
      case 0xdc: { const n = u16(); if (n < 16) issues.push(issue(at, 'non-canonical', `array16 length ${n} fits fixarray`)); return container('array', n, at, depth); }
      case 0xdd: { const n = u32(); if (n <= 0xffff) issues.push(issue(at, 'non-canonical', `array32 length ${n} fits array16`)); return container('array', n, at, depth); }
      case 0xde: { const n = u16(); if (n < 16) issues.push(issue(at, 'non-canonical', `map16 length ${n} fits fixmap`)); return container('map', n, at, depth); }
      case 0xdf: { const n = u32(); if (n <= 0xffff) issues.push(issue(at, 'non-canonical', `map32 length ${n} fits map16`)); return container('map', n, at, depth); }
      default: throw new MsgPackError(`unknown type byte 0x${b.toString(16)}`, at);
    }
    function issue(offset, code, message) { return { offset, code, message }; }
    function str(n, at2, form) {
      need(n, at2);
      const bytes = buf.subarray(pos, pos + n); pos += n;
      let value;
      try { value = td.decode(bytes); } catch { throw new MsgPackError('invalid UTF-8 in str value', at2); }
      return { offset: at2, type: 'str', form, size: pos - at2, length: n, value };
    }
    function bin(n, at2, form) {
      need(n, at2); pos += n;
      return { offset: at2, type: 'bin', form, size: pos - at2, length: n };
    }
    function ext(n, at2, form) {
      need(1 + n, at2);
      const type = view.getInt8(pos); pos += 1 + n;
      const out = { offset: at2, type: 'ext', form, size: pos - at2, length: n, extType: type };
      if (type === -1) out.type = 'timestamp';
      else if ([1, 2, 4, 8, 16].includes(n) && form.startsWith('ext'))
        issues.push(issue(at2, 'non-canonical', `${form} length ${n} fits fixext${n}`));
      return out;
    }
    function container(kind, n, at2, d) {
      const children = [];
      const seenKeys = new Set();
      const count = kind === 'map' ? n * 2 : n;
      for (let i = 0; i < count; i++) {
        const child = node(d + 1);
        if (kind === 'map' && i % 2 === 0) {
          const keyId = `${child.type}:${child.value ?? ''}`;
          if (child.value !== undefined && seenKeys.has(keyId))
            issues.push(issue(child.offset, 'duplicate-key', `duplicate map key ${JSON.stringify(child.value)}`));
          seenKeys.add(keyId);
        }
        children.push(child);
      }
      return { offset: at2, type: kind, size: pos - at2, length: n, children };
    }
  }

  const values = [];
  while (pos < buf.length) values.push(node(0));
  return { values, issues, bytes: buf.length };
}

export function formatTree(report) {
  const lines = [];
  const walk = (n, indent) => {
    let label = `${'  '.repeat(indent)}@${n.offset} ${n.type}`;
    if (n.form) label += ` (${n.form})`;
    if (n.length !== undefined && (n.type === 'array' || n.type === 'map')) label += ` len=${n.length}`;
    if (n.extType !== undefined) label += ` extType=${n.extType}`;
    if (n.value !== undefined && n.type !== 'array' && n.type !== 'map')
      label += ` = ${typeof n.value === 'string' && n.type === 'str' ? JSON.stringify(n.value) : n.value}`;
    label += `  [${n.size}B]`;
    lines.push(label);
    for (const c of n.children ?? []) walk(c, indent + 1);
  };
  for (const v of report.values) walk(v, 0);
  return lines.join('\n');
}
