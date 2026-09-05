import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { baseUrls } from "./config/base-urls";

const app: Express = express();

app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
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
const allowedOrigins = new Set([
  baseUrls.app,
  baseUrls.admin,
  baseUrls.api,
  "http://localhost:8081",
]);

app.use(
  cors({
    origin(origin, callback) {
      if (
        !origin ||
        allowedOrigins.has(origin) ||
        origin.startsWith("exp://")
      ) {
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
    ],
    exposedHeaders: ["ETag"],
  }),
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);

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

export default app;
