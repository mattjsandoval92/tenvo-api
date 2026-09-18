import { it, expect } from "vitest";
import {
  shift4Signature,
  verifyShift4,
} from "../src/server/pos/shift4/authentication";
const credentials = { key: "test-client", secret: "local-test-secret" };
const input = {
  key: credentials.key,
  signature: "",
  timestamp: "1800000000",
  method: "POST",
  path: "/api/integrations/shift4/v1/user",
  raw: Buffer.from('{"meta":{"storeId":"test"}}'),
};
input.signature = shift4Signature(
  credentials.key,
  credentials.secret,
  input.method,
  input.path,
  input.raw,
  input.timestamp,
);
it("verifies exact bytes and canonical method/path", () => {
  expect(verifyShift4(input, credentials, 1800000000000)).toBe(true);
  expect(
    verifyShift4(
      {
        ...input,
        method: "post",
        path: input.path.toUpperCase() + "?ignored=1",
      },
      credentials,
      1800000000000,
    ),
  ).toBe(true);
});
it.each([
  { raw: Buffer.from("{}") },
  { key: "other" },
  { path: "/another" },
  { signature: "0".repeat(64) },
  { signature: "bad" },
])("rejects changed or malformed signed input %j", (change) => {
  expect(
    verifyShift4({ ...input, ...change }, credentials, 1800000000000),
  ).toBe(false);
});
it("rejects stale/future requests and missing credentials", () => {
  expect(verifyShift4(input, credentials, 1800000011000)).toBe(false);
  expect(verifyShift4(input, credentials, 1799999990000)).toBe(false);
  expect(verifyShift4(input, { key: "", secret: "" }, 1800000000000)).toBe(
    false,
  );
});