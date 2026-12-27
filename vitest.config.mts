import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: { alias: { "@data": at("./data"), "@": at("./src") } },
  test: { testTimeout: 30_000, hookTimeout: 60_000 },
});
