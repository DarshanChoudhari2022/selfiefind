/** @type {import('next').NextConfig} */
const devApi = process.env.API_URL; // e.g. http://localhost:8000 (local dev proxy)

const nextConfig = {
  output: "standalone",
  poweredByHeader: false,
  images: { unoptimized: true },
  async rewrites() {
    return devApi ? [{ source: "/api/:path*", destination: `${devApi}/api/:path*` },
                     { source: "/media/:path*", destination: `${devApi}/media/:path*` }] : [];
  },
};

export default nextConfig;
