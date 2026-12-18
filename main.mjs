import { readFileSync, writeFileSync, readdirSync } from 'node:fs';

// One pass over the input bytes. A packed table maps each byte to its
// checksum value (digits 0..9, letters of either case 10..35) or -1 for
// anything else, so case folding and classification are a single load.
// The scan lives in its own function: locals and a hot loop the JIT can
// tier up beat module-scope state by a wide margin on a cold run.
function scan(buf) {
  const T = new Int8Array(256).fill(-1);
  for (let d = 0; d < 10; d++) T[48 + d] = d;
  for (let k = 0; k < 26; k++) {
    T[65 + k] = 10 + k;
    T[97 + k] = 10 + k;
  }

  const n = buf.length;
  let cap = n + 64;
  let out = Buffer.allocUnsafe(cap);
  let o = 0;
  let i = 0;

  while (i < n) {
    if (o + 11 > cap) {
      const bigger = Buffer.allocUnsafe(cap * 2);
      bigger.set(out.subarray(0, o));
      out = bigger;
      cap *= 2;
    }

    // First stripped character must be a letter. If it is not, the answer
    // is XX INVALID whatever follows, so skip the rest of the line with
    // the native search instead of walking it byte by byte.
    while (buf[i] === 32) i++;
    if (i >= n) { // spaces with no LF: one spaces-only line
      out[o] = 88; out[o + 1] = 88; out[o + 2] = 32;
      out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86; out[o + 6] = 65;
      out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68; out[o + 10] = 10;
      o += 11;
      break;
    }
    let b = buf[i];
    if (b === 10) {
      out[o] = 88; out[o + 1] = 88; out[o + 2] = 32;
      out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86; out[o + 6] = 65;
      out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68; out[o + 10] = 10;
      o += 11;
      i++;
      continue;
    }
    let t = T[b];
    if (t < 10) {
      out[o] = 88; out[o + 1] = 88; out[o + 2] = 32;
      out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86; out[o + 6] = 65;
      out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68; out[o + 10] = 10;
      o += 11;
      const nl = buf.indexOf(10, i);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    const c1 = b >= 97 ? b - 32 : b;
    const v1 = t;
    i++;

    // Second stripped character: same rule.
    while (buf[i] === 32) i++;
    b = buf[i];
    t = b === undefined ? -1 : T[b];
    if (t < 10) {
      out[o] = 88; out[o + 1] = 88; out[o + 2] = 32;
      out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86; out[o + 6] = 65;
      out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68; out[o + 10] = 10;
      o += 11;
      if (b === 10) i++;
      else if (i < n) {
        const nl = buf.indexOf(10, i);
        i = nl < 0 ? n : nl + 1;
      }
      continue;
    }
    const c2 = b >= 97 ? b - 32 : b;
    const v2 = t;
    i++;

    // Both check characters must be digits; a letter or anything else
    // there settles the line as CC INVALID on the spot.
    while (buf[i] === 32) i++;
    b = buf[i];
    t = b === undefined ? -1 : T[b];
    if (t < 0 || t > 9) {
      out[o] = c1; out[o + 1] = c2; out[o + 2] = 32;
      out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86; out[o + 6] = 65;
      out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68; out[o + 10] = 10;
      o += 11;
      if (b === 10) i++;
      else if (i < n) {
        const nl = buf.indexOf(10, i);
        i = nl < 0 ? n : nl + 1;
      }
      continue;
    }
    const d3 = t;
    i++;

    while (buf[i] === 32) i++;
    b = buf[i];
    t = b === undefined ? -1 : T[b];
    if (t < 0 || t > 9) {
      out[o] = c1; out[o + 1] = c2; out[o + 2] = 32;
      out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86; out[o + 6] = 65;
      out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68; out[o + 10] = 10;
      o += 11;
      if (b === 10) i++;
      else if (i < n) {
        const nl = buf.indexOf(10, i);
        i = nl < 0 ? n : nl + 1;
      }
      continue;
    }
    const d4 = t;
    i++;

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
    let pos = 4;
    let r = 0;
    let state = 0; // 0 = line ended cleanly, 1 = invalid, skip the rest
    while (i < n) {
      b = buf[i];
      t = T[b];
      if (t >= 0) {
        const t2 = T[buf[i + 1]];
        if (t2 >= 0) {
          pos += 2;
          if (pos > 34) { state = 1; break; }
          if (t < 10) r = t2 < 10 ? r * 3 + t * 10 + t2 : r * 30 + t * 100 + t2;
          else r = t2 < 10 ? r * 30 + t * 10 + t2 : r * 9 + t * 100 + t2;
          if (r > 250000000000000) r %= 97;
          i += 2;
        } else {
          pos++;
          if (pos > 34) { state = 1; break; }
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
        state = 1;
        break;
      }
    }

    let valid = false;
    if (state === 0 && pos >= 15) {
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
    if (state === 1) {
      const nl = buf.indexOf(10, i);
      i = nl < 0 ? n : nl + 1;
    }
  }

  return out.subarray(0, o);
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
