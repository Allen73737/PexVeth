const REDACTED = "[REDACTED]";

/** Object keys whose values are always secret, regardless of shape. Matched case-insensitively. */
const SECRET_KEY_PATTERN = /(^|[_-])(authorization|api[_-]?key|apikey|secret|password|passwd|token|access[_-]?token|refresh[_-]?token|cookie|set-cookie|private[_-]?key)$/i;

/**
 * Token shapes that should never appear in logs even inside free text.
 * Deliberately conservative: long opaque credentials with known prefixes,
 * bearer headers, and PexVeth keys.
 */
const SECRET_VALUE_PATTERNS: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bpv_(live|test)_[A-Za-z0-9_-]{16,}/g, // PexVeth API keys
  /\bsk-[A-Za-z0-9_-]{16,}/g, // OpenAI-style / OpenRouter keys
  /\bgsk_[A-Za-z0-9]{16,}/g, // Groq
  /\bnvapi-[A-Za-z0-9_-]{16,}/g, // NVIDIA
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/** Redact known secret token shapes inside a string. */
export function redactString(input: string): string {
  let out = input;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    out = out.replace(pattern, REDACTED);
  }
  return out;
}

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

/**
 * Deep-copy `value`, replacing secret-named fields and secret-shaped strings.
 * Handles cycles. Never mutates the input.
 */
export function redactSecrets<T>(value: T): T {
  return walk(value, new WeakMap()) as T;
}

function walk(value: unknown, seen: WeakMap<object, unknown>): unknown {
  if (typeof value === "string") return redactString(value);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value);

  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) copy.push(walk(item, seen));
    return copy;
  }

  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const [key, inner] of Object.entries(value)) {
    copy[key] = isSecretKey(key) && inner != null && inner !== "" ? REDACTED : walk(inner, seen);
  }
  return copy;
}
