import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig(({ mode }) => {
  // The dashboard server reads DASHBOARD_PORT from the repository's .env; the dev proxy must target the same port.
  const env = { ...loadEnv(mode, repositoryRoot, ""), ...process.env };
  const serverPort = env.DASHBOARD_PORT || "4300";
  return {
    root: fileURLToPath(new URL("web", import.meta.url)),
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@": fileURLToPath(new URL("web/src", import.meta.url)) } },
    build: { outDir: fileURLToPath(new URL("dist", import.meta.url)), emptyOutDir: true },
    server: {
      host: "127.0.0.1",
      port: 4301,
      strictPort: true,
      // changeOrigin rewrites Host to the server's own: the server refuses any other Host.
      proxy: { "/api": { target: `http://127.0.0.1:${serverPort}`, changeOrigin: true } },
    },
  };
});
