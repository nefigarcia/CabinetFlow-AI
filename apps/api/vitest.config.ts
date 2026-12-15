import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Unit / service tests for the API. No database and no network: services
// run against the in-memory AccountStore in src/test/harness.ts, and the
// email provider + Google verifier are fakes.

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\//, replacement: r("./src/") },
      { find: /^@woodcraft\/shared$/, replacement: r("../../packages/shared/src/index.ts") },
    ],
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    setupFiles: ["./src/test/setup.ts"],
    reporters: "default",
  },
});
