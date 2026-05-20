import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Security headers shared by dev and preview (non-CSP)
const baseSecurityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const previewConnectSrc = [
  "'self'",
  "http://localhost:*",
  process.env.FRONTEND_API_ORIGIN,
  process.env.FRONTEND_RPC_ORIGIN,
].filter((value): value is string => Boolean(value));

// CSP for production-like serving (npm run preview / hosted builds).
//
// Dev server (npm run dev) intentionally omits the CSP because
// @vitejs/plugin-react injects an inline Fast Refresh preamble script that
// would be blocked by script-src 'self'. Production servers should apply
// these headers instead of relying on meta tags (frame-ancestors is
// ignored in meta CSP per spec).
//
// To harden script-src in production without 'unsafe-inline': configure a
// per-request nonce via @vitejs/plugin-react's `nonce` option.
const previewCsp = [
  "default-src 'self'",
  "script-src 'self'",
  // 'unsafe-inline' needed for React style={{ }} props (e.g. animationDelay
  // on directory cards). To remove it: replace inline style props with CSS
  // custom properties or className-based animation delays.
  "style-src 'self' 'unsafe-inline'",
  // Hosted preview/builds should set FRONTEND_API_ORIGIN and FRONTEND_RPC_ORIGIN.
  `connect-src ${previewConnectSrc.join(" ")}`,
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'self'",
].join("; ");

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react-dom") || id.includes("node_modules/react/")) {
            return "react-vendor";
          }
          if (id.includes("node_modules/react-router") || id.includes("node_modules/@remix-run")) {
            return "router";
          }
          if (id.includes("node_modules/viem")) {
            return "viem";
          }
          if (
            id.includes("/services/network/src/") ||
            id.includes("/api/src/") ||
            id.includes("/frontend/src/api/")
          ) {
            return "molttrade-runtime";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    headers: baseSecurityHeaders,
  },
  preview: {
    headers: {
      ...baseSecurityHeaders,
      "Content-Security-Policy": previewCsp,
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts",
  },
});
