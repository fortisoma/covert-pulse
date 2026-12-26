import { defineConfig } from "vite";

export default defineConfig({
  // GitHub Pages serves this project below /covert-pulse/.
  // Local development and CI tests retain the root path.
  base: process.env.GITHUB_PAGES === "true" ? "/covert-pulse/" : "/"
});
