import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  base: "./",
  // Résout @efficimo/plexus et @efficimo/constellation sur leurs sources : pas de build préalable.
  resolve: { conditions: ["@efficimo/source", ...defaultClientConditions] },
  build: {
    rollupOptions: {
      onwarn(warning, warn) {
        // zod place des `@__PURE__` où Rollup ne peut pas les lire : il les ignore, sans effet
        // sur le bundle. Seul ce cas est tu ; tout autre avertissement reste affiché.
        if (warning.code === "INVALID_ANNOTATION" && warning.id?.includes("/node_modules/zod/")) {
          return;
        }
        warn(warning);
      },
    },
  },
});
