// Incremental MessagePack decoder for socket/file streams where values
// arrive in arbitrary chunk boundaries. Incomplete tails are buffered;
// genuinely malformed bytes throw immediately with an absolute offset.
import { MsgPackError, Reader, readValue, DEFAULT_DECODE_OPTIONS } from './msgpack.js';

export class StreamDecoder {
  constructor(options = {}) {
    this.opts = { ...DEFAULT_DECODE_OPTIONS, ...options };
    this.buf = new Uint8Array(0);
    this.baseOffset = 0; // absolute stream offset of this.buf[0]
  }
  get buffered() { return this.buf.length; }
  /** Feed a chunk; returns every value that completed. */
  push(chunk) {
    if (!(chunk instanceof Uint8Array)) throw new MsgPackError('push expects a Uint8Array');
    if (chunk.length) {
      const merged = new Uint8Array(this.buf.length + chunk.length);
      merged.set(this.buf); merged.set(chunk, this.buf.length);
      this.buf = merged;
    }
    const out = [];
    for (;;) {
      if (this.buf.length === 0) break;
      const r = new Reader(this.buf, this.opts);
      let value;
      try { value = readValue(r); }
      catch (e) {
        if (e instanceof MsgPackError && /unexpected end of input/.test(e.message)) break; // wait for more
        if (e instanceof MsgPackError && e.offset >= 0) e.offset += this.baseOffset;
        throw e;
      }
      out.push(value);
      this.baseOffset += r.pos;
      this.buf = this.buf.subarray(r.pos);
    }
    return out;
  }
  /** Signal end of stream; throws if a partial value is still buffered. */
  end() {
    if (this.buf.length)
      throw new MsgPackError(`stream ended with ${this.buf.length} byte(s) of an incomplete value`, this.baseOffset);
    return [];
  }
}
