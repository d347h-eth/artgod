import { defineConfig } from "vite";

export default defineConfig({
    base: "./",
    server: {
        host: "127.0.0.1",
        port: 42780,
        strictPort: true,
    },
    preview: {
        host: "127.0.0.1",
        port: 42781,
        strictPort: true,
    },
    build: {
        outDir: "dist",
        sourcemap: true,
        chunkSizeWarningLimit: 900,
        rollupOptions: {
            output: {
                manualChunks(id) {
                    if (id.includes("three")) return "three";
                    return undefined;
                },
            },
        },
    },
});
