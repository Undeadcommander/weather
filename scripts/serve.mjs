import { createServer } from "node:http";
import { pipeline, Readable } from "node:stream";
import { constants, createBrotliCompress, createGzip } from "node:zlib";
import worker from "../dist/server/index.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3000);
const origin = "http://localhost";
const COMPRESSIBLE = /^(?:text\/|application\/(?:json|javascript|xml)|image\/svg\+xml)/i;

function encodingFor(header) {
  if (!header) return null;
  const weights = new Map();
  for (const part of String(header).split(",")) {
    const [rawName, ...params] = part.trim().toLowerCase().split(";");
    const name = rawName.trim();
    if (!name) continue;
    let q = 1;
    for (const param of params) {
      const match = /^q\s*=\s*(\S+)$/.exec(param.trim());
      if (match) q = Number(match[1]);
    }
    weights.set(name, Number.isFinite(q) ? q : 0);
  }
  if ((weights.get("br") ?? 0) > 0) return "br";
  if ((weights.get("gzip") ?? weights.get("*") ?? 0) > 0) return "gzip";
  return null;
}

const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000 }, async (incoming, outgoing) => {
  try {
    if (!incoming.url?.startsWith("/") || incoming.url.startsWith("//")) {
      outgoing.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("Invalid request");
      return;
    }
    const controller = new AbortController();
    outgoing.on("close", () => { if (!outgoing.writableFinished) controller.abort(); });
    const requestHeaders = new Headers(incoming.headers);
    requestHeaders.set("CF-Connecting-IP", incoming.socket.remoteAddress ?? "loopback");
    const response = await worker.fetch(new Request(origin + incoming.url, {
      method: incoming.method,
      headers: requestHeaders,
      signal: controller.signal,
    }), { WEATHER_CONTACT: process.env.WEATHER_CONTACT });
    if (controller.signal.aborted || outgoing.destroyed) {
      await response.body?.cancel().catch(() => {});
      return;
    }
    const headers = Object.fromEntries(response.headers);
    let encoding = null;
    if (COMPRESSIBLE.test(headers["content-type"] ?? "") && !headers["content-encoding"]) {
      headers.vary = headers.vary
        ? /\baccept-encoding\b/i.test(headers.vary) ? headers.vary : `${headers.vary}, Accept-Encoding`
        : "Accept-Encoding";
      if (response.status === 200 || response.status === 304) {
        encoding = encodingFor(incoming.headers["accept-encoding"]);
        if (encoding) {
          if (headers.etag && !headers.etag.startsWith("W/")) headers.etag = `W/${headers.etag}`;
          if (response.status === 200) {
            headers["content-encoding"] = encoding;
            delete headers["content-length"];
          }
        }
      }
    }
    outgoing.writeHead(response.status, headers);
    if (!response.body) {
      outgoing.end();
      return;
    }
    const compressing = response.status === 200 && encoding;
    const compressor = compressing === "br"
      ? createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })
      : compressing === "gzip"
        ? createGzip()
        : null;
    pipeline(Readable.fromWeb(response.body), ...(compressor ? [compressor] : []), outgoing, (error) => {
      if (error) outgoing.destroy();
    });
  } catch {
    if (outgoing.destroyed) return;
    if (outgoing.headersSent) outgoing.destroy();
    else outgoing.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }).end("Request could not be served");
  }
});
server.listen(port, host, () => console.log(`Skylens listening at http://${host}:${server.address().port}`));
