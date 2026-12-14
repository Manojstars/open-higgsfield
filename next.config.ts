import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Set NEXT_BASE_PATH (e.g. "/higgs") when serving behind a path prefix.
  ...(process.env.NEXT_BASE_PATH ? { basePath: process.env.NEXT_BASE_PATH } : {}),
};

export default nextConfig;
