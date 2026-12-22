import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg"],
      workbox: {
        // Fonte de tema só baixa quando a pessoa escolhe o tema: fica fora do
        // precache e é guardada no primeiro uso, para valer sem rede.
        globIgnores: ["**/assets/theme-*"],
        runtimeCaching: [
          {
            urlPattern: /\/assets\/(theme-[^/]+\.css|[^/]+\.woff2)$/,
            handler: "CacheFirst",
            options: {
              cacheName: "fonts",
              expiration: { maxEntries: 60 },
            },
          },
        ],
      },
      manifest: {
        name: "Nico",
        short_name: "Nico",
        description: "Gastos do jeito que vierem, faturas e divisão da casa.",
        lang: "pt-BR",
        start_url: "/",
        display: "standalone",
        background_color: "#13110E",
        theme_color: "#13110E",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  server: {
    proxy: {
      "/api": "http://localhost:8000",
    },
  },
  preview: {
    proxy: {
      "/api": `http://localhost:${process.env.E2E_API_PORT ?? "8000"}`,
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/setupTests.ts"],
  },
});
