import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { Config } from "./config";

/**
 * Encrypts secrets the user gives PexVeth for other services (MCP keys, email passwords) before they
 * are stored. The key comes from the engine's own secret, which lives in Windows Credential Manager
 * and not in the database, so a copy of the database alone reveals nothing. Secrets can be used by
 * the engine but are never sent back to a page.
 */
export class Vault {
  private readonly key: Buffer;

  constructor(config: Pick<Config, "API_KEY_PEPPER">) {
    // Development and tests only: production refuses to start without API_KEY_PEPPER.
    const secret = config.API_KEY_PEPPER ?? "pexveth-development-vault-NOT-FOR-PRODUCTION";
    this.key = Buffer.from(hkdfSync("sha256", secret, "", "pexveth-vault-v1", 32));
  }

  /** `owner` ties the text to one row: it can't be moved to another and still be opened. */
  seal(plain: string, owner: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv).setAAD(Buffer.from(owner));
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return `v1.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
  }

  /** Null if it was changed, belongs elsewhere, or was sealed with another key. */
  open(sealed: string, owner: string): string | null {
    if (!sealed.startsWith("v1.")) return null;
    const raw = Buffer.from(sealed.slice(3), "base64");
    if (raw.length < 28) return null;
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12)).setAAD(Buffer.from(owner));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
    } catch {
      return null;
    }
  }
}
