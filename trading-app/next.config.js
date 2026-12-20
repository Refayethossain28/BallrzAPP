/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Keep server-only SDKs out of the bundler (loaded at runtime by the
  // real-time scoring worker).
  serverExternalPackages: ['firebase-admin', 'web-push', 'stripe', 'sharp'],
  // The autopilot draws charts with this font (src/server/chartImage.ts).
  outputFileTracingIncludes: {
    '/api/autopilot/tick': ['./assets/fonts/**/*'],
    '/api/autopilot/preview': ['./assets/fonts/**/*'],
  },
  // The repo root has its own package-lock.json, so Next would treat the
  // whole repo as the workspace and nest the standalone output under
  // .next/standalone/trading-app/, which Firebase App Hosting can't find.
  outputFileTracingRoot: __dirname,
  turbopack: { root: __dirname },
}

module.exports = nextConfig
