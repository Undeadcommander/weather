import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const staticBuild = process.argv.includes("--pages");
const files = [
  ["/app.js", "web/app.js", "text/javascript; charset=utf-8", true],
  ["/styles.css", "web/styles.css", "text/css; charset=utf-8", true],
  ["/assets/icon.svg", "assets/icon.svg", "image/svg+xml"],
  ...["coast", "snow", "golden", "aurora", "storm", "moon"].map(id => [`/assets/theme-${id}.svg`, `web/assets/theme-${id}.svg`, "image/svg+xml"]),
  ["/assets/dm-sans.woff2", "web/assets/dm-sans.woff2", "font/woff2"],
  ["/assets/dm-sans-OFL.txt", "web/assets/dm-sans-OFL.txt", "text/plain; charset=utf-8"],
];

function packageAsset(content, type) {
  const etag = `"${createHash("sha256").update(content).digest("hex").slice(0, 24)}"`;
  return { type, etag, data: Buffer.from(content).toString("base64") };
}

const [assets, themeInitResult] = await Promise.all([
  Promise.all(files.map(async ([route, file, type, bundle]) => {
    const content = bundle
      ? (await build({ absWorkingDir: root, entryPoints: [file], bundle: true, minify: true, external: ["/assets/*", "./assets/*"], define: { __SKYLENS_STATIC__: String(staticBuild) }, format: "esm", write: false }))
        .outputFiles[0].contents
      : await readFile(new URL(`../${file}`, import.meta.url));
    return [route, packageAsset(content, type)];
  })),
  build({ absWorkingDir: root, entryPoints: ["web/theme-init.js"], bundle: true, minify: true, format: "iife", write: false }),
]);

const themeScript = new TextDecoder().decode(themeInitResult.outputFiles[0].contents).trim();
// `</script`, `<script` and `<!--` can all change how the HTML parser ends an inline script.
if (!themeScript || /<\/script|<script|<!--/i.test(themeScript)) {
  throw new Error("theme-init.js output is empty or unsafe to inline");
}
const themeScriptHash = `'sha256-${createHash("sha256").update(themeScript).digest("base64")}'`;

const themeTag = '<script src="/theme-init.js"></script>';
let markup = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
if (!markup.includes(themeTag)) {
  throw new Error(`Expected ${themeTag} in web/index.html`);
}
for (const [route, { etag }] of assets) {
  if (route === "/app.js" || route === "/styles.css") {
    markup = markup.replace(`"${route}"`, `"${route}?v=${etag.slice(1, -1)}"`);
  }
}
if (staticBuild) {
  markup = markup.replaceAll('href="/', 'href="./').replaceAll('src="/', 'src="./');
  markup = markup.replace('<script src="./theme-init.js"></script>', () => `<script>${themeScript}</script>`);
} else {
  markup = markup.replace(themeTag, () => `<script>${themeScript}</script>`);
}
assets.push(["/", packageAsset(markup, "text/html; charset=utf-8")]);

if (staticBuild) {
  const directory = new URL("../dist/pages/", import.meta.url);
  for (const [route, asset] of assets) {
    const destination = new URL(route === "/" ? "index.html" : route.slice(1), directory);
    await mkdir(new URL(".", destination), { recursive: true });
    const content = route === "/" ? markup : Buffer.from(asset.data, "base64");
    await writeFile(destination, content);
  }
  await writeFile(new URL(".nojekyll", directory), "");
  // Names the commit this build came from, so anyone can check what the live site is running.
  await writeFile(new URL("version.json", directory), `${JSON.stringify({ commit: process.env.GITHUB_SHA || "local" })}\n`);
  console.log("Built GitHub Pages site in dist/pages");
  process.exit(0);
}

await mkdir(new URL("../dist/server/", import.meta.url), { recursive: true });
await build({
  absWorkingDir: root,
  stdin: {
    sourcefile: "skylens-worker.js",
    resolveDir: root,
    contents: `
      import { createApp } from "./server/app.js";
      function decode(data) {
        const binary = atob(data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
      }
      const assets = new Map(${JSON.stringify(assets)}.map(([path, { type, etag, data }]) => {
        let bytes;
        return [path, { type, etag, body: () => bytes ??= decode(data) }];
      }));
      const app = createApp({ assets, scriptHashes: ${JSON.stringify([themeScriptHash])} });
      export default {
        fetch(request, env) {
          return app(request, {
            contact: env?.WEATHER_CONTACT,
            ip: request.headers.get("CF-Connecting-IP") ?? "edge",
            requireSignIn: env?.SKYLENS_REQUIRE_SIGN_IN === "1"
          });
        }
      };
    `,
  },
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
  outfile: "dist/server/index.js",
});
console.log("Built Skylens in dist/server/index.js");
