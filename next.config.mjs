// One id per build. The service worker (app/sw.js/route.ts) uses it as its cache
// name, so every new deploy refreshes the copies saved on phones.
const buildId = process.env.PASHMINA_BUILD_ID || Date.now().toString(36);

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  generateBuildId: async () => buildId,
  env: { PASHMINA_BUILD_ID: buildId },
};

export default nextConfig;
