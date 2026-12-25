import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * End-to-end layer for phone access through a tunnel (D-035). The key lives only in this engine's
 * memory and in the QR code's #fragment, which browsers never send to a server, so Cloudflare relays
 * ciphertext it can't read. Same format as the companion page's WebCrypto code: AES-256-GCM, 12-byte
 * IV, tag appended, fixed associated data.
 */
const AAD = Buffer.from("pexveth-tunnel-v1");

export interface Sealed {
  iv: string;
  ct: string;
}

export const newKey = () => randomBytes(32).toString("base64url");

export function seal(key: string, value: unknown): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64url"), iv);
  cipher.setAAD(AAD);
  const ct = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { iv: iv.toString("base64url"), ct: ct.toString("base64url") };
}

/** Null when it was made with another key or changed on the way. */
export function open<T>(key: string, sealed: unknown): T | null {
  try {
    const s = sealed as Sealed;
    if (typeof s?.iv !== "string" || typeof s.ct !== "string") return null;
    const raw = Buffer.from(s.ct, "base64url");
    if (raw.length < 17) return null;
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64url"), Buffer.from(s.iv, "base64url"));
    decipher.setAAD(AAD);
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]).toString("utf8")) as T;
  } catch {
    return null;
  }
}
