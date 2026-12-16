import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import cors from "cors";
import { requestTiming } from "./server/insights";
import { captureException } from "./server/sentry";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import router from "./routes";
import shift4Router from "./routes/shift4";
import instagramPrivacyRouter from "./routes/instagram-privacy";
import publicPrivacyRouter from "./routes/public-privacy";
import coldBeerLegalRouter from "./routes/cold-beer-legal";
import publicFeedsRouter from "./routes/public-feeds";
import { cbtWebhooks } from "./cbt/router";
import { logger } from "./lib/logger";
import { baseUrls } from "./config/base-urls";
import { pool } from "@workspace/db";
import { stripeWebhookHandler } from "./routes/stripe-webhook";
import squareWebhooksRouter from "./routes/square-webhooks";
import { cloverWebhookHandler } from "./server/pos/clover";
import { shopifyWebhookHandler } from "./routes/shopify";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app: Express = express();
const adminDist = path.join(path.dirname(fileURLToPath(import.meta.url)), "admin");
const siteDist = path.join(path.dirname(fileURLToPath(import.meta.url)), "site");

app.set("trust proxy", 1);
// Per-minute API counts for the Insights page. Paths and timings only.
app.use(requestTiming);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0]?.replace(/(\/integrations\/instagram\/data-deletion\/status\/)[^/]+$/, "$1[confirmation]"),
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

// The admin shell is public. Authentication and authorization are enforced by
// the API requests it makes after React loads, not by its static files.
app.use("/admin", express.static(adminDist, { index: "index.html" }));
app.get("/admin", (_req, res) => {
  res.sendFile(path.join(adminDist, "index.html"));
});
app.get(/^\/admin\/(?!assets(?:\/|$)).*/, (_req, res) => {
  res.sendFile(path.join(adminDist, "index.html"));
});

// Provider callbacks authenticate their signed body, not staff cookies or CORS.
app.use("/api/integrations/instagram", instagramPrivacyRouter);
app.use("/api/cbt/shopify-webhooks",cbtWebhooks);
// Public notices do not require a staff/member session or tenant selection.
app.use(publicPrivacyRouter);
app.use(coldBeerLegalRouter);
// Signed-out app feeds are readable from any origin; see routes/public-feeds.ts.
app.use("/api/public", publicFeedsRouter);

const allowedOrigins = new Set([
  baseUrls.app,
  baseUrls.admin,
  baseUrls.api,
  // Exact, explicitly configured browser origins only. Never allow a wildcard
  // with credentialed staff sessions.
  ...(process.env.CORS_ALLOWED_ORIGINS ?? "").split(",").map(value => value.trim()).filter(value => {
    try { const parsed = new URL(value); return parsed.origin === value && ["https:", "http:"].includes(parsed.protocol); }
    catch { return false; }
  }),
]);

function isConfiguredReplitOrigin(origin: string): boolean {
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  const configuredHosts = [
    process.env.REPLIT_DEV_DOMAIN,
    ...(process.env.REPLIT_DOMAINS ?? "").split(","),
  ]
    .map((host) => host?.trim().toLowerCase())
    .filter((host): host is string => Boolean(host));

  return (
    parsedOrigin.protocol === "https:" &&
    configuredHosts.includes(parsedOrigin.hostname.toLowerCase())
  );
}

function isDevelopmentOrigin(origin: string): boolean {
  if (origin.startsWith("exp://")) {
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  if (
    parsedOrigin.protocol !== "http:" &&
    parsedOrigin.protocol !== "https:"
  ) {
    return false;
  }

  const hostname = parsedOrigin.hostname.toLowerCase();
  return (
    hostname.endsWith(".expo.janeway.replit.dev") ||
    hostname.endsWith(".exp.direct") ||
    (parsedOrigin.protocol === "http:" && hostname === "localhost")
  );
}

function isLocalPreviewOrigin(origin: string): boolean {
  try {
    const parsedOrigin = new URL(origin);
    return (
      parsedOrigin.protocol === "http:" &&
      (parsedOrigin.hostname === "127.0.0.1" || parsedOrigin.hostname === "::1")
    );
  } catch {
    return false;
  }
}

export function isCorsOriginAllowed(
  origin: string | undefined,
  environment = process.env.NODE_ENV,
  allowDevOrigins = process.env.ALLOW_DEV_ORIGINS === "true",
): boolean {
  if (!origin || allowedOrigins.has(origin)) {
    return true;
  }

  if (isConfiguredReplitOrigin(origin)) {
    return true;
  }

  if (environment !== "production" && isLocalPreviewOrigin(origin)) {
    return true;
  }
  return (allowDevOrigins || environment !== "production") && isDevelopmentOrigin(origin);
}

app.use(
  cors({
    origin(origin, callback) {
      if (isCorsOriginAllowed(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error("CORS origin not allowed"));
    },
    credentials: true,
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "If-None-Match",
      "X-Tenant-Id",
      "X-Tenvo-Member-Browser",
      "Last-Event-ID",
    ],
    exposedHeaders: ["ETag"],
  }),
);
app.post(
  "/api/webhooks/stripe",
  express.raw({ type: "application/json" }),
  stripeWebhookHandler,
);
// Square verifies the configured notification URL plus these exact raw bytes.
app.use(
  "/api/webhooks/square",
  express.raw({ type: "application/json", limit: "256kb" }),
  squareWebhooksRouter,
);
// Must precede JSON parsing: Shift4 signs the exact request bytes.
app.use("/api/integrations/shift4", shift4Router);
// Shopify signs the raw body of every webhook (app/uninstalled and the privacy topics).
// Clover sends order events with its auth code in a header (src/server/pos/clover.ts).
app.post("/api/webhooks/clover", express.json({ limit: "256kb" }), cloverWebhookHandler);
app.post("/api/shopify/webhooks", express.raw({ type: "application/json", limit: "256kb" }), shopifyWebhookHandler);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
const PgSession = connectPgSimple(session);
const sessionSecret =
  process.env.SESSION_SECRET ??
  (process.env.NODE_ENV === "production" ? undefined : "development-only-session-secret");
if (!sessionSecret) {
  throw new Error("SESSION_SECRET must be set in production");
}
app.use(
  session({
    store: new PgSession({
      pool,
      tableName: "staff_sessions",
      createTableIfMissing: true,
    }),
    name: "staff.sid",
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production" ? true : "auto",
      maxAge: 8 * 60 * 60 * 1000,
    },
  }),
);

app.use("/api", router);

// Keep the public marketing site behind the API and admin route boundaries so
// root assets can never shadow authenticated or integration endpoints.
app.use(express.static(siteDist, { index: false }));
app.get("/", (_req, res) => {
  res.sendFile(path.join(siteDist, "index.html"));
});
// Public rewards join page for one business: /join/<slug>. The page reads its data from
// /api/loyalty/<slug>/join and signs the guest in with the existing one-time-code endpoints.
app.get("/join/:slug", (_req, res, next) => {
  res.set("Cache-Control", "no-cache");
  res.sendFile(path.join(siteDist, "join.html"), (error) => { if (error && !res.headersSent) next(); });
});

app.use(
  (
    error: unknown,
    _req: Request,
    res: Response,
    next: NextFunction,
  ): void => {
    if (error instanceof Error && error.message === "CORS origin not allowed") {
      res.status(403).json({
        error: "CORS_ORIGIN_NOT_ALLOWED",
        message: "The request origin is not allowed.",
      });
      return;
    }

    next(error);
  },
);

app.use(
  (
    error: unknown,
    req: Request,
    res: Response,
    _next: NextFunction,
  ): void => {
    const errorType = error instanceof Error ? error.name : typeof error;
    req.log.error({ errorType }, "Unhandled request error");
    captureException(error, req);
    res.status(500).json({
      error: "INTERNAL_SERVER_ERROR",
      message: "The request could not be completed.",
    });
  },
);

export default app;
