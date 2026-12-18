import { readFileSync, writeFileSync, readdirSync } from 'node:fs';

// One pass over the input bytes. A packed table maps each byte to its
// checksum value (digits 0..9, letters of either case 10..35) or -1 for
// anything else, so case folding and classification are a single load.
// The scan lives in its own function, kept small — the head is a compact
// LLDD fast path plus one four-stage loop rather than four unrolled
// stages — because on a cold run a smaller function tiers up sooner,
// which is worth far more than the loop overhead it adds. Input and
// output are plain Uint8Array views: element loads and stores on them
// beat the Buffer subclass in the hot loop.
function scan(raw) {
  const buf = new Uint8Array(raw.buffer, raw.byteOffset, raw.length);
  const T = new Int8Array(256).fill(-1);
  for (let d = 0; d < 10; d++) T[48 + d] = d;
  for (let k = 0; k < 26; k++) {
    T[65 + k] = 10 + k;
    T[97 + k] = 10 + k;
  }

  const n = buf.length;
  let cap = n + 64;
  let outBuf = Buffer.allocUnsafe(cap);
  let out = new Uint8Array(outBuf.buffer, outBuf.byteOffset, cap);
  let o = 0;
  let i = 0;

  while (i < n) {
    if (o + 11 > cap) {
      const bigger = Buffer.allocUnsafe(cap * 2);
      bigger.set(out.subarray(0, o));
      outBuf = bigger;
      cap *= 2;
      out = new Uint8Array(outBuf.buffer, outBuf.byteOffset, cap);
    }

    // Head: two letters then two check digits, spaces ignored. Most
    // lines start with those four characters compactly, so try that
    // first; anything else (spaces inside the head, a short line, junk)
    // falls into the stage loop, which answers XX until both letters
    // are in and the letters themselves after that, skipping the rest
    // of a settled line with the native newline search.
    let c1 = 88, c2 = 88, v1 = 0, v2 = 0, d3 = 0, d4 = 0;
    const b0 = buf[i], b1 = buf[i + 1], b2 = buf[i + 2], b3 = buf[i + 3];
    const t0 = T[b0], t1 = T[b1], t2 = T[b2], t3 = T[b3];
    if (t0 >= 10 && t1 >= 10 && t2 >= 0 && t2 < 10 && t3 >= 0 && t3 < 10) {
      c1 = b0 >= 97 ? b0 - 32 : b0;
      c2 = b1 >= 97 ? b1 - 32 : b1;
      v1 = t0; v2 = t1; d3 = t2; d4 = t3;
      i += 4;
    } else {
      let settled = false;
      for (let k = 0; k < 4; k++) {
        while (buf[i] === 32) i++;
        const b = buf[i];
        const t = b === undefined ? -1 : T[b];
        if (k < 2 ? t < 10 : t < 0 || t > 9) {
          out[o] = k < 2 ? 88 : c1; out[o + 1] = k < 2 ? 88 : c2;
          out[o + 2] = 32;
          out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86; out[o + 6] = 65;
          out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68; out[o + 10] = 10;
          o += 11;
          if (b === 10) i++;
          else if (i < n) {
            const nl = buf.indexOf(10, i);
            i = nl < 0 ? n : nl + 1;
          }
          settled = true;
          break;
        }
        if (k === 0) { c1 = b >= 97 ? b - 32 : b; v1 = t; }
        else if (k === 1) { c2 = b >= 97 ? b - 32 : b; v2 = t; }
        else if (k === 2) d3 = t;
        else d4 = t;
        i++;
      }
      if (settled) continue;
    }

    // Body. The checksum moves the first four characters to the end, so
    // accumulate the body first and fold the head in afterwards. Steps
    // use multipliers already reduced mod 97: shifting by one digit is
    // x10, by a letter's two digits x100 = x3, and a pair of characters
    // is x3 (digit+digit), x30 (mixed) or x9 (letter+letter). The
    // accumulator stays congruent to the true prefix mod 97 while
    // growing slowly, and one exact reduction whenever it passes
    // 2.5e14 keeps the next step (at most x30) under 2^53, so every
    // integer stays exact. Pairs halve the loop trips on compact and
    // grouped layouts; a lone character before a space, LF or junk
    // falls back to a single step. Passing 34 stripped characters or
    // meeting a non-alphanumeric settles the line as invalid, and the
    // remainder is skipped natively.
    let b, t;
    let pos = 4;
    let r = 0;
    while (i < n) {
      b = buf[i];
      t = T[b];
      if (t >= 0) {
        const t2 = T[buf[i + 1]];
        if (t2 >= 0) {
          pos += 2;
          if (pos > 34) break;
          if (t < 10) r = t2 < 10 ? r * 3 + t * 10 + t2 : r * 30 + t * 100 + t2;
          else r = t2 < 10 ? r * 30 + t * 10 + t2 : r * 9 + t * 100 + t2;
          if (r > 250000000000000) r %= 97;
          i += 2;
        } else {
          pos++;
          if (pos > 34) break;
          r = t < 10 ? r * 10 + t : r * 3 + t;
          if (r > 250000000000000) r %= 97;
          i++;
        }
      } else if (b === 32) {
        i++;
      } else if (b === 10) {
        i++;
        break;
      } else {
        pos = 99; // junk settles the line; pos > 34 marks the skip below
        break;
      }
    }

    let valid = false;
    if (pos >= 15 && pos <= 34) {
      // Head digits v1 v2 d3 d4 form a six-digit tail and 10^6 is 27
      // mod 97; r is at most 2.5e14 here, so r*27 is still exact and a
      // single reduction finishes the check.
      const head = ((v1 * 3 + v2) * 10 + d3) * 10 + d4;
      valid = (r * 27 + head) % 97 === 1;
    }

    if (valid) {
      out[o] = c1; out[o + 1] = c2; out[o + 2] = 32;
      out[o + 3] = 86; out[o + 4] = 65; out[o + 5] = 76; out[o + 6] = 73;
      out[o + 7] = 68; out[o + 8] = 10;
      o += 9;
    } else {
      out[o] = c1; out[o + 1] = c2; out[o + 2] = 32;
      out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86; out[o + 6] = 65;
      out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68; out[o + 10] = 10;
      o += 11;
    }
    if (pos > 34) {
      const nl = buf.indexOf(10, i);
      i = nl < 0 ? n : nl + 1;
    }
  }

  return outBuf.subarray(0, o);
}

const env = process.env;
let buf;
let outPath = null;
const inDir = env.MAKEFUN_INPUT_DIR;
if (inDir) {
  const names = readdirSync(inDir);
  let name = names[0];
  for (let j = 0; j < names.length; j++) {
    if (names[j].endsWith('.in')) { name = names[j]; break; }
  }
  buf = readFileSync(inDir + '/' + name);
  const outDir = env.MAKEFUN_OUTPUT_DIR || '/output';
  outPath = outDir + '/' + name.slice(0, -3) + '.out';
} else {
  let names = null;
  try { names = readdirSync('/input'); } catch { names = null; }
  if (names && names.length) {
    let name = names[0];
    for (let j = 0; j < names.length; j++) {
      if (names[j].endsWith('.in')) { name = names[j]; break; }
    }
    buf = readFileSync('/input/' + name);
    outPath = (env.MAKEFUN_OUTPUT_DIR || '/output') + '/' +
      name.slice(0, -3) + '.out';
  } else {
    buf = readFileSync(0);
  }
}

const result = scan(buf);
if (outPath) writeFileSync(outPath, result);
else writeFileSync(1, result);
