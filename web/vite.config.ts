import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// The console imports the server's rules, workflow and audit code directly (@core), so the
// demo runs the same code in the browser that the API runs on the server.
export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: { alias: { "@core": fileURLToPath(new URL("../server/src", import.meta.url)) }, dedupe: ["@opentelemetry/api"] },
  server: { fs: { allow: [".."] }, proxy: { "/v1": "http://localhost:8080" } },
});
