import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(
        new URL("./src/test/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    include: ["src/**/*.test.ts", "front/**/*.test.mjs"],
    // Les essais du mot de passe enchaînent des calculs lents exprès (scrypt) : cinq secondes ne
    // suffisaient pas sur une machine chargée (vu le 2026-12-24). Le temps n'est pas ce qu'ils jugent.
    testTimeout: 30_000,
  },
});
