#!/usr/bin/env node
// msgpackforge CLI: encode / decode / inspect / check / demo
// Exit codes: 0 ok, 1 check issues (with --strict), 2 usage / parse errors.
import { readFileSync, writeFileSync } from 'node:fs';
import { encode, decodeAll, MsgPackError } from './msgpack.js';
import { toJsonValue, fromJsonValue } from './json.js';
import { inspect, formatTree } from './inspect.js';

const USAGE = `msgpackforge — MessagePack codec & inspector

Usage:
  msgpackforge encode  [file.json|-] [--out file.mp] [--hex|--base64]
  msgpackforge decode  [file.mp|-]   [--hex|--base64] [--json]
  msgpackforge inspect [file.mp|-]   [--hex|--base64] [--json]
  msgpackforge check   [file.mp|-]   [--hex|--base64] [--strict] [--json]
  msgpackforge demo

Input defaults to stdin. JSON bridge wrappers: {"$bin":"<b64>"},
{"$bigint":"123"}, {"$timestamp":"<iso>"}, {"$ext":{...}}, {"$map":[[k,v]]}.
Exit codes: 0 ok, 1 check issues under --strict, 2 usage/parse error.`;

function readInput(file) {
  if (!file || file === '-') return readFileSync(0);
  return readFileSync(file);
}
function asBytes(raw, flags) {
  const text = raw.toString('utf8').trim();
  if (flags.hex) {
    if (!/^[0-9a-fA-F\s]*$/.test(text)) throw new MsgPackError('input is not valid hex');
    return new Uint8Array(Buffer.from(text.replace(/\s+/g, ''), 'hex'));
  }
  if (flags.base64) return new Uint8Array(Buffer.from(text, 'base64'));
  return new Uint8Array(raw);
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  const positional = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--out') flags.out = rest[++i];
    else if (a.startsWith('--')) flags[a.slice(2)] = true;
    else positional.push(a);
  }
  const file = positional[0];

  switch (cmd) {
    case 'encode': {
      const json = JSON.parse(readInput(file).toString('utf8'));
      const bytes = encode(fromJsonValue(json), { float32: !!flags.float32 });
      if (flags.out) { writeFileSync(flags.out, bytes); console.log(`wrote ${bytes.length} byte(s) to ${flags.out}`); }
      else if (flags.hex) console.log(Buffer.from(bytes).toString('hex'));
      else if (flags.base64) console.log(Buffer.from(bytes).toString('base64'));
      else process.stdout.write(bytes);
      return 0;
    }
    case 'decode': {
      const values = decodeAll(asBytes(readInput(file), flags));
      const jsonValues = values.map(toJsonValue);
      console.log(JSON.stringify(values.length === 1 ? jsonValues[0] : jsonValues, null, flags.json ? 2 : 0));
      return 0;
    }
    case 'inspect': {
      const report = inspect(asBytes(readInput(file), flags));
      if (flags.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(formatTree(report));
        for (const i of report.issues) console.log(`! @${i.offset} ${i.code}: ${i.message}`);
      }
      return 0;
    }
    case 'check': {
      const report = inspect(asBytes(readInput(file), flags));
      const ok = report.issues.length === 0;
      if (flags.json) console.log(JSON.stringify({ ok, values: report.values.length, bytes: report.bytes, issues: report.issues }, null, 2));
      else if (ok) console.log(`OK — ${report.values.length} value(s), ${report.bytes} byte(s), canonical encoding`);
      else for (const i of report.issues) console.log(`! @${i.offset} ${i.code}: ${i.message}`);
      return ok || !flags.strict ? 0 : 1;
    }
    case 'demo': {
      const sample = { service: 'billing', retries: 3, ok: true, tags: ['eu', 'prod'], ratio: 0.75, note: null };
      const bytes = encode(sample);
      console.log('value :', JSON.stringify(sample));
      console.log('hex   :', Buffer.from(bytes).toString('hex'));
      console.log('bytes :', bytes.length, `(JSON would be ${JSON.stringify(sample).length})`);
      console.log(formatTree(inspect(bytes)));
      console.log('round-trip:', JSON.stringify(decodeAll(bytes)[0]) === JSON.stringify(sample) ? 'exact' : 'MISMATCH');
      return 0;
    }
    default:
      console.error(USAGE);
      return cmd === '--help' || cmd === '-h' || cmd === 'help' ? 0 : 2;
  }
}

try { process.exitCode = main(process.argv.slice(2)); }
catch (e) {
  console.error(`error: ${e.message}`);
  process.exitCode = 2;
}
