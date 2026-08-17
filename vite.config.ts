import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  worker: {
    format: "es",
  },
  server: {
    host: "0.0.0.0",
    port: 4173,
  },
  test: {
    setupFiles: "./src/test/setup.ts",
  },
});
