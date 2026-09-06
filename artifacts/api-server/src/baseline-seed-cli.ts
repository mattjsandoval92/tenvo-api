import { pool } from "@workspace/db";
import { seedBaseline } from "./baseline-seed";

seedBaseline()
  .then(async () => {
    await pool.end();
  })
  .catch(async (error: unknown) => {
    console.error(error);
    await pool.end();
    process.exitCode = 1;
  });