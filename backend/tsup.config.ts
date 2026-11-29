import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["server.ts"],
  format: ["esm"],
  platform: "node",
  target: "node22",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  // Bundle internal workspace packages (they ship TS source, D-004); keep npm deps external.
  noExternal: [/^@pexveth\//],
});
