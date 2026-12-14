import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Path-prefixed hosting behind a proxy that strips the prefix
  // (e.g. Tailscale Funnel --set-path=/higgs): serve assets under the
  // prefix while routes stay at the root the proxy forwards.
  ...(process.env.NEXT_ASSET_PREFIX ? { assetPrefix: process.env.NEXT_ASSET_PREFIX } : {}),
};

export default nextConfig;
