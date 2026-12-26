import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: "bid-lens",
    compatibilityDate: "2025-05-29",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/index.ts",
    triggers: [triggers.scheduled({ schedule: "0 0 * * *" })],
    env: {
      // Load .dev.vars locally without making existing remote secrets mandatory.
      ...(mode === "development"
        ? {
            OPEN_DATA_API_PROXY_URL: bindings.secret(),
            OPEN_DATA_X_API_KEY: bindings.secret(),
            ADMIN_PASSWORD: bindings.secret(),
          }
        : {}),
      DB: bindings.d1({
        name: "bid-lens",
        id: "376cdbc3-2667-4f46-93c9-dd9ad0ef40e5",
      }),
    },
  },
}));
