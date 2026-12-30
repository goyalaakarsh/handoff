import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1426,
    strictPort: true,
  },
  build: {
    target: "esnext",
    minify: "esbuild",
    cssMinify: true,
    sourcemap: false,
    reportCompressedSize: false,
    rollupOptions: {
      output: {
        manualChunks: {
          "react-vendor": ["react", "react-dom"],
          "xterm-vendor": ["@xterm/xterm", "@xterm/addon-fit", "@xterm/addon-web-links"],
          "codemirror-vendor": [
            "@codemirror/state",
            "@codemirror/view",
            "@codemirror/commands",
            "@codemirror/language",
            "@codemirror/search",
            "@codemirror/autocomplete",
            "@lezer/highlight",
          ],
          "office-vendor": ["docx-preview", "xlsx", "jszip"],
          "pdfjs-vendor": ["pdfjs-dist"],
          icons: ["lucide-react"],
        },
      },
    },
  },
});
