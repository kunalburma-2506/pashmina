// One id per build. The service worker (app/sw.js/route.ts) uses it as its cache
// name, so every new deploy refreshes the copies saved on phones.
const buildId = process.env.PASHMINA_BUILD_ID || Date.now().toString(36);

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  generateBuildId: async () => buildId,
  env: { PASHMINA_BUILD_ID: buildId },
  // Phones still opening a page saved before the new logo (24 Dec 2026) ask for the old icon names.
  rewrites: async () => ["-180.png", "-192.png", "-512.png", "-mask-512.png", ".svg"].map((end) => ({ source: `/icon${end}`, destination: `/logo${end}` })),
};

export default nextConfig;
