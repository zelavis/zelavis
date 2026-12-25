import { defineConfig } from "vite";
import { fuzorPlugin } from "fuzor/vite";

export default defineConfig({
  plugins: [fuzorPlugin()],
  // Match packages/zelavis/services/zelavis-ui: Vite's default target list asks
  // esbuild to downlevel destructuring, which the workspace esbuild override refuses.
  build: { target: "es2022" },
  optimizeDeps: { esbuildOptions: { target: "es2022" } }
});
