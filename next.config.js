/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,

  // The schedule PDF export uses pdfkit, which lazily `createRequire`s its own
  // font-metric modules by relative path. The bundler can't follow that, so:
  //   - keep pdfkit out of the bundle, and
  //   - include its standard-font files in the deployed function by hand,
  //     or every PDF export 500s in production while working locally.
  serverExternalPackages: ["pdfkit"],
  outputFileTracingIncludes: {
    "/api/schedule/export": ["./node_modules/pdfkit/js/standard-fonts/**"],
  },
};

module.exports = nextConfig;
