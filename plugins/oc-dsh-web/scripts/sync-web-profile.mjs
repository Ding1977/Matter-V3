#!/usr/bin/env node
/**
 * Whitelist-sync the DSH Desktop profile into the DSH Web profile.
 *
 * Reads the Desktop-owned profile (never writes it) and writes a Web profile
 * that keeps the official Web base layers, the allowlisted Web-compatible
 * bundles, the desktop patch configuration, dependencies and isolated
 * node_modules copy. The Desktop profile's executable packages are copied into
 * the Web profile instead of symlinking the whole directory, so plugin manager
 * writes in Web cannot mutate the Desktop profile.
 *
 * Usage: node sync-web-profile.mjs [--desktop <dir>] [--web <dir>]
 *
 * @module @matter/oc-dsh-web/sync-web-profile
 */

import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/** Bundles that may run on the Web surface; `dsh-desktop-host` is Electron-only. */
const WEB_BUNDLE_ALLOWLIST = new Set([
  "@deepseek-ai/dsh-base",
  "@deepseek-ai/dsh-web-app",
  "@deepseek-ai/dsh-experimental-voice-input-bundle",
  "@deepseek-ai/dsh-experimental-plugin-market-bundle",
  "@deepseek-ai/dsh-experimental-auto-review",
  "@deepseek-ai/dsh-experimental-forge-bundle",
  "@deepseek-ai/dsh-experimental-inspector-profile",
  "@deepseek-ai/dsh-experimental-cot-translation-bundle",
  "@deepseek-ai/dsh-experimental-session-titles-bundle",
  "@deepseek-ai/dsh-client-ui-connectors",
  "@deepseek-ai/dsh-timeline",
  "@deepseek-ai/dsh-experimental-terminal-bundle",
  "@deepseek-ai/dsh-office-frame-forwarding-bundle",
  "@deepseek-ai/dsh-session-auto-resume",
  "@deepseek-ai/dsh-read-aloud-bundle",
  "@deepseek-ai/dsh-linear",
  "dshmarket",
  "dsh-mermaid-pele",
  "@matter/dsh-calendar",
  "@local/dsh-mail",
  "@matter/ui-workspace-hub",
])

const BASE_BUNDLES = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"]
const DSH_HOME = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== "" ? process.env.DSH_HOME.trim() : path.join(os.homedir(), ".dsh")

function flagOf(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  if (index !== -1 && process.argv[index + 1] !== undefined) return path.resolve(process.argv[index + 1])
  return fallback
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"))
}

function writePrivateWithBackup(file, text) {
  if (fs.existsSync(file)) {
    const current = fs.readFileSync(file, "utf8")
    if (current === text) return
    fs.writeFileSync(`${file}.bak-oc-dsh-web`, current, { mode: 0o600 })
    fs.chmodSync(`${file}.bak-oc-dsh-web`, 0o600)
  }
  fs.writeFileSync(file, text, { mode: 0o600 })
  fs.chmodSync(file, 0o600)
}

function main() {
  const desktopDir = flagOf("desktop", path.join(DSH_HOME, "profiles", "desktop"))
  const webDir = flagOf("web", path.join(DSH_HOME, "profiles", "web"))
  const desktopPkgFile = path.join(desktopDir, "package.json")
  const desktopPatchFile = path.join(desktopDir, "cordis.patch.yml")
  if (!fs.existsSync(desktopPkgFile)) {
    throw new Error(`desktop profile package.json not found: ${desktopPkgFile}`)
  }
  const desktopPkg = readJson(desktopPkgFile)
  const rawDesktopDependencies =
    desktopPkg.dependencies !== null && typeof desktopPkg.dependencies === "object" ? desktopPkg.dependencies : {}
  const desktopBundles = Array.isArray(desktopPkg?.dsh?.profile?.bundles) ? desktopPkg.dsh.profile.bundles : []

  fs.mkdirSync(webDir, { recursive: true })
  const webPkgFile = path.join(webDir, "package.json")
  const existingPkg = fs.existsSync(webPkgFile) ? readJson(webPkgFile) : {}
  const existingBundles = Array.isArray(existingPkg?.dsh?.profile?.bundles) ? existingPkg.dsh.profile.bundles : []
  const existingDependencies =
    existingPkg.dependencies !== null && typeof existingPkg.dependencies === "object" ? existingPkg.dependencies : {}

  const allowedDesktopBundles = desktopBundles.filter(bundle => typeof bundle === "string" && WEB_BUNDLE_ALLOWLIST.has(bundle))
  const webOnlyExisting = existingBundles.filter(bundle => typeof bundle === "string" && !BASE_BUNDLES.includes(bundle) && !allowedDesktopBundles.includes(bundle) && !desktopBundles.includes(bundle))
  const bundles = [...new Set([...BASE_BUNDLES, ...allowedDesktopBundles, ...webOnlyExisting])]

  // Keep only top-level dependencies backing Web-allowlisted bundles or
  // existing Web bundles; Desktop-only packages stay out of the Web profile.
  const allowedNames = new Set(bundles)
  const desktopDependencies = Object.fromEntries(
    Object.entries(rawDesktopDependencies).filter(
      ([name, spec]) => allowedNames.has(name) && typeof spec === "string",
    ),
  )

  const webPkg = {
    name: typeof existingPkg.name === "string" ? existingPkg.name : "dsh-profile-web",
    private: true,
    dependencies: { ...existingDependencies, ...desktopDependencies },
    dsh: { profile: { bundles } },
  }
  writePrivateWithBackup(webPkgFile, `${JSON.stringify(webPkg, null, 2)}\n`)

  if (!fs.existsSync(path.join(webDir, "cordis.yml"))) {
    fs.writeFileSync(path.join(webDir, "cordis.yml"), "[]\n")
  }
  if (!fs.existsSync(path.join(webDir, "pnpm-workspace.yaml"))) {
    fs.writeFileSync(path.join(webDir, "pnpm-workspace.yaml"), "packages:\n  - .\n")
  }

  let copiedPatch = false
  if (fs.existsSync(desktopPatchFile)) {
    const webPatchFile = path.join(webDir, "cordis.patch.yml")
    writePrivateWithBackup(webPatchFile, fs.readFileSync(desktopPatchFile, "utf8"))
    copiedPatch = true
  }

  let copiedModules = 0
  const desktopModules = path.join(desktopDir, "node_modules")
  if (fs.existsSync(desktopModules)) {
    const webModules = path.join(webDir, "node_modules")
    fs.rmSync(webModules, { recursive: true, force: true })
    fs.cpSync(desktopModules, webModules, { recursive: true, verbatimSymlinks: true, force: true })
    copiedModules = fs.readdirSync(desktopModules).length
  }

  process.stdout.write(
    `oc-dsh-web: synced ${String(bundles.length)} bundles, ${String(Object.keys(webPkg.dependencies).length)} dependencies, ` +
      `${String(copiedModules)} node_modules entries${copiedPatch ? ", desktop cordis.patch.yml" : ""} -> ${webDir}\n`,
  )
}

try {
  main()
} catch (error) {
  process.stderr.write(`oc-dsh-web: sync failed: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
