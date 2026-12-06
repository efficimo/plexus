import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  base: "./",
  // Résout @efficimo/plexus et @efficimo/constellation sur leurs sources : pas de build préalable.
  resolve: {
    conditions: ["@efficimo/source", ...defaultClientConditions],
    // constellation, résolu sur ses sources, trouverait sa propre copie de React (celle de son
    // développement) : deux React dans le bundle, et ses hooks échouent.
    dedupe: ["react", "react-dom"],
  },
});
