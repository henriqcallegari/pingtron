import { defineConfig } from "vite";

// In dev, the SPA runs on Vite (:5173) and API calls are proxied to the
// local Worker (`npm run dev:worker`, :8787). In prod both are one Worker.
export default defineConfig({
  server: {
    proxy: {
      "/api": "http://localhost:8787",
      "/heartbeat": "http://localhost:8787",
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
