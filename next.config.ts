import type { NextConfig } from 'next';

// The Content-Security-Policy needs a per-request nonce, so it is set in src/proxy.ts.
const securityHeaders = [
  { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const nextConfig: NextConfig = {
  // A self-contained server for the container image.
  output: 'standalone',
  poweredByHeader: false,
  // Keep the Next CLI from writing extra files into the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
