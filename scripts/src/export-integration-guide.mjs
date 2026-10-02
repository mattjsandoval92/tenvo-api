#!/usr/bin/env node
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../../", import.meta.url));
const guide = await readFile(path.join(root, "docs/tenvo-web-expo-integration.md"), "utf8");
const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
// No runtime/environment data is embedded. The reviewed, synthetic-only guide
// is the sole input, and the exported HTML is self-contained and downloadable.
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tenvo web / Expo integration guide</title>
<style>body{margin:0;background:#f5f6f8;color:#17212b;font:16px/1.6 system-ui,sans-serif}main{max-width:1000px;margin:auto;padding:24px}nav{display:flex;flex-wrap:wrap;gap:16px;margin-bottom:24px}a{color:#1554a3;padding:10px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:white;padding:24px;border:1px solid #d5dce3;border-radius:12px;font:14px/1.7 ui-monospace,monospace}@media(max-width:500px){main{padding:12px}pre{padding:16px;font-size:13px}}@media print{nav{display:none}body,pre{background:white;border:none}}</style>
</head><body><main><h1>Tenvo web / Expo integration guide</h1>
<p>Current implementation contract. All example member data and authentication values are synthetic. This temporary preview is not production.</p>
<nav><a href="./tenvo-web-expo-integration.html" download>Download complete HTML guide</a><a href="./tenvo-web-expo-integration.md" download>Download Markdown source</a></nav>
<pre>${escape(guide)}</pre></main></body></html>`;
for (const relative of ["artifacts/tenvo-dashboard/public/integration", "artifacts/api-server/admin/public/integration"]) {
  const directory = path.join(root, relative);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "tenvo-web-expo-integration.html"), html);
  await writeFile(path.join(directory, "tenvo-web-expo-integration.md"), guide);
}
console.log("Exported reviewed non-secret integration guide for both preview entrypoints.");