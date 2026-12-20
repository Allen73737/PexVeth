import { ImapFlow, type SearchObject } from "imapflow";
import { createTransport } from "nodemailer";
import PostalMime from "postal-mime";
import { htmlToText } from "../chat/fetch-url";

/** Reading and sending through any provider with IMAP and SMTP. Connections are always encrypted. */
export interface MailLogin {
  email: string;
  name: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  password: string;
}

export interface MailSummary {
  uid: number;
  from: string;
  subject: string;
  date: string;
  unread: boolean;
}

export interface MailSearch {
  unread?: boolean | undefined;
  from?: string | undefined;
  text?: string | undefined;
  days?: number | undefined;
  limit: number;
}

export interface MailMessage extends MailSummary {
  to: string;
  text: string;
  attachments: string[];
  messageId: string | null;
}

export interface OutgoingMail {
  to: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
}

/** A failure in words the user can act on. Server replies can quote the password, so they are not passed on. */
export class MailError extends Error {}

const TIMEOUT_MS = 20_000;
const MAX_SOURCE_BYTES = 3 * 1024 * 1024;
const MAX_TEXT_CHARS = 20_000;

const person = (p: { name?: string | undefined; address?: string | undefined } | undefined) => (p ? (p.name ? `${p.name} <${p.address ?? ""}>` : (p.address ?? "")) : "unknown");

function explain(err: unknown, login: MailLogin, host: string): MailError {
  if (err instanceof MailError) return err;
  const e = err as { authenticationFailed?: boolean; responseCode?: number; code?: string };
  if (e.authenticationFailed || e.code === "EAUTH" || e.responseCode === 535) {
    return new MailError(`${host} refused the password for ${login.email}. Most providers need an app password made in your account's security settings, not your normal one.`);
  }
  if (e.responseCode && e.responseCode >= 500) return new MailError(`${host} refused the message (code ${e.responseCode}).`);
  return new MailError(`Could not reach ${host}. Check the address and your connection.`);
}

export class MailClient {
  constructor(
    private readonly login: MailLogin,
    /** Tests talk to a local server without certificates. Never set by the app. */
    private readonly plain = false,
  ) {}

  private async inbox<T>(use: (imap: ImapFlow) => Promise<T>): Promise<T> {
    const { imapHost: host, imapPort: port, email: user, password: pass } = this.login;
    const imap = new ImapFlow({ host, port, secure: !this.plain, auth: { user, pass }, logger: false, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: 60_000 });
    // Without a listener, a dropped connection would stop the engine.
    imap.on("error", () => {});
    try {
      await imap.connect();
      // Read-only: looking at mail must not mark it as read.
      const lock = await imap.getMailboxLock("INBOX", { readOnly: true });
      try {
        return await use(imap);
      } finally {
        lock.release();
      }
    } catch (err) {
      throw explain(err, this.login, host);
    } finally {
      await imap.logout().catch(() => imap.close());
    }
  }

  /** Newest first. */
  list(search: MailSearch): Promise<MailSummary[]> {
    return this.inbox(async (imap) => {
      const query: SearchObject = {
        ...(search.unread ? { seen: false } : {}),
        ...(search.from ? { from: search.from } : {}),
        ...(search.text ? { text: search.text } : {}),
        ...(search.days ? { since: new Date(Date.now() - search.days * 86_400_000) } : {}),
      };
      const found = (await imap.search(Object.keys(query).length ? query : { all: true }, { uid: true })) || [];
      const uids = found.sort((a, b) => b - a).slice(0, search.limit);
      if (!uids.length) return [];
      const out: MailSummary[] = [];
      for await (const m of imap.fetch(uids.join(","), { uid: true, envelope: true, flags: true }, { uid: true })) {
        out.push({ uid: m.uid, from: person(m.envelope?.from?.[0]), subject: m.envelope?.subject ?? "(no subject)", date: iso(m.envelope?.date), unread: !m.flags?.has("\\Seen") });
      }
      return out.sort((a, b) => b.uid - a.uid);
    });
  }

  read(uid: number): Promise<MailMessage> {
    return this.inbox(async (imap) => {
      const m = await imap.fetchOne(String(uid), { uid: true, envelope: true, flags: true, source: { maxLength: MAX_SOURCE_BYTES } }, { uid: true });
      if (!m || !m.source) throw new MailError(`There is no message ${uid} in the inbox.`);
      const mail = await PostalMime.parse(m.source);
      const text = mail.text?.trim() || htmlToText(mail.html ?? "");
      return {
        uid,
        from: person(m.envelope?.from?.[0]),
        to: (m.envelope?.to ?? []).map(person).join(", "),
        subject: m.envelope?.subject ?? "(no subject)",
        date: iso(m.envelope?.date),
        unread: !m.flags?.has("\\Seen"),
        text: text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n[The rest of this long message is not shown.]` : text,
        attachments: mail.attachments.map((a) => a.filename ?? a.mimeType),
        messageId: m.envelope?.messageId ?? null,
      };
    });
  }

  private transport() {
    const { smtpHost: host, smtpPort: port, email: user, password: pass } = this.login;
    return createTransport({
      host,
      port,
      secure: !this.plain && port === 465,
      // On other ports the connection starts plain; refuse to continue unless it becomes encrypted.
      requireTLS: !this.plain && port !== 465,
      auth: { user, pass },
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: 60_000,
      // Text only: nothing in a message may make the engine open a file or an address.
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  async send(mail: OutgoingMail): Promise<void> {
    const transport = this.transport();
    try {
      await transport.sendMail({
        from: { name: this.login.name, address: this.login.email },
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo, references: mail.inReplyTo } : {}),
      });
    } catch (err) {
      throw explain(err, this.login, this.login.smtpHost);
    } finally {
      transport.close();
    }
  }

  /** Signs in both ways without reading or sending anything. */
  async check(): Promise<void> {
    await this.inbox(async () => {});
    const transport = this.transport();
    try {
      await transport.verify();
    } catch (err) {
      throw explain(err, this.login, this.login.smtpHost);
    } finally {
      transport.close();
    }
  }
}

const iso = (d: Date | string | undefined) => (d ? new Date(d).toISOString() : "");
