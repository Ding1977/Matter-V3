#!/usr/bin/env node
/**
 * Staging HTTP edge for the native Agent Channels panel.
 *
 * Listens only on loopback, terminates browser CORS for an explicit allowlist
 * (exact origins plus `http://127.0.0.1:*`-style port wildcards), forwards
 * Bearer-authenticated GET/POST calls to the HTTPS Matter Host through the SSH
 * tunnel, and streams SSE chunks without buffering. It stores no PAT or data.
 * Environment: MATTER_PROXY_TARGET, MATTER_PROXY_PORT, MATTER_PROXY_ALLOWED_ORIGINS,
 * optional MATTER_PROXY_CA (passed to the process by NODE_EXTRA_CA_CERTS).
 */
import http from "node:http"

const target = (process.env["MATTER_PROXY_TARGET"] ?? "https://127.0.0.1:17443").replace(/\/+$/, "")
const port = Number(process.env["MATTER_PROXY_PORT"] ?? "17444")
const allowlist = (process.env["MATTER_PROXY_ALLOWED_ORIGINS"] ?? "dsh-app://app,http://127.0.0.1:*,http://localhost:*").split(",").map(v => v.trim()).filter(Boolean)

/** @param {string|undefined} origin @returns {boolean} */
export function originAllowed(origin) {
  if (typeof origin !== "string" || origin === "") return false
  return allowlist.some(rule => rule === "*" || rule === origin || (rule.endsWith(":*") && origin.startsWith(rule.slice(0, -1)) && /^\d+$/.test(origin.slice(rule.length - 1))))
}

/** @param {string|undefined} origin @returns {Record<string,string>} */
function corsHeaders(origin) {
  const base = { "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type, accept", "access-control-max-age": "600", vary: "Origin" }
  if (origin === undefined || origin === "") return base
  return { ...base, "access-control-allow-origin": origin }
}

const server = http.createServer(async (req, res) => {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined
  if (origin !== undefined && !originAllowed(origin)) {
    res.writeHead(403, { "content-type": "application/json", vary: "Origin" }); res.end(JSON.stringify({ ok: false, error: { code: "cors/forbidden", message: "origin is not allowed by the staging edge" } })); return
  }
  if (req.method === "OPTIONS") { res.writeHead(204, corsHeaders(origin)); res.end(); return }
  if (req.method !== "GET" && req.method !== "POST") { res.writeHead(405, { "content-type": "application/json", ...corsHeaders(origin) }); res.end(JSON.stringify({ ok: false, error: { code: "method_not_allowed" } })); return }
  const controller = new AbortController()
  res.once("close", () => controller.abort())
  try {
    const chunks = []
    const max = 1024 * 1024
    let size = 0
    for await (const chunk of req) { size += chunk.length; if (size > max) { res.writeHead(413, { ...corsHeaders(origin), "content-type": "application/json" }); res.end(JSON.stringify({ ok: false, error: { code: "body_too_large" } })); return } chunks.push(chunk) }
    const headers = {}
    for (const name of ["authorization", "content-type", "accept"]) if (typeof req.headers[name] === "string") headers[name] = req.headers[name]
    if (origin !== undefined) headers.origin = origin
    const upstream = await fetch(target + req.url, { method: req.method, headers, signal: controller.signal, ...(chunks.length === 0 ? {} : { body: Buffer.concat(chunks) }) })
    const type = upstream.headers.get("content-type") ?? "application/octet-stream"
    const responseHeaders = { ...corsHeaders(origin), "content-type": type, "cache-control": upstream.headers.get("cache-control") ?? "no-store" }
    if (type.includes("text/event-stream")) { responseHeaders["x-accel-buffering"] = "no"; responseHeaders.connection = "keep-alive" }
    res.writeHead(upstream.status, responseHeaders)
    res.flushHeaders()
    if (upstream.body !== null) {
      const reader = upstream.body.getReader()
      for (;;) {
        const { done, value } = await reader.read(); if (done) break
        if (!res.write(Buffer.from(value))) await new Promise(resolve => res.once("drain", resolve))
        if (type.includes("text/event-stream")) res.flushHeaders()
      }
    }
    res.end()
  } catch (error) {
    if (!res.headersSent) { res.writeHead(502, { ...corsHeaders(origin), "content-type": "application/json" }); res.end(JSON.stringify({ ok: false, error: { code: "PROXY_FAILED", message: error instanceof Error ? error.message : String(error) } })) } else res.end()
  }
})
server.listen(port, "127.0.0.1", () => console.log(`matter staging edge http://127.0.0.1:${String(port)} -> ${target}; allowed=${allowlist.join(",")}; sse=streaming`))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)))
