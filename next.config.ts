import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["pdfkit", "tesseract.js", "sharp"],
  outputFileTracingIncludes: {
    "/api/**": ["./storage/**"],
  },
};

export default nextConfig;
