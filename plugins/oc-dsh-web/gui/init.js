"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// gui-src/init.ts
var import_plugin = __toESM(require("@opencode/plugin"), 1);

// gui-src/core.ts
var DEFAULT_DSH_APP = "/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness";
var DEFAULT_DSH_BIN = "/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js";
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function stringOf(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : void 0;
}
function stringRecord(value) {
  if (!isRecord(value)) return {};
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}
function binFor(app) {
  const suffix = "/Contents/MacOS/";
  const index = app.lastIndexOf(suffix);
  if (index === -1) return DEFAULT_DSH_BIN;
  const bundle = app.slice(0, index);
  return `${bundle}/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`;
}
function normalizeOptions(raw) {
  const record = isRecord(raw) ? raw : {};
  const dshApp = stringOf(record["dshApp"]) ?? DEFAULT_DSH_APP;
  const dshBin = stringOf(record["dshBin"]) ?? binFor(dshApp);
  const rawPort = record["port"];
  const parsedPort = typeof rawPort === "number" ? rawPort : typeof rawPort === "string" && rawPort.trim() !== "" ? Number(rawPort) : 0;
  const port = Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 0;
  const extraArgs = Array.isArray(record["extraArgs"]) ? record["extraArgs"].filter((item) => typeof item === "string") : [];
  const dshHome = stringOf(record["dshHome"]);
  const syncScript = stringOf(record["syncScript"]);
  return {
    dshApp,
    dshBin,
    ...dshHome === void 0 ? {} : { dshHome },
    port,
    autoStart: record["autoStart"] !== false,
    autoOpen: record["autoOpen"] === true,
    syncProfile: record["syncProfile"] !== false,
    ...syncScript === void 0 ? {} : { syncScript },
    extraArgs,
    env: stringRecord(record["env"])
  };
}
function dshWebArgs(options) {
  return [options.dshBin, "web", "--no-open", "--port", String(options.port), ...options.extraArgs];
}
function childEnv(options, extra = {}) {
  return {
    ...options.env,
    ...extra,
    ELECTRON_RUN_AS_NODE: "1",
    ...options.dshHome === void 0 ? {} : { DSH_HOME: options.dshHome }
  };
}
function stripAnsi(text) {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
}
var TOKEN_URL = /https?:\/\/[^\s"'<>]+[?&]token=[^\s"'<>]+/;
function extractTokenUrl(text) {
  const match = TOKEN_URL.exec(stripAnsi(text));
  if (match === null) return null;
  const candidate = match[0].replace(/[),.;]+$/, "");
  return /^https?:\/\/[^/\s]+\/[^\s]*$/.test(candidate) ? candidate : null;
}
function baseUrlOf(tokenUrl) {
  let work = tokenUrl;
  let fragment = "";
  const hashIndex = work.indexOf("#");
  if (hashIndex !== -1) {
    fragment = work.slice(hashIndex);
    work = work.slice(0, hashIndex);
  }
  let query = "";
  const queryIndex = work.indexOf("?");
  if (queryIndex !== -1) {
    query = work.slice(queryIndex + 1);
    work = work.slice(0, queryIndex);
  }
  const authority = /^(https?:\/\/[^/\s]+)/.exec(work)?.[1];
  if (authority === void 0) return null;
  const path = work.slice(authority.length);
  if (path === "") work = `${authority}/`;
  const kept = query.split("&").filter((part) => part !== "" && part.split("=")[0] !== "token");
  return `${work}${kept.length > 0 ? `?${kept.join("&")}` : ""}${fragment}`;
}

// gui-src/init.ts
var OUTPUT_BUFFER_LIMIT = 8192;
var SYNC_SCRIPT_FILE = "sync-web-profile.mjs";
var OPEN_WAIT_ATTEMPTS = 240;
module.exports = import_plugin.default.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n");
  const App = ctx.GetService("App");
  const Process = ctx.GetService("Process");
  const Contracts = ctx.GetService("Contracts");
  const Sessions = ctx.GetService("Sessions");
  const Toast = ctx.GetService("Toast");
  const BrowserContract = Contracts.Use("browser");
  const options = normalizeOptions(ctx.options);
  let disposed = false;
  let preparing = false;
  let proc = null;
  let tokenUrl = null;
  let baseUrl = null;
  let openedOnce = false;
  const openedSessions = /* @__PURE__ */ new Set();
  let failedShown = false;
  let outputBuffer = "";
  let autoOpening = false;
  let autoOpenGeneration = 0;
  let manualOpenRequested = false;
  let manualOpenSessionId = null;
  let manualOpenGeneration = 0;
  function showError(message) {
    Toast.Error(I18n.T("plugin.title"), message);
  }
  function activeRouteSessionId() {
    const route = App.Route();
    if (route === null || route === void 0 || route.kind !== "session") return null;
    const sessionId = route.sessionId;
    return typeof sessionId === "string" && sessionId !== "" ? sessionId : null;
  }
  async function ensureSyncScript() {
    if (options.syncScript !== void 0) return options.syncScript;
    if (!options.syncProfile) return null;
    const result = await App.WriteDataFileAsync(SYNC_SCRIPT_FILE, '#!/usr/bin/env node\n/**\n * Whitelist-sync the DSH Desktop profile into the DSH Web profile.\n *\n * Reads the Desktop-owned profile (never writes it) and writes a Web profile\n * that keeps the official Web base layers, the allowlisted Web-compatible\n * bundles, the desktop patch configuration, dependencies and isolated\n * node_modules copy. The Desktop profile\'s executable packages are copied into\n * the Web profile instead of symlinking the whole directory, so plugin manager\n * writes in Web cannot mutate the Desktop profile.\n *\n * Usage: node sync-web-profile.mjs [--desktop <dir>] [--web <dir>]\n *\n * @module @matter/oc-dsh-web/sync-web-profile\n */\n\nimport fs from "node:fs"\nimport os from "node:os"\nimport path from "node:path"\n\n/** Bundles that may run on the Web surface; `dsh-desktop-host` is Electron-only. */\nconst WEB_BUNDLE_ALLOWLIST = new Set([\n  "@deepseek-ai/dsh-base",\n  "@deepseek-ai/dsh-web-app",\n  "@deepseek-ai/dsh-experimental-voice-input-bundle",\n  "@deepseek-ai/dsh-experimental-plugin-market-bundle",\n  "@deepseek-ai/dsh-experimental-auto-review",\n  "@deepseek-ai/dsh-experimental-forge-bundle",\n  "@deepseek-ai/dsh-experimental-inspector-profile",\n  "@deepseek-ai/dsh-experimental-cot-translation-bundle",\n  "@deepseek-ai/dsh-experimental-session-titles-bundle",\n  "@deepseek-ai/dsh-client-ui-connectors",\n  "@deepseek-ai/dsh-timeline",\n  "@deepseek-ai/dsh-experimental-terminal-bundle",\n  "@deepseek-ai/dsh-office-frame-forwarding-bundle",\n  "@deepseek-ai/dsh-session-auto-resume",\n  "@deepseek-ai/dsh-read-aloud-bundle",\n  "@deepseek-ai/dsh-linear",\n  "dshmarket",\n  "dsh-mermaid-pele",\n  "@matter/dsh-calendar",\n  "@local/dsh-mail",\n  "@matter/ui-workspace-hub",\n  "@matter/ui-matter",\n  "@matter/ui-gateway",\n])\n\n/** Matter bundles the Web surface always enables when they are installed in the Desktop profile. */\nconst MATTER_WEB_BUNDLES = ["@matter/ui-matter"]\n\n/**\n * Matter host/client packages the Web surface must resolve besides bundles: the\n * controllers mounted by the profile patch, the shared client cache service and\n * the appearance/gateway plugins.\n */\nconst MATTER_WEB_PACKAGES = [\n  "@matter/client-data",\n  "@matter/ui-appearance",\n  "@matter/ui-gateway",\n  "@matter/project-controller",\n  "@matter/issue-controller",\n  "@matter/document-controller",\n  "@matter/identity-controller",\n  "@matter/team-controller",\n  "@matter/comment-controller",\n  "@matter/realtime-controller",\n  "@matter/references-controller",\n]\n\nconst BASE_BUNDLES = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"]\n\n/** Resolve an installed package directory under the profile\'s node_modules, following symlinks. */\nfunction installedPackageDir(profileDir, name) {\n  const dir = path.join(profileDir, "node_modules", ...name.split("/"))\n  return fs.existsSync(path.join(dir, "package.json")) ? fs.realpathSync(dir) : undefined\n}\nconst DSH_HOME = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== "" ? process.env.DSH_HOME.trim() : path.join(os.homedir(), ".dsh")\n\nfunction flagOf(name, fallback) {\n  const index = process.argv.indexOf(`--${name}`)\n  if (index !== -1 && process.argv[index + 1] !== undefined) return path.resolve(process.argv[index + 1])\n  return fallback\n}\n\nfunction readJson(file) {\n  return JSON.parse(fs.readFileSync(file, "utf8"))\n}\n\nfunction writePrivateWithBackup(file, text) {\n  if (fs.existsSync(file)) {\n    const current = fs.readFileSync(file, "utf8")\n    if (current === text) return\n    fs.writeFileSync(`${file}.bak-oc-dsh-web`, current, { mode: 0o600 })\n    fs.chmodSync(`${file}.bak-oc-dsh-web`, 0o600)\n  }\n  fs.writeFileSync(file, text, { mode: 0o600 })\n  fs.chmodSync(file, 0o600)\n}\n\nfunction main() {\n  const desktopDir = flagOf("desktop", path.join(DSH_HOME, "profiles", "desktop"))\n  const webDir = flagOf("web", path.join(DSH_HOME, "profiles", "web"))\n  const desktopPkgFile = path.join(desktopDir, "package.json")\n  const desktopPatchFile = path.join(desktopDir, "cordis.patch.yml")\n  if (!fs.existsSync(desktopPkgFile)) {\n    throw new Error(`desktop profile package.json not found: ${desktopPkgFile}`)\n  }\n  const desktopPkg = readJson(desktopPkgFile)\n  const rawDesktopDependencies =\n    desktopPkg.dependencies !== null && typeof desktopPkg.dependencies === "object" ? desktopPkg.dependencies : {}\n  const desktopBundles = Array.isArray(desktopPkg?.dsh?.profile?.bundles) ? desktopPkg.dsh.profile.bundles : []\n\n  fs.mkdirSync(webDir, { recursive: true })\n  const webPkgFile = path.join(webDir, "package.json")\n  const existingPkg = fs.existsSync(webPkgFile) ? readJson(webPkgFile) : {}\n  const existingBundles = Array.isArray(existingPkg?.dsh?.profile?.bundles) ? existingPkg.dsh.profile.bundles : []\n  const existingDependencies =\n    existingPkg.dependencies !== null && typeof existingPkg.dependencies === "object" ? existingPkg.dependencies : {}\n\n  const allowedDesktopBundles = desktopBundles.filter(bundle => typeof bundle === "string" && WEB_BUNDLE_ALLOWLIST.has(bundle))\n  // Matter packages are mounted by the Desktop profile as patch inserts and\n  // ad-hoc node_modules links rather than bundle entries, so enable the\n  // allowlisted Matter bundles whenever the Desktop profile has the package.\n  const matterBundles = MATTER_WEB_BUNDLES.filter(\n    name => WEB_BUNDLE_ALLOWLIST.has(name) && (typeof rawDesktopDependencies[name] === "string" || installedPackageDir(desktopDir, name) !== undefined),\n  )\n  const webOnlyExisting = existingBundles.filter(bundle => typeof bundle === "string" && !BASE_BUNDLES.includes(bundle) && !allowedDesktopBundles.includes(bundle) && !matterBundles.includes(bundle) && !desktopBundles.includes(bundle))\n  const bundles = [...new Set([...BASE_BUNDLES, ...allowedDesktopBundles, ...matterBundles, ...webOnlyExisting])]\n\n  // Keep top-level dependencies backing Web-allowlisted bundles, existing Web\n  // bundles, and the Matter host/client packages; Desktop-only packages stay out.\n  const allowedNames = new Set([...bundles, ...MATTER_WEB_PACKAGES])\n  const matterNeeded = new Set([...MATTER_WEB_BUNDLES, ...MATTER_WEB_PACKAGES])\n  const desktopDependencies = {}\n  for (const name of allowedNames) {\n    const spec = rawDesktopDependencies[name]\n    if (typeof spec === "string") {\n      desktopDependencies[name] = spec\n      continue\n    }\n    if (!matterNeeded.has(name)) continue\n    const installed = installedPackageDir(desktopDir, name)\n    if (installed !== undefined) desktopDependencies[name] = `link:${installed}`\n  }\n\n  const webPkg = {\n    name: typeof existingPkg.name === "string" ? existingPkg.name : "dsh-profile-web",\n    private: true,\n    dependencies: { ...existingDependencies, ...desktopDependencies },\n    dsh: { profile: { bundles } },\n  }\n  writePrivateWithBackup(webPkgFile, `${JSON.stringify(webPkg, null, 2)}\\n`)\n\n  if (!fs.existsSync(path.join(webDir, "cordis.yml"))) {\n    fs.writeFileSync(path.join(webDir, "cordis.yml"), "[]\\n")\n  }\n  if (!fs.existsSync(path.join(webDir, "pnpm-workspace.yaml"))) {\n    fs.writeFileSync(path.join(webDir, "pnpm-workspace.yaml"), "packages:\\n  - .\\n")\n  }\n\n  let copiedPatch = false\n  if (fs.existsSync(desktopPatchFile)) {\n    const webPatchFile = path.join(webDir, "cordis.patch.yml")\n    writePrivateWithBackup(webPatchFile, fs.readFileSync(desktopPatchFile, "utf8"))\n    copiedPatch = true\n  }\n\n  let copiedModules = 0\n  const desktopModules = path.join(desktopDir, "node_modules")\n  if (fs.existsSync(desktopModules)) {\n    const webModules = path.join(webDir, "node_modules")\n    fs.rmSync(webModules, { recursive: true, force: true })\n    fs.cpSync(desktopModules, webModules, { recursive: true, verbatimSymlinks: true, force: true })\n    copiedModules = fs.readdirSync(desktopModules).length\n  }\n\n  process.stdout.write(\n    `oc-dsh-web: synced ${String(bundles.length)} bundles, ${String(Object.keys(webPkg.dependencies).length)} dependencies, ` +\n      `${String(copiedModules)} node_modules entries${copiedPatch ? ", desktop cordis.patch.yml" : ""} -> ${webDir}\\n`,\n  )\n}\n\ntry {\n  main()\n} catch (error) {\n  process.stderr.write(`oc-dsh-web: sync failed: ${error instanceof Error ? error.message : String(error)}\\n`)\n  process.exitCode = 1\n}\n');
    if (!result.ok) throw new Error(result.error ?? "sync script write failed");
    const dir = App.PluginDataDir().replace(/[\\/]+$/, "");
    return `${dir}/${SYNC_SCRIPT_FILE}`;
  }
  function tryOpen(useBase, notify, explicitSessionId) {
    if (disposed || tokenUrl === null) return false;
    const routeSessionId = activeRouteSessionId();
    if (routeSessionId === null) return false;
    const targetSessionId = explicitSessionId ?? routeSessionId;
    const target = useBase && baseUrl !== null ? baseUrl : tokenUrl;
    const contract = BrowserContract.Get();
    if (contract === null || contract === void 0) {
      if (notify) showError(I18n.T("error.browserUnavailable"));
      return false;
    }
    if (!contract.attached(targetSessionId)) return false;
    try {
      contract.open(targetSessionId, target);
      openedOnce = true;
      openedSessions.add(targetSessionId);
      return true;
    } catch {
      if (notify) showError(I18n.T("error.openFailed"));
      return false;
    }
  }
  function scheduleAutoOpen() {
    if (!options.autoOpen || disposed || tokenUrl === null || autoOpening) return;
    const currentSessionId = activeRouteSessionId();
    if (currentSessionId !== null && openedSessions.has(currentSessionId)) return;
    const generation = ++autoOpenGeneration;
    autoOpening = true;
    task.spawn(async () => {
      try {
        for (let attempt = 0; attempt < OPEN_WAIT_ATTEMPTS; attempt++) {
          if (disposed || generation !== autoOpenGeneration || tokenUrl === null || !options.autoOpen) break;
          const sessionId = activeRouteSessionId();
          if (sessionId !== null && !openedSessions.has(sessionId)) {
            if (tryOpen(openedOnce, false)) break;
            await task.wait(1);
            continue;
          }
          await task.wait(0.5);
        }
      } catch {
      } finally {
        if (generation === autoOpenGeneration) autoOpening = false;
      }
    });
  }
  function cancelAutoOpen() {
    autoOpenGeneration++;
    autoOpening = false;
  }
  function stopManualWait() {
    manualOpenGeneration++;
  }
  function clearManualRequest() {
    manualOpenRequested = false;
    manualOpenSessionId = null;
    stopManualWait();
  }
  function scheduleManualOpen() {
    if (disposed || !manualOpenRequested || tokenUrl === null) return;
    const generation = ++manualOpenGeneration;
    task.spawn(async () => {
      try {
        for (let attempt = 0; attempt < OPEN_WAIT_ATTEMPTS; attempt++) {
          if (disposed || generation !== manualOpenGeneration || tokenUrl === null) return;
          const sessionId = manualOpenSessionId ?? activeRouteSessionId();
          if (sessionId !== null && tryOpen(openedOnce, false, sessionId)) {
            clearManualRequest();
            return;
          }
          await task.wait(0.5);
        }
        if (!disposed && generation === manualOpenGeneration) {
          clearManualRequest();
          showError(I18n.T("error.openFailed"));
        }
      } catch {
      }
    });
  }
  function startWeb() {
    if (disposed) return;
    if (proc !== null && proc.Running()) return;
    cancelAutoOpen();
    stopManualWait();
    tokenUrl = null;
    baseUrl = null;
    openedOnce = false;
    openedSessions.clear();
    failedShown = false;
    outputBuffer = "";
    const handle = Process.Spawn({
      program: options.dshApp,
      args: dshWebArgs(options),
      env: childEnv(options),
      encoding: "utf8"
    });
    proc = handle;
    handle.Output.Connect((stream, text) => {
      if (stream !== "stdout" || handle !== proc) return;
      outputBuffer = `${outputBuffer}${text}`.slice(-OUTPUT_BUFFER_LIMIT);
      if (tokenUrl !== null) return;
      const found = extractTokenUrl(outputBuffer);
      if (found === null) return;
      outputBuffer = "";
      tokenUrl = found;
      baseUrl = baseUrlOf(found);
      scheduleAutoOpen();
      scheduleManualOpen();
    });
    handle.Exited.Connect((exit) => {
      if (handle !== proc) return;
      proc = null;
      cancelAutoOpen();
      clearManualRequest();
      const hadToken = tokenUrl !== null;
      tokenUrl = null;
      baseUrl = null;
      openedOnce = false;
      openedSessions.clear();
      if (!hadToken && !disposed && !exit.killed && !failedShown) {
        failedShown = true;
        if (exit.error !== void 0) {
          showError(I18n.T("error.startFailedDetail", { reason: exit.error }));
        } else {
          showError(I18n.T("error.startFailed"));
        }
      }
    });
  }
  async function prepareAndStart() {
    if (disposed || preparing) return;
    preparing = true;
    try {
      let script = null;
      try {
        script = await ensureSyncScript();
      } catch {
        if (!disposed) showError(I18n.T("error.syncFailed"));
      }
      if (script !== null && !disposed) {
        try {
          const result = await Process.RunAsync({
            program: options.dshApp,
            args: [script],
            env: childEnv(options),
            encoding: "utf8",
            timeout: 30
          });
          if (!result.ok && !disposed) showError(I18n.T("error.syncFailed"));
        } catch {
          if (!disposed) showError(I18n.T("error.syncFailed"));
        }
      }
      if (!disposed) startWeb();
    } finally {
      preparing = false;
    }
  }
  function openManually(sessionId) {
    if (disposed) return;
    const targetSessionId = sessionId ?? activeRouteSessionId();
    if (tokenUrl !== null) {
      if (targetSessionId !== null && tryOpen(openedOnce, false, targetSessionId)) {
        clearManualRequest();
        return;
      }
      manualOpenRequested = true;
      manualOpenSessionId = targetSessionId;
      scheduleManualOpen();
      return;
    }
    manualOpenRequested = true;
    manualOpenSessionId = targetSessionId;
    if (proc === null || !proc.Running()) {
      task.spawn(async () => {
        await prepareAndStart();
      });
    }
  }
  ctx.Disposing.Connect(() => {
    disposed = true;
    cancelAutoOpen();
    clearManualRequest();
    const handle = proc;
    proc = null;
    if (handle !== null && handle.Running()) handle.Kill();
  });
  Sessions.RoutedChanged.Connect(() => {
    scheduleAutoOpen();
  });
  App.RouteChanged.Connect(() => {
    scheduleAutoOpen();
  });
  if (options.autoStart) {
    task.spawn(async () => {
      await prepareAndStart();
    });
  }
  ctx.AddMenuItem({
    menu: "session.panel",
    id: "open",
    title: I18n.T("command.open"),
    description: I18n.T("command.description"),
    icon: "globe",
    order: 31,
    run(sessionId) {
      openManually(sessionId);
    }
  });
  ctx.AddCommand({
    id: "open",
    title: I18n.T("command.open"),
    description: I18n.T("command.description"),
    group: I18n.T("command.group"),
    keywords: "matter v3 dsh deepseek harness web browser \u6D4F\u89C8\u5668",
    section: "navigation",
    requiresSession: true,
    slash: { name: "matter-v3" },
    run() {
      openManually();
    }
  });
});
