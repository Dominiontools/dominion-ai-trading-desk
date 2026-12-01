import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    plugins: [react()],
    define: {
      "process.env.NEXT_PUBLIC_CLOUD_BACKEND_URL": JSON.stringify(
        process.env.NEXT_PUBLIC_CLOUD_BACKEND_URL || process.env.VITE_CLOUD_BACKEND_URL || env.NEXT_PUBLIC_CLOUD_BACKEND_URL || env.VITE_CLOUD_BACKEND_URL || ""
      )
    },
    server: { port: 5173 }
  };
});
