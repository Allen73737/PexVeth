/** TEST-ONLY mail server: just enough IMAP and SMTP for one mailbox, without encryption. */
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";

export interface FakeMail {
  imapPort: number;
  smtpPort: number;
  /** Messages accepted by SMTP, as sent. */
  sent: { from: string; to: string[]; data: string }[];
  /** Every IMAP command, without its tag. */
  commands: string[];
  close(): Promise<void>;
}

const USER = "ada@example.com";
const PASSWORD = "app-password";
export const MAILS = [
  { uid: 7, seen: true, from: ["Bob", "bob", "example.com"], subject: "Old news", id: "<old@example.com>", body: "Subject: Old news\r\n\r\nhello" },
  {
    uid: 9, seen: false, from: ["Cy", "cy", "example.com"], subject: "Lunch?", id: "<lunch@example.com>",
    body: 'Subject: Lunch?\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Are you free at <b>one</b>?</p><script>bad()</script>\r\n--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename="menu.pdf"\r\n\r\nPDF\r\n--b--\r\n',
  },
] as const;

const q = (s: string) => `"${s}"`;
const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
function lines(socket: Socket, each: (line: string) => void): void {
  let buffer = "";
  socket.setEncoding("utf8").on("error", () => {});
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (let i; (i = buffer.indexOf("\r\n")) >= 0; ) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      each(line);
    }
  });
}

export async function startFakeMail(): Promise<FakeMail> {
  const sent: FakeMail["sent"] = [];
  const commands: string[] = [];

  const imap = createServer((socket) => {
    const send = (text: string) => socket.write(`${text}\r\n`);
    send("* OK [CAPABILITY IMAP4rev1] ready");
    lines(socket, (line) => {
      const [tag, ...rest] = line.split(" ");
      const command = rest.join(" ");
      commands.push(command.replace(PASSWORD, "***"));
      const ok = () => send(`${tag} OK done`);
      if (/^CAPABILITY/i.test(command)) send("* CAPABILITY IMAP4rev1");
      else if (/^LOGIN/i.test(command)) {
        if (!command.includes(USER) || !command.includes(PASSWORD)) return send(`${tag} NO [AUTHENTICATIONFAILED] bad password ${PASSWORD}`);
      } else if (/^LIST/i.test(command)) send('* LIST (\\HasNoChildren) "/" INBOX');
      else if (/^(EXAMINE|SELECT)/i.test(command)) {
        send(`* ${MAILS.length} EXISTS`);
        send("* FLAGS (\\Seen)");
        send("* OK [UIDVALIDITY 1] ok");
        send("* OK [UIDNEXT 10] ok");
        return send(`${tag} OK [READ-ONLY] done`);
      } else if (/^UID SEARCH/i.test(command)) {
        send(`* SEARCH ${MAILS.filter((m) => !(/UNSEEN/i.test(command) && m.seen)).map((m) => m.uid).join(" ")}`);
      } else if (/^UID FETCH/i.test(command)) {
        const wanted = command.split(" ")[2]!.split(",").map(Number);
        for (const [i, m] of MAILS.entries()) {
          if (!wanted.includes(m.uid)) continue;
          const who = `((${q(m.from[0])} NIL ${q(m.from[1])} ${q(m.from[2])}))`;
          const me = '((NIL NIL "ada" "example.com"))';
          const envelope = `ENVELOPE ("Sat, 19 Dec 2026 10:00:00 +0000" ${q(m.subject)} ${who} ${who} ${who} ${me} NIL NIL NIL ${q(m.id)})`;
          const source = /BODY/i.test(command) ? ` BODY[]<0> {${Buffer.byteLength(m.body)}}\r\n${m.body}` : "";
          send(`* ${i + 1} FETCH (UID ${m.uid} FLAGS (${m.seen ? "\\Seen" : ""}) ${envelope}${source})`);
        }
      } else if (/^LOGOUT/i.test(command)) {
        send("* BYE");
        ok();
        return socket.end();
      }
      ok();
    });
  });

  const smtp = createServer((socket) => {
    const send = (text: string) => socket.write(`${text}\r\n`);
    let mail = { from: "", to: [] as string[], data: "" };
    let reading = false;
    send("220 ready");
    lines(socket, (line) => {
      if (reading) {
        if (line !== ".") return void (mail.data += `${line}\n`);
        reading = false;
        sent.push(mail);
        mail = { from: "", to: [], data: "" };
        return void send("250 queued");
      }
      if (/^(EHLO|HELO)/i.test(line)) {
        send("250-hello");
        send("250 AUTH PLAIN");
      } else if (/^AUTH PLAIN/i.test(line)) {
        const [, user, pass] = Buffer.from(line.split(" ")[2] ?? "", "base64").toString().split("\0");
        send(user === USER && pass === PASSWORD ? "235 ok" : "535 bad credentials");
      } else if (/^MAIL FROM/i.test(line)) {
        mail.from = /<(.*?)>/.exec(line)![1]!;
        send("250 ok");
      } else if (/^RCPT TO/i.test(line)) {
        const to = /<(.*?)>/.exec(line)![1]!;
        if (to.startsWith("nobody@")) return void send("550 no such user");
        mail.to.push(to);
        send("250 ok");
      } else if (/^DATA/i.test(line)) {
        reading = true;
        send("354 go");
      } else if (/^QUIT/i.test(line)) {
        send("221 bye");
        socket.end();
      } else send("250 ok");
    });
  });

  const [imapPort, smtpPort] = [await listen(imap), await listen(smtp)];
  const stop = (s: Server) => new Promise<void>((resolve) => s.close(() => resolve()));
  return { imapPort, smtpPort, sent, commands, close: async () => void (await Promise.all([stop(imap), stop(smtp)])) };
}
