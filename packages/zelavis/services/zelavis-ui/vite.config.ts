import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { fuzorPlugin } from "fuzor/vite";
import { clientRoutes, routeTree } from "./app/routes.ts";
const runtime = process.env.ZELAVIS_DEV_SERVER ?? "http://127.0.0.1:3000";
// A build is compiled against a placeholder root that the frontend adapter replaces with the Platform's `rootPath`
// (src/mount-rewrite.ts); the dev server has no adapter in front of it, so it mounts at `/zelavis` (ZELAVIS_UI_BASE_PATH).
const mount = process.env.ZELAVIS_UI_BASE_PATH ? process.env.ZELAVIS_UI_BASE_PATH.replace(/\/+$/, "") : "/__zelavis__";
const sidebarIconModule = "virtual:zelavis-sidebar-icons";
const hasFuzorIcons = existsSync(new URL("./node_modules/fuzor/dist/ui/components/icon/index.js", import.meta.url));
export default defineConfig(({ isSsrBuild }) => ({
  base: `${mount}/`,
  // The client carries the placeholder, which the adapter replaces as it serves. The server entry is loaded by the
  // adapter, which knows the real mount and shares it as `globalThis.__zelavisUiMount` before the first import.
  define: { __ZELAVIS_ROOT__: isSsrBuild ? "globalThis.__zelavisUiMount" : JSON.stringify(mount) },
  plugins: [{
    name: "zelavis-sidebar-icons",
    resolveId(id) { if (id === sidebarIconModule) return `\0${id}`; },
    load(id) {
      if (id !== `\0${sidebarIconModule}`) return;
      // The pinned release predates the icon element. Both builds use the same artwork.
      if (!hasFuzorIcons) return "export const sidebarIcons = (document, provider) => name => provider(name, document);";
      return `
        import { createIconRegistry } from "fuzor/ui/core";
        import { registerIcon } from "fuzor/ui/components/icon";
        export function sidebarIcons(document, provider) {
          const registry = createIconRegistry({ zelavis: provider });
          registerIcon();
          return name => {
            const icon = document.createElement("fuzor-icon");
            icon.registry = registry;
            icon.setAttribute("name", "zelavis:" + name);
            return icon;
          };
        }
      `;
    },
  }, fuzorPlugin({
    clientRoutes, routeTree,
    // The Platform provides `effect` to the services it loads; Fuzor's server runtime is bundled into the entry so
    // the shipped dashboard needs nothing installed beside it.
    serverExternal: ["effect"],
    prefetch: "intent"
  })],
  // The dashboard targets current browsers. Vite's default list (down to safari14) asks esbuild to downlevel
  // destructuring, which the esbuild a clean install resolves refuses to do.
  // The dev server pre-bundles dependencies through its own esbuild pass, which has the same default to override.
  build: { target: "es2022" },
  optimizeDeps: { esbuildOptions: { target: "es2022" } },
  esbuild: { jsx: "automatic" },
  resolve: { dedupe: ["effect", "react", "react-dom"] },
  server: {
    host: "127.0.0.1",
    fs: { allow: ["../../../../../fuzor", "../../../.."] },
    proxy: { [`${mount}/api`]: { target: runtime, changeOrigin: true, configure(proxy) {
      proxy.on("proxyReq", (request) => request.setHeader("origin", new URL(runtime).origin));
    } } }
  }
}));
