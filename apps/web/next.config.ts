import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import withSerwistInit from "@serwist/next";
import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";

// SharedWorker startup needs the browser's HTTP cache on a cold offline open.
// Version the entire SDK asset directory, including nested worker entry points.
const powerSyncAssets = path.join(__dirname, "public/@powersync");
const powerSyncFiles = [
  ...readdirSync(powerSyncAssets).filter(name => name.endsWith(".js") && !/^worker-[a-f0-9]+\.js$/.test(name)),
  ...readdirSync(path.join(powerSyncAssets, "assets")).filter(name => name.endsWith(".wasm")).map(name => `assets/${name}`),
].sort();
const powerSyncHash = createHash("sha256");
for (const file of powerSyncFiles) powerSyncHash.update(file).update(readFileSync(path.join(powerSyncAssets, file)));
const powerSyncVersion = `v-${powerSyncHash.digest("hex").slice(0, 16)}`;
for (const file of powerSyncFiles) {
  const destination = path.join(powerSyncAssets, powerSyncVersion, file);
  mkdirSync(path.dirname(destination), { recursive: true });
  copyFileSync(path.join(powerSyncAssets, file), destination);
}

// The source viewer draws PDFs with PDF.js in the browser. Its worker, and the
// fonts, character maps and image decoders it fetches when a document needs
// them, are served from a folder named after the installed version.
const pdfjsRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
const pdfjsVersion = (JSON.parse(readFileSync(path.join(pdfjsRoot, "package.json"), "utf8")) as { version: string }).version;
const pdfjsAssets = path.join(__dirname, "public/pdfjs", pdfjsVersion);
if (!existsSync(path.join(pdfjsAssets, "pdf.worker.min.mjs"))) {
  mkdirSync(pdfjsAssets, { recursive: true });
  for (const folder of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    cpSync(path.join(pdfjsRoot, folder), path.join(pdfjsAssets, folder), { recursive: true });
  }
  // Last, so a copy that was cut short is made again.
  copyFileSync(path.join(pdfjsRoot, "build/pdf.worker.min.mjs"), path.join(pdfjsAssets, "pdf.worker.min.mjs"));
}

// The icon font is served from this site rather than a CDN: one less server
// to look up and connect to before the first paint, and the icons are there
// offline. Only the format every supported browser uses is kept, in a folder
// named after the installed version so it can be cached for good.
const remixiconRoot = path.dirname(require.resolve("remixicon/package.json"));
const remixiconVersion = (JSON.parse(readFileSync(path.join(remixiconRoot, "package.json"), "utf8")) as { version: string }).version;
const remixiconPath = `/fonts/remixicon-${remixiconVersion}`;
const remixiconAssets = path.join(__dirname, "public", remixiconPath);
if (!existsSync(path.join(remixiconAssets, "remixicon.css"))) {
  mkdirSync(remixiconAssets, { recursive: true });
  copyFileSync(path.join(remixiconRoot, "fonts/remixicon.woff2"), path.join(remixiconAssets, "remixicon.woff2"));
  const css = readFileSync(path.join(remixiconRoot, "fonts/remixicon.css"), "utf8").replace(
    /@font-face\s*\{[^}]*\}/,
    // "block", not "swap": an icon's fallback is an empty box, not readable text.
    '@font-face { font-family: "remixicon"; src: url("remixicon.woff2") format("woff2"); font-display: block; }',
  );
  if (!css.includes('url("remixicon.woff2") format("woff2"); font-display: block')) {
    throw new Error("remixicon.css no longer starts with the @font-face rule this build rewrites.");
  }
  // Last, so a copy that was cut short is made again.
  writeFileSync(path.join(remixiconAssets, "remixicon.css"), css);
}

const withSerwist = withSerwistInit({
  swSrc: "src/app/sw.ts",
  swDest: "public/sw.js",
  cacheOnNavigation: true,
  // Sync and drafts recover in place; reconnecting must not discard UI state.
  reloadOnOnline: false,
  disable: process.env.NODE_ENV === "development",
  // wa-sqlite WASM (~2.5MB) must be precached or the local database can't
  // open on a cold offline start.
  maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
  // Supplying additionalPrecacheEntries replaces Serwist's public-file scan.
  // Explicitly include the complete SDK, not just the HTML fallback. Versioned
  // URLs need no revision query, so these fetches also warm the HTTP cache used
  // by worker/module requests outside the service worker's control.
  additionalPrecacheEntries: [
    { url: "/~offline", revision: randomUUID() },
    ...powerSyncFiles.map(file => ({ url: `/@powersync/${powerSyncVersion}/${file}`, revision: null })),
    { url: `${remixiconPath}/remixicon.css`, revision: null },
    { url: `${remixiconPath}/remixicon.woff2`, revision: null },
  ],
});

const pdfRuntimeFiles = [
  "../../node_modules/.pnpm/@napi-rs+canvas@*/node_modules/@napi-rs/canvas/**/*",
  "../../node_modules/.pnpm/@napi-rs+canvas-*@*/node_modules/@napi-rs/canvas-*/*",
  "../../node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/legacy/build/*.mjs",
  "../../node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/wasm/**/*",
];
const occlusionRuntimeFiles = [
  ...pdfRuntimeFiles,
  "../../node_modules/.pnpm/tesseract.js-core@*/node_modules/tesseract.js-core/**/*",
];
const universityRegistryFiles = [
  "../../node_modules/.pnpm/jbs-swot-email@*/node_modules/jbs-swot-email/data/**/*",
];

// Content-Security-Policy runs in report-only mode first: the app loads
// Supabase, PowerSync, RevenueCat/Stripe, Google Picker, YouTube and card
// media from arbitrary hosts, so violations go to /api/csp-report until the
// list is proven and the header can be enforced. Framing is refused outright.
const reportOnlyCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://apis.google.com https://accounts.google.com https://js.stripe.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net",
  "font-src 'self' data: https://fonts.gstatic.com https://cdn.jsdelivr.net",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://*.powersync.journeyapps.com wss://*.powersync.journeyapps.com https://*.revenuecat.com https://api.stripe.com https://www.googleapis.com https://challenges.cloudflare.com",
  "frame-src 'self' https://challenges.cloudflare.com https://www.youtube.com https://www.youtube-nocookie.com https://docs.google.com https://drive.google.com https://accounts.google.com https://js.stripe.com https://hooks.stripe.com https://*.revenuecat.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accounts.google.com https://appleid.apple.com",
  "frame-ancestors 'none'",
  "report-uri /api/csp-report",
].join("; ");

const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Audio recording and occlusion capture use the microphone and camera.
  { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=(), payment=(self)" },
  // Nothing embeds the web app; this stops clickjacking of the OAuth consent page.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Content-Security-Policy-Report-Only", value: reportOnlyCsp }]
    : []),
];

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_POWERSYNC_WORKER_PATH: `/@powersync/${powerSyncVersion}/worker.js`,
    NEXT_PUBLIC_PDFJS_ASSETS: `/pdfjs/${pdfjsVersion}`,
    NEXT_PUBLIC_REMIXICON_ASSETS: remixiconPath,
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/@powersync/:version(v-[a-f0-9]+)/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      { source: "/pdfjs/:version/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      { source: "/fonts/:version/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
    ];
  },
  // Staging journeys and build checks must not overwrite the active simulator's
  // local API build artifacts. The launch runner sets a separate directory.
  distDir: process.env.DEEPHAUS_LAUNCH_ENV
    ? process.env.DEEPHAUS_LAUNCH_NETWORK_ONLY === "1" ? ".next-launch-network" : ".next-launch"
    : ".next",
  typescript: process.env.DEEPHAUS_LAUNCH_ENV
    ? { tsconfigPath: "tsconfig.launch.json" }
    : undefined,
  transpilePackages: ["@deephaus/shared", "@deephaus/llm", "@deephaus/rich-text"],
  serverExternalPackages: ["pdf-parse", "pdfjs-dist", "pngjs", "@napi-rs/canvas", "sql.js", "ankipack", "@open-spaced-repetition/binding", "mammoth", "jszip", "fzstd", "youtube-transcript", "tesseract.js", "openchemlib", "jbs-swot-email"],
  // Required so Vercel ships sql.js's wasm + ankipack's runtime templates with
  // the API routes that build .apkg files, plus the FSRS optimizer's wasi
  // bundle for the /api/fsrs/optimize route.
  outputFileTracingRoot: path.join(__dirname, "../../"),
  outputFileTracingIncludes: {
    "/api/export": [
      "../../node_modules/.pnpm/sql.js@*/node_modules/sql.js/**/*",
      "../../node_modules/.pnpm/ankipack@*/node_modules/ankipack/**/*",
    ],
    "/api/export/enqueue": [
      "../../node_modules/.pnpm/sql.js@*/node_modules/sql.js/**/*",
      "../../node_modules/.pnpm/ankipack@*/node_modules/ankipack/**/*",
    ],
    "/api/import/anki": [
      "../../node_modules/.pnpm/sql.js@*/node_modules/sql.js/**/*",
    ],
    "/api/import/anki/prepare": [
      "../../node_modules/.pnpm/sql.js@*/node_modules/sql.js/**/*",
    ],
    "/api/import/anki/enqueue": [
      "../../node_modules/.pnpm/sql.js@*/node_modules/sql.js/**/*",
    ],
    "/api/fsrs/optimize": [
      "../../node_modules/.pnpm/@open-spaced-repetition+binding@*/node_modules/@open-spaced-repetition/binding/**/*",
      // The loader picks its platform package at runtime, which tracing cannot follow.
      "../../node_modules/.pnpm/@open-spaced-repetition+binding-*@*/node_modules/@open-spaced-repetition/binding-*/**/*",
    ],
    // Routes that can start a generation: with "Image Occlusion" under Card
    // types the run reads the source's pictures, which needs the OCR engine.
    // Without its files a picture read never answers on Vercel.
    "/api/generate": occlusionRuntimeFiles,
    "/api/generate/text": occlusionRuntimeFiles,
    "/api/generate/sources": occlusionRuntimeFiles,
    "/api/internal/generation/run": occlusionRuntimeFiles,
    // Card runs are written in Workflow's own route (src/workflows/generation-run.ts);
    // the others above only start them, or write one here when Workflow can't be reached.
    "/.well-known/workflow/v1/flow": occlusionRuntimeFiles,
    "/api/projects/[id]/agent": occlusionRuntimeFiles,
    "/api/internal/source-extraction/complete": occlusionRuntimeFiles,
    "/api/sources/file": occlusionRuntimeFiles,
    "/api/sources/file/from-storage": occlusionRuntimeFiles,
    "/api/sources/pdf": occlusionRuntimeFiles,
    "/api/sources/website": occlusionRuntimeFiles,
    "/api/sources/notion": occlusionRuntimeFiles,
    "/api/sources/google-drive": occlusionRuntimeFiles,
    // Only an image over the model's size limit loads the canvas, to shrink it.
    "/api/sources/image": pdfRuntimeFiles,
    "/api/sources/occlusion-scan": occlusionRuntimeFiles,
    "/api/sources/[id]/occlusion/auto-detect": occlusionRuntimeFiles,
    "/api/sources/[id]/figures": occlusionRuntimeFiles,
    "/api/cards/[id]/occlusion/auto-detect": occlusionRuntimeFiles,
    "/api/sources/preview": pdfRuntimeFiles,
    "/api/sources/[id]/document": pdfRuntimeFiles,
    "/api/cards/[id]/source": pdfRuntimeFiles,
    "/api/profile/universities": universityRegistryFiles,
    "/api/profile/university-email": universityRegistryFiles,
    "/api/profile/university-email/send": universityRegistryFiles,
  },
  // PowerSync web SDK (wa-sqlite) ships WASM that webpack must treat as async
  // assets. Turbopack dev uses the pre-bundled public/@powersync workers.
  webpack: (config, { isServer }) => {
    config.experiments = {
      ...config.experiments,
      asyncWebAssembly: true,
      topLevelAwait: true,
    };
    if (!isServer) {
      config.module.rules.push({
        test: /\.wasm$/,
        type: "asset/resource",
      });
    }
    return config;
  },
  // PostHog ingestion is reverse-proxied through /ingest so analytics
  // requests are first-party and survive ad-blockers.
  skipTrailingSlashRedirect: true,
  async rewrites() {
    return [
      {
        source: "/ingest/static/:path*",
        destination: "https://us-assets.i.posthog.com/static/:path*",
      },
      {
        source: "/ingest/array/:path*",
        destination: "https://us-assets.i.posthog.com/array/:path*",
      },
      {
        source: "/ingest/:path*",
        destination: "https://us.i.posthog.com/:path*",
      },
    ];
  },
  async redirects() {
    return [
      // Sidebar-aligned route rename: /study → /decks, /decks (browse) → /cards,
      // /decks/new → /create. Keep old URLs working for bookmarks.
      { source: "/study", destination: "/decks", permanent: true },
      { source: "/decks/new", destination: "/create", permanent: true },
      { source: "/decks/new/:path*", destination: "/create/:path*", permanent: true },
      { source: "/decks/import", destination: "/create/import", permanent: true },
      { source: "/decks/import/:path*", destination: "/create/import/:path*", permanent: true },
      // Decks have no page of their own: one opens in the Decks page's side
      // pane. The query passes through, so `?panel=settings` opens that view.
      // Not permanent, so browsers don't cache it. `/decks/:id/study` stays.
      { source: "/decks/:id", destination: "/decks?deck=:id", permanent: false },
      // Exams replaced cram plans, whose ids no longer exist, so every old
      // URL lands on the list.
      { source: "/cram", destination: "/exams", permanent: true },
      { source: "/cram/:path*", destination: "/exams", permanent: true },
    ];
  },
  experimental: {
    // Required for source uploads through middleware (default is 10MB).
    middlewareClientMaxBodySize: "100mb",
    serverActions: {
      bodySizeLimit: "100mb",
    },
    // Keep recently-visited routes in the client Router Cache so switching
    // between tabs restores instantly and revalidates in the background.
    staleTimes: {
      dynamic: 300,
      static: 600,
    },
  },
};

// Long card runs are durable workflows (src/workflows/generation-run.ts).
// Next 15's Turbopack can't run Workflow's transform (it is applied to every
// file there and fails), so `next dev --turbopack` builds without it and card
// runs are written in the dev server's own process instead; production builds
// (webpack) and Vercel run them as workflows.
export default process.env.TURBOPACK ? withSerwist(nextConfig) : withWorkflow(withSerwist(nextConfig));
