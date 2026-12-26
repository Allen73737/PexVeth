/** Turns what a model wrote into a page for the isolated preview. Nothing of it runs in PexVeth itself. */

export type PreviewKind = "html" | "svg" | "react" | "mermaid" | "markdown";
export function previewKind(lang: string): PreviewKind | null {
  const l = lang.trim().toLowerCase();
  if (l === "html" || l === "htm") return "html";
  if (l === "jsx" || l === "tsx" || l === "react") return "react";
  if (l === "md" || l === "markdown") return "markdown";
  return l === "svg" || l === "mermaid" ? l : null;
}

/** Tells PexVeth about errors, blocked addresses and the page's height. */
const REPORT = `<script>(() => {
  const say = (m) => parent.postMessage(m, "*");
  addEventListener("error", (e) => e.message && say({ preview: "error", message: String(e.message) }));
  addEventListener("unhandledrejection", (e) => say({ preview: "error", message: String((e.reason && e.reason.message) || e.reason) }));
  addEventListener("securitypolicyviolation", (e) => say({ preview: "blocked", address: String(e.blockedURI) }));
  addEventListener("load", () => new ResizeObserver(() => say({ preview: "height", height: document.documentElement.offsetHeight })).observe(document.documentElement));
})();</script>`;

/** Inside a script element, only this would end it early. */
const inScript = (code: string) => code.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
const page = (body: string, style = "") => `<!doctype html><html><head><meta charset="utf-8">${REPORT}<style>${style}</style></head><body>${body}</body></html>`;
const CENTERED = "body{margin:0;padding:16px;background:#121412;color:#f5f5f0;font-family:system-ui,sans-serif}svg{display:block;margin:0 auto;max-width:100%;height:auto}";

export async function previewPage(kind: Exclude<PreviewKind, "markdown">, code: string): Promise<string> {
  if (kind === "svg") return page(code, CENTERED);
  if (kind === "mermaid") {
    const { default: mermaid } = await import("mermaid/dist/mermaid.min.js?raw");
    return page(
      `<div id="out"></div><script>${inScript(mermaid)}</script><script>
mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables: { darkMode: true, background: "#121412", primaryColor: "#1f241d", primaryTextColor: "#f5f5f0", primaryBorderColor: "#c5f36b", lineColor: "#a4a9a2", secondaryColor: "#2a2f27", tertiaryColor: "#1a1d1a" }, suppressErrorRendering: true });
mermaid.render("diagram", ${inScript(JSON.stringify(code))}).then((r) => { document.getElementById("out").innerHTML = r.svg; });</script>`,
      CENTERED,
    );
  }
  if (kind === "react") return reactPage(code);
  // Reports go in front of everything else, but after the doctype, which must stay first.
  const doctype = /^\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i.exec(code)?.[0];
  return doctype ? doctype + REPORT + code.slice(doctype.length) : `<!doctype html>${REPORT}${code}`;
}

async function reactPage(code: string): Promise<string> {
  const [{ transform }, react, dom, client, scheduler] = await Promise.all([
    import("sucrase"),
    import("../../../node_modules/react/cjs/react.production.js?raw"),
    import("../../../node_modules/react-dom/cjs/react-dom.production.js?raw"),
    import("../../../node_modules/react-dom/cjs/react-dom-client.production.js?raw"),
    import("../../../node_modules/scheduler/cjs/scheduler.production.js?raw"),
  ]);
  const compiled = transform(code, { transforms: ["typescript", "jsx", "imports"], production: true }).code;
  const modules = { react: react.default, "react-dom": dom.default, "react-dom/client": client.default, scheduler: scheduler.default };
  const define = Object.entries(modules).map(([name, source]) => `${JSON.stringify(name)}: function (module, exports, require) {${source}\n}`);
  return page(
    `<div id="root"></div><script>
var modules = {${inScript(define.join(","))}}, loaded = {};
function require(name) {
  if (loaded[name]) return loaded[name].exports;
  if (!modules[name]) throw new Error("“" + name + "” isn't available in previews. Only React is.");
  var module = (loaded[name] = { exports: {} });
  modules[name](module, module.exports, require);
  return module.exports;
}
var React = require("react");</script><script>
(function () {
  var module = { exports: {} }, exports = module.exports;
${inScript(compiled)}
;var Shown = module.exports.default || (typeof App !== "undefined" ? App : Object.values(module.exports).find(function (x) { return typeof x === "function"; }));
if (!Shown) throw new Error("There is no component to show. Export one as default.");
require("react-dom/client").createRoot(document.getElementById("root")).render(React.createElement(Shown));
})();</script>`,
    "body{margin:0;padding:16px;background:#fff;color:#111;font-family:system-ui,sans-serif}",
  );
}
