// Tests run in Node, but this app's TypeScript config has no Node types (the UI never touches the
// filesystem). Declare only what tests use to read design tokens from disk.
declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string;
}
