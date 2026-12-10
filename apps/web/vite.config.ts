import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // Host не подменяем: сервер сверяет его с Origin.
  server: {
    port: 5199,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:8787", changeOrigin: false } },
  },
  build: { target: "es2022", sourcemap: false },
});
