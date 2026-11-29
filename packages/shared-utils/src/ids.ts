import { ID_PREFIXES, type IdKind } from "@pexveth/shared-types";

// Crockford base32: no I, L, O, U, so ids are unambiguous when read aloud.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TIME_LEN = 10;
const RANDOM_LEN = 16;

/**
 * ULID-compatible body (48-bit ms timestamp + 80 random bits) behind a type prefix,
 * e.g. `usr_01JDQ8R4X3B7G0Q8ZK9W2N5M1T`. Lexicographically sortable by creation time.
 * Uses Web Crypto, available in browsers, Node 19+, Workers and Tauri WebView.
 */
export function createId(kind: IdKind, now: number = Date.now()): string {
  return `${ID_PREFIXES[kind]}_${encodeTime(now)}${encodeRandom()}`;
}

const ID_PATTERN = new RegExp(`^([a-z]{3})_[${ALPHABET}]{${TIME_LEN + RANDOM_LEN}}$`);

export function isId(value: string, kind?: IdKind): boolean {
  const match = ID_PATTERN.exec(value);
  if (!match) return false;
  return kind === undefined || match[1] === ID_PREFIXES[kind];
}

/** Extract the creation time (ms) encoded in an id, or undefined if malformed. */
export function idTimestamp(value: string): number | undefined {
  if (!isId(value)) return undefined;
  const body = value.slice(4, 4 + TIME_LEN);
  let ms = 0;
  for (const ch of body) ms = ms * 32 + ALPHABET.indexOf(ch);
  return ms;
}

function encodeTime(ms: number): string {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 2 ** 48 - 1) {
    throw new RangeError(`timestamp out of range: ${ms}`);
  }
  let out = "";
  let rest = ms;
  for (let i = 0; i < TIME_LEN; i++) {
    out = ALPHABET[rest % 32] + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

function encodeRandom(): string {
  const bytes = new Uint8Array(RANDOM_LEN);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  // 256 is divisible by 32, so `byte % 32` is unbiased.
  for (const byte of bytes) out += ALPHABET[byte % 32];
  return out;
}
