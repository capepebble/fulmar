import type { NextConfig } from "next";
import { MOVED } from "./src/components/shell/nav";
import { LOCALE_HEADER, LOCALES } from "./src/i18n/locales";

// Une autre page (un autre service du même NAS est « du même site » pour le navigateur, et une
// console ouverte à une identité Tailscale n'a pas de cookie) pouvait afficher la console dans un
// cadre invisible et y faire cliquer (revue du 2026-12-24). Pas de `script-src` : Next.js pose des
// scripts dans la page, et un jeton par requête empêcherait de la préparer d'avance.
const EVERYWHERE = [
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Content-Security-Policy",
    value:
      "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  headers() {
    return [{ source: "/:path*", headers: EVERYWHERE }];
  },
  // Construction autonome pour l'image de la console (console/deploy/Dockerfile).
  output: "standalone",
  // Aucune image retaillée par le serveur : sharp, seule pièce propre à un processeur, reste
  // hors de l'image, qui se construit une fois pour x86 et ARM (2026-12-22).
  images: { unoptimized: true },
  outputFileTracingExcludes: {
    "*": ["node_modules/.pnpm/sharp@*/**/*", "node_modules/.pnpm/@img+*/**/*"],
  },
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  reactCompiler: true,
  // La langue choisie par le proxy (en-tête de la requête) : /nas/essai servie par
  // /fr/nas/essai, sans changer l'adresse. Réécritures internes de Next.js, toujours relatives
  // (voir `localized` dans src/proxy.ts).
  rewrites() {
    return {
      beforeFiles: LOCALES.map((locale) => ({
        source: "/:path*",
        has: [{ type: "header" as const, key: LOCALE_HEADER, value: locale }],
        destination: `/${locale}/:path*`,
      })),
      afterFiles: [],
      fallback: [],
    };
  },
  // Anciennes adresses des onglets d'un NAS (avant la refonte du 2026-11-21).
  redirects() {
    return [
      {
        source: "/nas/:nasId/health",
        destination: "/nas/:nasId/checks",
        permanent: true,
      },
      {
        source: "/nas/:nasId/connected",
        destination: "/nas/:nasId/activity",
        permanent: true,
      },
      // Refonte du 2026-12-16 : réglages de la console et réglages d'un NAS.
      ...MOVED.map((moved) => ({ ...moved, permanent: false })),
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
