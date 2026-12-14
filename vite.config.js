import { defineConfig } from "vite";

const isolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  server: {
    port: 5173,
    headers: isolationHeaders,
    proxy: {
      "/relay": "http://127.0.0.1:8000",
      "/api": "http://127.0.0.1:8000",
      "/rpc": "http://127.0.0.1:8000",
    },
  },
  preview: {
    port: 4173,
    headers: isolationHeaders,
  },
  optimizeDeps: {
    exclude: ["@nervosnetwork/fiber-js"],
  },
  worker: {
    format: "es",
  },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
  },
});
