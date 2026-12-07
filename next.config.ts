import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { NOINDEX_ONLY_PREFIXES, PRIVATE_PREFIXES } from "./lib/seo-paths";

// UI language (sv default, en): cookie-based, no URL prefixes. See lib/i18n/request.ts.
const withNextIntl = createNextIntlPlugin("./lib/i18n/request.ts");

// The upload parsers (lib/history/parse-sandbox.ts) load mammoth and unpdf by name inside a worker
// thread, which the tracer can't follow: both packages and everything they load go with the two
// routes that parse uploads. The worker's code is inline in that module (no separate file).
const PARSER_PACKAGES = [
  "mammoth", "@xmldom/xmldom", "argparse", "sprintf-js", "base64-js", "dingbat-to-unicode", "jszip", "lie", "immediate", "pako",
  "readable-stream", "core-util-is", "inherits", "isarray", "process-nextick-args", "safe-buffer", "string_decoder", "util-deprecate",
  "setimmediate", "lop", "duck", "underscore", "option", "xmlbuilder", "unpdf",
].map((p) => `./node_modules/${p}/**/*`);

// Voice recognition (lib/voice/embed.ts) runs the ECAPA model with onnxruntime-node: the model file
// is read at runtime and the native binding is loaded by a computed path, so both go with the routes
// that embed audio. Only the linux/x64 build runs on Vercel; the other platforms' binaries
// (and the GPU providers) stay out of the function.
const VOICE_FILES = [
  "./lib/voice/model/ecapa-voxceleb-1.onnx",
  "./node_modules/onnxruntime-node/package.json",
  "./node_modules/onnxruntime-node/dist/**/*",
  "./node_modules/onnxruntime-node/bin/napi-v6/linux/x64/*",
  "./node_modules/onnxruntime-common/**/*",
];
const VOICE_ROUTES = ["/api/voice/enrol", "/api/voice/test", "/api/cron/voice", "/api/meetings/[id]/audio"];
const VOICE_EXCLUDES = [
  "./node_modules/onnxruntime-node/bin/napi-v6/darwin/**/*",
  "./node_modules/onnxruntime-node/bin/napi-v6/win32/**/*",
  "./node_modules/onnxruntime-node/bin/napi-v6/linux/arm64/**/*",
  "./node_modules/onnxruntime-node/bin/napi-v6/**/libonnxruntime_providers_*",
  "./node_modules/onnxruntime-node/lib/**/*",
  "./node_modules/onnxruntime-node/script/**/*",
];

const nextConfig: NextConfig = {
  // The deployment this build is (lib/ui/deployment.ts): the page's code and /api/version carry the
  // same id, so a tab can tell it runs an older deployment's code. Vercel sets both at build
  // (NEXT_DEPLOYMENT_ID with Skew Protection on); empty elsewhere (dev, tests), which turns the
  // check off. Never `deploymentId` itself: Next sets that from NEXT_DEPLOYMENT_ID on its own.
  env: { SS_DEPLOYMENT_ID: process.env.NEXT_DEPLOYMENT_ID || process.env.VERCEL_DEPLOYMENT_ID || "" },
  // "Ladda ner" and the file upload (0074): pdfkit loads its standard fonts at runtime (package
  // imports) and unpdf its pdf.js build, so they (and mammoth) run from node_modules, never
  // bundled; pdfkit's files go with the export route.
  serverExternalPackages: ["pdfkit", "unpdf", "mammoth", "onnxruntime-node"],
  // The router's cache (this tab's memory only, never shared between users): a page visited in the
  // last 30 s (dynamic) and a page rendered ahead with its data (static, 5 min: the top rail's
  // sections, links on hover; components/ui/AppLink.tsx) show at once. A copy that may be out of
  // date (a write in this tab since, or rendered over 30 s ago) is refreshed in the background as
  // it shows (components/views/Freshness.tsx). revalidatePath and router.refresh() clear it.
  experimental: {
    staleTimes: { dynamic: 30, static: 300 },
  },
  outputFileTracingIncludes: {
    "/api/orgs/[id]/history/upload": PARSER_PACKAGES,
    "/api/orgs/[id]/templates": PARSER_PACKAGES,
    "/api/orgs/[id]/mote/[meetingId]/ladda-ner": ["./node_modules/pdfkit/js/**/*", "./node_modules/pdfkit/lib/**/*", "./node_modules/pdfkit/package.json"],
    ...Object.fromEntries(VOICE_ROUTES.map((r) => [r, VOICE_FILES])),
  },
  outputFileTracingExcludes: { "*": VOICE_EXCLUDES },
  // Organisationer (0072): Föreningar and Företag are one list. Old /foretag links (and anything
  // under it) land there; a company's own pages always were /orgs/<id>.
  async redirects() {
    return [
      { source: "/foretag", destination: "/orgs", statusCode: 301 },
      { source: "/foretag/:path*", destination: "/orgs", statusCode: 301 },
    ];
  },
  // No page may be framed (clickjacking). A full CSP is a later step.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
      // The signed-in area, one-off links and the API stay out of search results (lib/seo-paths.ts;
      // robots.txt disallows the same prefixes).
      ...[...PRIVATE_PREFIXES, ...NOINDEX_ONLY_PREFIXES].map((prefix) => ({
        source: prefix.endsWith("/") ? `${prefix}:path*` : `${prefix}/:path*`,
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      })),
      // A meeting's read-only link (0092): the token is in the path, so it never leaves in a
      // Referer, and no copy of the page is kept anywhere.
      {
        source: "/p/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
