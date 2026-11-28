// Identifies this build. Pages compare it with /version (served by the newest
// deployment) to offer a reload when a new version is out.
const BUILD_ID = process.env.VERCEL_GIT_COMMIT_SHA || process.env.BUILD_ID || String(Date.now());

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: 'standalone', // Required for Docker
  // NEXT_PUBLIC_ vars are embedded in the client bundle at build time
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || process.env.API_URL || 'http://localhost:8080/api',
    NEXT_PUBLIC_BUILD_ID: BUILD_ID,
  },
}

module.exports = nextConfig
