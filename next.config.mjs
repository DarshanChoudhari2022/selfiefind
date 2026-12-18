/** @type {import('next').NextConfig} */
const longCache = [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }];

const nextConfig = {
  poweredByHeader: false,
  images: { unoptimized: true },
  async headers() {
    return [
      // Face models and the AI runtime never change under the same name: cache them for a year,
      // so guests download them only once.
      { source: "/models/:path*", headers: longCache },
      { source: "/ort/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=604800" }] },
      { source: "/face/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=3600" }] },
    ];
  },
};

export default nextConfig;
