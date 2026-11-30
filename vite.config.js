import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  publicDir: false,
  resolve: {
    alias: {
      "#platform/events": path.resolve(__dirname, "node_modules/teleproto/platform/events/browser.js"),
      "#platform/fs": path.resolve(__dirname, "node_modules/teleproto/platform/fs/browser.js"),
      "#platform/net": path.resolve(__dirname, "node_modules/teleproto/platform/net/browser.js"),
      "#platform/storage": path.resolve(__dirname, "node_modules/teleproto/platform/storage/browser.js"),
      "#platform/system": path.resolve(__dirname, "node_modules/teleproto/platform/system/browser.js"),
      "cifrante": path.resolve(__dirname, "node_modules/cifrante/dist/cifrante.cjs"),
    },
  },
  optimizeDeps: {
    include: [
      "teleproto",
      "teleproto/sessions",
      "teleproto/extensions/Logger",
      "qrcode",
      "buffer",
      "big-integer",
    ],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    commonjsOptions: {
      transformMixedEsModules: true,
    },
  },
});
