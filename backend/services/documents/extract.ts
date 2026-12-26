import { posix } from "node:path";
import { unzipSync } from "fflate";
import { documentExtension } from "@pexveth/api-contracts";
import { AppError } from "../../core/errors";

/**
 * Reads the text of PDFs, Word, Excel, PowerPoint, OpenDocument and EPUB files (D-038). Only text is
 * taken: macros, scripts and links in a document are never run or followed.
 */

const MAX_UNPACKED_BYTES = 150 * 1024 * 1024;
const MAX_PAGES = 1_000;
const MAX_CELLS = 500_000;

export interface ExtractedDocument {
  text: string;
  truncated: boolean;
}

const bad = (message: string) => new AppError("validation_failed", message);

export async function extractDocument(name: string, data: Uint8Array, maxChars: number): Promise<ExtractedDocument> {
  const ext = documentExtension(name);
  if (!ext) throw bad(`${name} is not a kind of document PexVeth can read.`);
  let text: string;
  let more = false;
  try {
    if (ext === "pdf") ({ text, more } = await readPdf(data, maxChars));
    else {
      const zip = unpack(data);
      text = ext === "docx" ? readDocx(zip) : ext === "xlsx" ? readXlsx(zip) : ext === "pptx" ? readPptx(zip) : ext === "epub" ? readEpub(zip) : readOpenDocument(zip);
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    if ((err as { name?: string }).name === "PasswordException") throw bad(`${name} is protected with a password. Save a copy without it first.`);
    throw bad(`${name} couldn't be read. It may be damaged, protected with a password, or not really a .${ext} file.`);
  }
  // Postgres text can't hold NUL, and long runs of blank lines only waste a model's context.
  text = text.replaceAll("\0", "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw bad(ext === "pdf" ? `${name} has no text in it. It is probably a scan; attach a picture of the page instead.` : `${name} has no text in it.`);
  return text.length > maxChars ? { text: text.slice(0, maxChars), truncated: true } : { text, truncated: more };
}

// ---- PDF ----

async function readPdf(data: Uint8Array, maxChars: number): Promise<{ text: string; more: boolean }> {
  // Loaded only when needed: it is large, and most sessions never open a PDF.
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(data));
  try {
    const parts: string[] = [];
    let size = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      if (size > maxChars || n > MAX_PAGES) return { text: parts.join("\n\n"), more: true };
      const page = await pdf.getPage(n);
      const { items } = await page.getTextContent();
      let line = "";
      for (const item of items) if ("str" in item) line += item.str + (item.hasEOL ? "\n" : "");
      page.cleanup();
      if (line.trim()) parts.push(pdf.numPages > 1 ? `[Page ${n}]\n${line.trim()}` : line.trim());
      size += line.length;
    }
    return { text: parts.join("\n\n"), more: false };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

// ---- Zip-based formats ----

type Zip = Map<string, Uint8Array>;

/** Only the parts that hold text are unpacked, and never more than a fixed amount in total. */
function unpack(data: Uint8Array): Zip {
  let total = 0;
  const files = unzipSync(data, {
    filter: (f) => {
      if (!/\.(xml|rels|x?html?|opf)$/i.test(f.name)) return false;
      total += f.originalSize;
      if (total > MAX_UNPACKED_BYTES) throw bad("That document is too large once unpacked.");
      return true;
    },
  });
  return new Map(Object.entries(files));
}

const decoder = new TextDecoder();
const part = (zip: Zip, name: string): string | null => {
  const bytes = zip.get(name);
  return bytes ? decoder.decode(bytes) : null;
};
const required = (zip: Zip, name: string): string => {
  const xml = part(zip, name);
  if (xml === null) throw new Error(`missing ${name}`);
  return xml;
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (!e.startsWith("#")) return ENTITIES[e] ?? all;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
const attr = (tag: string, name: string) => {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]!) : null;
};
/** File names with a number in them, in counting order: slide2 before slide10. */
const numbered = (zip: Zip, pattern: RegExp) =>
  [...zip.keys()]
    .map((name) => ({ name, n: Number(pattern.exec(name)?.[1] ?? NaN) }))
    .filter((f) => !Number.isNaN(f.n))
    .sort((a, b) => a.n - b.n);

/** Walks XML once, calling back for each tag and each piece of text between tags. */
function walk(xml: string, onTag: (name: string, close: boolean, raw: string) => void, onText: (text: string) => void): void {
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([^\s/>]+)([^>]*)>|([^<]+)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    if (m[1] !== undefined) onText(m[1]);
    else if (m[5] !== undefined) onText(decode(m[5]));
    else if (m[3]) onTag(m[3], m[2] === "/", m[4] ?? "");
  }
}

/** WordprocessingML and DrawingML share the shape: paragraphs of runs, with tables around them. */
function readOoxmlText(xml: string, ns: "w" | "a"): string {
  let out = "";
  let inText = false;
  let cells = 0;
  walk(
    xml,
    (name, close, raw) => {
      if (name === `${ns}:t`) inText = !close && !raw.endsWith("/");
      else if (name === `${ns}:tab` && !close) out += "\t";
      else if ((name === `${ns}:br` || name === "w:cr") && !close) out += "\n";
      else if (name === `${ns}:p` && (close || raw.endsWith("/"))) out += cells ? " " : "\n";
      else if (name === `${ns}:tc`) {
        cells += close ? -1 : 1;
        if (close) out = `${out.trimEnd()}\t`;
      } else if (name === `${ns}:tr` && close) out = `${out.trimEnd()}\n`;
    },
    (text) => {
      if (inText) out += text;
    },
  );
  return out;
}

function readDocx(zip: Zip): string {
  const extra = ["word/footnotes.xml", "word/endnotes.xml", "word/comments.xml"].map((n) => part(zip, n)).filter((x): x is string => x !== null);
  return [required(zip, "word/document.xml"), ...extra].map((xml) => readOoxmlText(xml, "w").trim()).filter(Boolean).join("\n\n");
}

function readPptx(zip: Zip): string {
  const slides = numbered(zip, /^ppt\/slides\/slide(\d+)\.xml$/);
  if (!slides.length) throw new Error("no slides");
  return slides
    .map(({ name, n }) => {
      const notesPath = /Target="([^"]*notesSlide\d+\.xml)"/.exec(part(zip, `ppt/slides/_rels/slide${n}.xml.rels`) ?? "")?.[1];
      const notes = notesPath ? part(zip, posix.join("ppt/slides", notesPath)) : null;
      const said = notes ? readOoxmlText(notes, "a").trim() : "";
      return `[Slide ${n}]\n${readOoxmlText(required(zip, name), "a").trim()}${said ? `\nNotes: ${said}` : ""}`;
    })
    .join("\n\n");
}

// ---- Excel ----

const BUILT_IN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/** Which cell styles show a number as a date: Excel stores dates as plain day counts. */
function dateStyles(xml: string | null): Set<number> {
  const out = new Set<number>();
  if (!xml) return out;
  const custom = new Set<number>();
  for (const m of xml.matchAll(/<numFmt\s([^>]*)>/g)) {
    // Colours, literals and escaped characters can contain date letters without meaning a date.
    const code = (attr(m[1]!, "formatCode") ?? "").replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
    if (/[dmyhs]/i.test(code)) custom.add(Number(attr(m[1]!, "numFmtId")));
  }
  const cellXfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? "";
  [...cellXfs.matchAll(/<xf\s([^>]*)>/g)].forEach((m, i) => {
    const id = Number(attr(m[1]!, "numFmtId"));
    if (BUILT_IN_DATES.has(id) || custom.has(id)) out.add(i);
  });
  return out;
}

function excelDate(serial: number, from1904: boolean): string {
  const ms = Math.round((serial - (from1904 ? 24107 : 25569)) * 86_400_000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const iso = d.toISOString();
  if (serial < 1) return iso.slice(11, 16);
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.slice(0, 16).replace("T", " ");
}

const column = (ref: string) => {
  let n = 0;
  for (const ch of /^[A-Z]+/.exec(ref)?.[0] ?? "") n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
};
const texts = (xml: string) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1]!)).join("");

function readXlsx(zip: Zip): string {
  const workbook = required(zip, "xl/workbook.xml");
  const rels = new Map([...(part(zip, "xl/_rels/workbook.xml.rels") ?? "").matchAll(/<Relationship\s([^>]*)>/g)].map((m) => [attr(m[1]!, "Id"), attr(m[1]!, "Target")]));
  const shared = [...(part(zip, "xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]!));
  const dates = dateStyles(part(zip, "xl/styles.xml"));
  const from1904 = /date1904="(1|true)"/.test(workbook);
  let budget = MAX_CELLS;
  const out: string[] = [];
  for (const m of workbook.matchAll(/<sheet\s([^>]*)>/g)) {
    const target = rels.get(attr(m[1]!, "r:id"));
    if (!target) continue;
    const xml = part(zip, target.startsWith("/") ? target.slice(1) : posix.join("xl", target));
    if (xml === null) continue;
    const rows: string[] = [];
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const c of row[1]!.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        if (--budget < 0) break;
        const type = attr(c[1]!, "t");
        const body = c[2] ?? "";
        const raw = decode(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "");
        let value = raw;
        if (type === "s") value = shared[Number(raw)] ?? "";
        else if (type === "inlineStr") value = texts(body);
        else if (type === "b") value = raw === "1" ? "TRUE" : "FALSE";
        else if (!type || type === "n") value = raw !== "" && dates.has(Number(attr(c[1]!, "s") ?? -1)) ? excelDate(Number(raw), from1904) : raw;
        const ref = attr(c[1]!, "r");
        // Empty cells aren't stored, so the letter says which column this is. 16,384 is Excel's own limit.
        const at = ref ? Math.min(column(ref), 16_383) : cells.length;
        while (cells.length < at) cells.push("");
        cells[at] = value.replace(/\s+/g, " ").trim();
      }
      if (cells.some(Boolean)) rows.push(cells.join("\t"));
    }
    if (rows.length) out.push(`[Sheet: ${attr(m[1]!, "name")}]\n${rows.join("\n")}`);
  }
  return out.join("\n\n");
}

// ---- OpenDocument and EPUB ----

function readOpenDocument(zip: Zip): string {
  let out = "";
  let cells = 0;
  let depth = 0; // Only what is inside the body is text; styles come before it.
  walk(
    required(zip, "content.xml"),
    (name, close, raw) => {
      const empty = raw.endsWith("/");
      if (name === "office:body") depth += close ? -1 : 1;
      else if ((name === "text:p" || name === "text:h") && (close || empty)) out += cells ? " " : "\n";
      else if (name === "text:tab") out += "\t";
      else if (name === "text:s") out += " ".repeat(Math.min(100, Number(attr(raw, "text:c") ?? 1)));
      else if (name === "text:line-break") out += "\n";
      else if (name === "table:table-cell") {
        if (!empty) cells += close ? -1 : 1;
        if (close || empty) out = `${out.replace(/ +$/, "")}\t`;
      } else if (name === "table:table-row" && close) out = `${out.trimEnd()}\n`;
      else if (name === "table:table" && !close) out += `\n[Sheet: ${attr(raw, "table:name") ?? ""}]\n`;
      else if (name === "draw:page" && !close) out += `\n[Slide: ${attr(raw, "draw:name") ?? ""}]\n`;
    },
    (text) => {
      if (depth > 0 && text.trim()) out += text;
    },
  );
  return out;
}

function readEpub(zip: Zip): string {
  const opfPath = /full-path="([^"]+)"/.exec(required(zip, "META-INF/container.xml"))?.[1];
  if (!opfPath) throw new Error("no package");
  const opf = required(zip, opfPath);
  const items = new Map([...opf.matchAll(/<item\s([^>]*)>/g)].map((m) => [attr(m[1]!, "id"), attr(m[1]!, "href")]));
  return [...opf.matchAll(/<itemref\s([^>]*)>/g)]
    .map((m) => {
      const href = items.get(attr(m[1]!, "idref"));
      const html = href ? part(zip, posix.join(posix.dirname(opfPath), decodeURIComponent(href))) : null;
      return html ? readHtml(html).trim() : "";
    })
    .filter(Boolean)
    .join("\n\n");
}

const BLOCK = /^(p|div|br|li|h[1-6]|tr|section|article|blockquote|pre|title)$/i;
function readHtml(html: string): string {
  let out = "";
  let skip = 0;
  walk(
    html,
    (name, close, raw) => {
      if (/^(script|style|head)$/i.test(name) && !raw.endsWith("/")) skip += close ? -1 : 1;
      else if (BLOCK.test(name) && !out.endsWith("\n")) out += "\n";
    },
    (text) => {
      if (skip <= 0) out += text.replace(/\s+/g, " ");
    },
  );
  return out;
}
