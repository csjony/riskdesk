import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@core": fileURLToPath(new URL("../server/src", import.meta.url)) }, dedupe: ["@opentelemetry/api"] },
  test: { include: ["test/**/*.test.tsx"] },
});
