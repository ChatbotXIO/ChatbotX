import { defineConfig } from "tsdown"

export default defineConfig({
  format: ["cjs", "esm"],
  entry: ["src/index.ts"],
  // Inline NODE_ENV so the license dev key is dropped from the bundle.
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  dts: true,
  shims: true,
  deps: {
    skipNodeModulesBundle: false,
    // https://github.com/egoist/tsdown/issues/619
    alwaysBundle: [/(.*)/],
  },
  clean: true,
  // target: 'node20',
  platform: "node",
  minify: true,
  unbundle: false,
  // splitting: false,
  // external: ["react"],
  // esbuildOptions(options) {
  //   options.jsx = "automatic"
  // },
  sourcemap: false,
  treeshake: true,
})
