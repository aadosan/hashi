/**
 * Minimal protobuf wire-format reader/writer for the few Anki messages we need.
 * Wire types: 0 varint, 1 fixed64, 2 length-delimited, 5 fixed32.
 * Field numbers come from proto/anki/*.proto (cited where each message is decoded).
 */

/**
 * @typedef {{field: number, wire: number, value: bigint | Uint8Array | number}} ProtoField
 */

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

/**
 * Decode all fields of a message. Repeated fields appear multiple times.
 * @param {Uint8Array} buf
 * @returns {ProtoField[]}
 */
export function decodeFields(buf) {
  /** @type {ProtoField[]} */
  const out = [];
  let pos = 0;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const varint = () => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      if (pos >= buf.length) throw new Error('Truncated varint');
      const b = buf[pos++];
      result |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return result;
      shift += 7n;
      if (shift > 70n) throw new Error('Varint too long');
    }
  };
  while (pos < buf.length) {
    const key = Number(varint());
    const field = key >>> 3;
    const wire = key & 7;
    if (wire === 0) out.push({ field, wire, value: varint() });
    else if (wire === 2) {
      const len = Number(varint());
      if (pos + len > buf.length) throw new Error('Truncated field');
      out.push({ field, wire, value: buf.subarray(pos, pos + len) });
      pos += len;
    } else if (wire === 5) {
      out.push({ field, wire, value: view.getFloat32(pos, true) });
      pos += 4;
    } else if (wire === 1) {
      out.push({ field, wire, value: view.getFloat64(pos, true) });
      pos += 8;
    } else throw new Error(`Unsupported wire type ${wire}`);
  }
  return out;
}

/**
 * Typed accessors over decoded fields (last value wins for scalars, like protobuf).
 * @param {Uint8Array | null | undefined} buf
 */
export function message(buf) {
  const fields = buf && buf.length ? decodeFields(buf) : [];
  /** @param {number} n */
  const last = (n) => {
    for (let i = fields.length - 1; i >= 0; i--) if (fields[i].field === n) return fields[i];
    return undefined;
  };
  return {
    fields,
    /** @param {number} n */
    has: (n) => last(n) !== undefined,
    /** @param {number} n @param {number} [dflt] */
    int: (n, dflt = 0) => {
      const f = last(n);
      return f && typeof f.value === 'bigint' ? Number(BigInt.asIntN(64, f.value)) : dflt;
    },
    /** zigzag-encoded sint32/sint64 @param {number} n */
    sint: (n) => {
      const f = last(n);
      if (!f || typeof f.value !== 'bigint') return 0;
      const v = f.value;
      return Number((v >> 1n) ^ -(v & 1n));
    },
    /** @param {number} n */
    bool: (n) => {
      const f = last(n);
      return !!f && typeof f.value === 'bigint' && f.value !== 0n;
    },
    /** @param {number} n */
    float: (n) => {
      const f = last(n);
      return f && typeof f.value === 'number' ? f.value : 0;
    },
    /** @param {number} n */
    string: (n) => {
      const f = last(n);
      return f && f.value instanceof Uint8Array ? textDecoder.decode(f.value) : '';
    },
    /** @param {number} n */
    bytes: (n) => {
      const f = last(n);
      return f && f.value instanceof Uint8Array ? f.value : new Uint8Array(0);
    },
    /** All embedded messages for a repeated field. @param {number} n */
    messages: (n) =>
      fields
        .filter((f) => f.field === n && f.value instanceof Uint8Array)
        .map((f) => message(/** @type {Uint8Array} */ (f.value))),
    /** Embedded message (empty if absent). @param {number} n */
    sub: (n) => {
      const f = last(n);
      return message(f && f.value instanceof Uint8Array ? f.value : null);
    },
    /** Repeated float, packed or not. @param {number} n */
    floats: (n) => {
      /** @type {number[]} */
      const out = [];
      for (const f of fields) {
        if (f.field !== n) continue;
        if (typeof f.value === 'number') out.push(f.value);
        else if (f.value instanceof Uint8Array) {
          const v = new DataView(f.value.buffer, f.value.byteOffset, f.value.byteLength);
          for (let i = 0; i + 4 <= f.value.length; i += 4) out.push(v.getFloat32(i, true));
        }
      }
      return out;
    },
  };
}

/** @typedef {ReturnType<typeof message>} Message */

// ---------- writer (used by tests to build Latest-format fixtures, and by export later) ----------

/** @param {bigint} v @param {number[]} out */
function writeVarint(v, out) {
  let x = BigInt.asUintN(64, v);
  while (x >= 0x80n) {
    out.push(Number(x & 0x7fn) | 0x80);
    x >>= 7n;
  }
  out.push(Number(x));
}

/**
 * Encode a message from a list of [field, value] pairs.
 * Values: number/bigint/boolean -> varint, string -> UTF-8, Uint8Array -> bytes,
 * {float: n} -> fixed32, {floats: n[]} -> packed fixed32, {sint: n} -> zigzag varint.
 * @param {[number, any][]} pairs
 * @returns {Uint8Array}
 */
export function encodeMessage(pairs) {
  /** @type {number[]} */
  const out = [];
  for (const [field, value] of pairs) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
      writeVarint(BigInt((field << 3) | 0), out);
      writeVarint(BigInt(typeof value === 'boolean' ? Number(value) : value), out);
    } else if (typeof value === 'string' || value instanceof Uint8Array) {
      const bytes = typeof value === 'string' ? textEncoder.encode(value) : value;
      writeVarint(BigInt((field << 3) | 2), out);
      writeVarint(BigInt(bytes.length), out);
      for (const b of bytes) out.push(b);
    } else if ('float' in value) {
      writeVarint(BigInt((field << 3) | 5), out);
      const b = new Uint8Array(4);
      new DataView(b.buffer).setFloat32(0, value.float, true);
      out.push(...b);
    } else if ('floats' in value) {
      const b = new Uint8Array(4 * value.floats.length);
      const v = new DataView(b.buffer);
      value.floats.forEach((/** @type {number} */ f, /** @type {number} */ i) =>
        v.setFloat32(i * 4, f, true),
      );
      writeVarint(BigInt((field << 3) | 2), out);
      writeVarint(BigInt(b.length), out);
      out.push(...b);
    } else if ('sint' in value) {
      const n = BigInt(value.sint);
      writeVarint(BigInt((field << 3) | 0), out);
      writeVarint((n << 1n) ^ (n >> 63n), out);
    }
  }
  return Uint8Array.from(out);
}
