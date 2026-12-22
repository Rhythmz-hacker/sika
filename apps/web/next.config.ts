import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@sika/ui', '@sika/shared'],
};

export default nextConfig;
