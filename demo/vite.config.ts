import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  base: "./",
  // Résout @efficimo/plexus et @efficimo/constellation sur leurs sources : pas de build préalable.
  resolve: { conditions: ["@efficimo/source", ...defaultClientConditions] },
});
