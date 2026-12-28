import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("./web", import.meta.url));
const outDir = fileURLToPath(new URL("./public", import.meta.url));
const pkg = JSON.parse(fs.readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version?: string };

export default defineConfig({
  root,
  base: "./",
  define: {
    __KIVO_APP_VERSION__: JSON.stringify(pkg.version ?? "0.0.0"),
  },
  plugins: [react(), viteSingleFile()],
  build: {
    outDir,
    emptyOutDir: true,
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 4000,
  },
  server: {
    port: 4726,
  },
});
