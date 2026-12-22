import { fileURLToPath } from "node:url";
import { siteBase } from "@mark1russell7/site-pages/vite";
import { defineConfig } from "vite";
import { milestonesFile } from "./milestones-file.ts";
import { themeFile } from "./theme-file.ts";

const page = (name: string): string => fileURLToPath(new URL(name, import.meta.url));

// The pages: the demo (index.html), the pages that the runtime on this computer serves (local.html, atlas.html and public-feed.html), and the three pages of the alert texts (texts/), for the toll-free verification of the texts.
// The key of the theme is the key that setupTheme of each page reads.
export default defineConfig({
  base: siteBase(),
  plugins: [themeFile("theme"), milestonesFile(new URL("../../docs/ROADMAP.md", import.meta.url))],
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        index: page("index.html"),
        local: page("local.html"),
        atlas: page("atlas.html"),
        publicFeed: page("public-feed.html"),
        privacy: page("texts/privacy/index.html"),
        terms: page("texts/terms/index.html"),
        optIn: page("texts/opt-in/index.html"),
      },
    },
  },
});
