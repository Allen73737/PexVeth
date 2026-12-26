import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema } from "@pexveth/api-contracts";
import { extractDocument } from "../services/documents/extract";
import { createTestContext, type TestContext } from "./helpers";

const zip = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([n, x]) => [n, strToU8(x)])));
const read = async (name: string, data: Uint8Array, max = 100_000) => (await extractDocument(name, data, max)).text;

/** A small but complete PDF, one string per page. */
export function makePdf(pages: string[]): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages.flatMap((t, i) => {
      const stream = `BT /F1 12 Tf 72 720 Td (${t}) Tj ET`;
      return [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
    }),
  ];
  let out = "%PDF-1.4\n";
  const at = objects.map((o, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return start;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

const docx = zip({
  "word/document.xml": `<w:document><w:body><w:p><w:r><w:t>Terms &amp; conditions</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Pay in </w:t></w:r><w:r><w:t>30 days</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Price</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`,
});

describe("reading documents", () => {
  it("reads PDFs page by page, and says when the end was left out", async () => {
    const pdf = makePdf(["First page about otters", "Second page about herons"]);
    expect(await read("a.pdf", pdf)).toBe("[Page 1]\nFirst page about otters\n\n[Page 2]\nSecond page about herons");
    expect(await extractDocument("a.pdf", pdf, 10)).toMatchObject({ truncated: true });
    await expect(read("scan.pdf", makePdf([""]))).rejects.toThrow(/probably a scan/);
    await expect(read("broken.pdf", Buffer.from("not a pdf"))).rejects.toThrow(/couldn't be read/);
  });

  it("reads Word text and tables", async () => {
    expect(await read("a.docx", docx)).toBe("Terms & conditions\nPay in 30 days\nItem\tPrice");
  });

  it("reads every Excel sheet by name, with shared text, gaps, dates and formulas' results", async () => {
    const xlsx = zip({
      "xl/workbook.xml": `<workbook><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/><sheet name="Empty" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>`,
      "xl/sharedStrings.xml": `<sst><si><t>Region</t></si><si><r><t>No</t></r><r><t>rth</t></r></si></sst>`,
      "xl/styles.xml": `<styleSheet><numFmts><numFmt numFmtId="170" formatCode="yyyy\\-mm"/><numFmt numFmtId="171" formatCode="0 &quot;days&quot;"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="171"/></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
        <row r="2"><c r="A2" s="1"><v>45658</v></c><c r="B2" s="2"><v>45658.5</v></c><c r="C2" s="3"><v>7</v></c><c r="D2"><f>1+1</f><v>2</v></c><c r="E2" t="b"><v>1</v></c></row></sheetData></worksheet>`,
      "xl/worksheets/sheet2.xml": `<worksheet><sheetData/></worksheet>`,
    });
    expect(await read("a.xlsx", xlsx)).toBe("[Sheet: Sales]\nRegion\t\tNorth\n2025-01-01\t2025-01-01 12:00\t7\t2\tTRUE");
  });

  it("reads slides in order with their notes, OpenDocument text, and books in reading order", async () => {
    const slide = (t: string) => `<p:sld><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:sld>`;
    const pptx = zip({
      "ppt/slides/slide10.xml": slide("Ten"),
      "ppt/slides/slide2.xml": slide("Two"),
      "ppt/slides/_rels/slide2.xml.rels": `<Relationship Id="r" Target="../notesSlides/notesSlide1.xml"/>`,
      "ppt/notesSlides/notesSlide1.xml": slide("Smile"),
    });
    expect(await read("a.pptx", pptx)).toBe("[Slide 2]\nTwo\nNotes: Smile\n\n[Slide 10]\nTen");
    const odt = zip({ "content.xml": `<office:document><style>no</style><office:body><text:h>Title</text:h><text:p>One<text:s text:c="2"/>two</text:p></office:body></office:document>` });
    expect(await read("a.odt", odt)).toBe("Title\nOne  two");
    const epub = zip({
      "META-INF/container.xml": `<container><rootfile full-path="OPS/book.opf"/></container>`,
      "OPS/book.opf": `<package><item id="b" href="two.xhtml"/><item id="a" href="one.xhtml"/><itemref idref="a"/><itemref idref="b"/></package>`,
      "OPS/one.xhtml": `<html><head><title>x</title></head><body><p>Chapter one</p></body></html>`,
      "OPS/two.xhtml": `<html><body><p>Chapter two</p><script>evil()</script></body></html>`,
    });
    expect(await read("a.epub", epub)).toBe("Chapter one\n\nChapter two");
  });

  it("refuses files that aren't what they say", async () => {
    await expect(read("a.docx", zip({ "other.xml": "<a/>" }))).rejects.toThrow(/couldn't be read/);
    await expect(read("a.docx", Buffer.from("plain"))).rejects.toThrow(/couldn't be read/);
    await expect(read("a.exe", docx)).rejects.toThrow(/not a kind of document/);
  });
});

describe("documents in the app", () => {
  const folder = mkdtempSync(join(tmpdir(), "pv-docs-"));
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestContext({ MCP_ENABLED: "true" });
  });
  afterAll(async () => {
    await ctx.close();
    rmSync(folder, { recursive: true, force: true });
  });

  it("extracts an upload and finds PDFs and Word files in a knowledge folder", async () => {
    const reg = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "d@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
    const headers = { authorization: `Bearer ${AuthResponseSchema.parse(reg.json()).tokens.accessToken}` };
    const post = (url: string, payload: object) => ctx.app.inject({ method: "POST", url, headers, payload });
    expect((await post("/v1/documents/extract", { name: "a.docx", data: Buffer.from(docx).toString("base64") })).json()).toEqual({ text: "Terms & conditions\nPay in 30 days\nItem\tPrice", truncated: false });
    expect((await post("/v1/documents/extract", { name: "a.docx", data: "%%%" })).statusCode).toBe(400);

    writeFileSync(join(folder, "contract.docx"), docx);
    writeFileSync(join(folder, "birds.pdf"), makePdf(["All about herons"]));
    writeFileSync(join(folder, "locked.pdf"), "damaged");
    const { folder: f } = (await post("/v1/knowledge/folders", { path: folder, embeddingModel: null, cloudConsent: false })).json();
    for (let i = 0; i < 100; i++) {
      const list = (await ctx.app.inject({ method: "GET", url: "/v1/knowledge/folders", headers })).json().folders as { id: string; status: string; fileCount: number }[];
      const now = list.find((x) => x.id === f.id)!;
      if (now.status !== "indexing") {
        expect(now).toMatchObject({ status: "ready", fileCount: 2 });
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    const hits = (await post("/v1/knowledge/search", { query: "herons", sources: ["folders"] })).json().hits;
    expect(hits).toHaveLength(1);
    expect(hits[0].ref.path).toBe("birds.pdf");
  });
});
