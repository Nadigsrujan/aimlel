import { defineConfig } from "vite";
export default defineConfig({
  server: { proxy: { "/api": "http://127.0.0.1:8080" } },
  build: {
    // three-core is the three.js library on its own (~690 kB minified). It is
    // loaded lazily, only when a 3D view opens (see src/components/Lazy3D.jsx).
    chunkSizeWarningLimit: 750,
    rollupOptions: {
      output: {
        manualChunks: {
          "three-core": ["three"],
          "three-react": ["@react-three/fiber", "@react-three/drei"],
          "graph-engine": ["@xyflow/react"],
        },
      },
    },
  },
});
