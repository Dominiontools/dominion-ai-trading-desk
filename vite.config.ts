import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {\n  const env = loadEnv(mode, process.cwd(), "");\n  return {
  plugins: [react()],
  server: { port: 5173 }
});
