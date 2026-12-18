# Fastest Bulk IBAN Checksum Validator in Node

[![make.fun · u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9](https://make.fun/badge/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9.svg)](https://make.fun/bounty/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9)
[![rank](https://make.fun/badge/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9/moraclem/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9/rank.svg)](https://make.fun/bounty/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9)
[![reward](https://make.fun/badge/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9/moraclem/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9/reward.svg)](https://make.fun/bounty/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9)

A bulk IBAN checksum validator in Node.js (standard library only, no
dependencies), built for the
[make.fun bounty](https://make.fun/bounty/u-bryanphan-fastest-bulk-iban-checksum-validator-in-689658c9).
`main.ts` is a one-line import of `main.mjs`, where the program lives.

Each run reads the single file in the input directory and writes one
answer per input line to the output directory, in input order: the two
leading letters (or `XX` when the line does not start with two ASCII
letters once spaces are removed) followed by `VALID` or `INVALID`.
Spaces anywhere are ignored and letter case does not matter; a line is
valid when its stripped length is 15 to 34, it matches two letters, two
check digits and then alphanumerics, and the usual mod-97 checksum
comes out to 1. No country list is consulted, so `XX` itself can be
valid and check digits `00`, `01` or `99` can pass. When no input
directory is present the program reads standard input and writes
standard output instead, for local checks.

## Approach

- One pass over the input as bytes, inside a single function kept
  small enough to tier up early on a cold run: the head is a compact
  two-letters-two-digits fast path plus one four-stage loop for spaced
  or settled-early lines, instead of four unrolled stages. Input and
  output are plain `Uint8Array` views, whose element loads and stores
  beat the `Buffer` subclass in the hot loop.
- A packed 256-entry table maps every byte to its checksum value —
  digits to 0–9, letters of either case to 10–35, everything else to
  −1 — so classification and case folding are one table load, with no
  regex, no string splitting and no BigInt.
- Lines that are settled early are not walked: fewer than two leading
  letters, a letter in the check digits, a punctuation or non-ASCII
  byte inside, or a 35th stripped character each decide the answer at
  once, and the rest of the line is skipped with the native newline
  search.
- The body is accumulated before the head, since the checksum moves
  the first four characters to the end; they are folded back in as a
  six-digit tail (10^6 is 27 mod 97) in a single final reduction.
- Accumulator steps use multipliers already reduced mod 97 — ×10 for a
  digit, ×3 for a letter's two digits, and ×3 / ×30 / ×9 for a pair of
  characters — so pairs halve the loop trips on compact and grouped
  layouts, the value grows slowly, and one exact reduction whenever it
  passes 2.5×10^14 keeps every integer under 2^53.
- Answers are written byte by byte into one preallocated output buffer
  that only grows if a file of mostly empty lines needs it, and the
  whole run is deterministic: the same input writes the same bytes.
