import { defaultClientConditions, defineConfig, mergeConfig } from "vite";
import appConfig from "../vite.config.ts";

// Browser regression tests read workspace packages from src/, so an unbuilt checkout can run them.
export default defineConfig(async (env) =>
  mergeConfig(await appConfig(env), {
    // Its own cache: sharing one would make the dev server re-optimize after every test run.
    cacheDir: "node_modules/.vite-browser-fixture",
    resolve: { conditions: ["@kenkaiiii/source", ...defaultClientConditions] },
  }),
);
