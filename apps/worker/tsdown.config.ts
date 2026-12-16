import { defineConfig } from "tsdown"

export default defineConfig({
  format: ["esm"],
  entry: [
    // Single-process bundles: core consumers (`worker core`), and core plus
    // schedule and sequence workers (`worker standalone`, the image default).
    "src/core.ts",
    "src/standalone.ts",
    "src/chat/worker.ts",
    "src/integration/worker.ts",
    "src/ai-agent/worker.ts",
    "src/heavy/worker.ts",
    "src/media-normalize/worker.ts",
    "src/post-studio/worker.ts",
    "src/default/worker.ts",
    "src/trigger/worker.ts",
    "src/webhook/worker.ts",
    "src/sequence-scheduler/worker.ts",
    "src/sequence-scheduler/worker-producer.ts",
    "src/sequence-scheduler/worker-consumer.ts",
    "src/schedule/worker.ts",
    "src/events/worker.ts",
    "src/notification/worker.ts",
    "src/low/worker.ts",
    "src/marketing-message/worker.ts",
  ],
  // Inline NODE_ENV so the license dev key is dropped from the bundle.
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  dts: false,
  shims: true,
  deps: {
    skipNodeModulesBundle: false,
    // https://github.com/egoist/tsdown/issues/619
    alwaysBundle: [/(.*)/],
    // sharp is a native addon (libvips): it cannot be bundled, so the release
    // image installs it next to `dist` (see docker/Dockerfile).
    neverBundle: ["react", "sharp"],
  },
  clean: true,
  // target: 'node20',
  platform: "node",
  minify: false,
  unbundle: false,
  // splitting: false,
  sourcemap: true,
  treeshake: true,
})
