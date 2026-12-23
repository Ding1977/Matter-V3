import assert from "node:assert/strict"
import { test } from "node:test"
import {
  DEFAULT_DSH_APP,
  baseUrlOf,
  childEnv,
  dshWebArgs,
  extractTokenUrl,
  normalizeOptions,
  stripAnsi,
} from "../gui-src/core.ts"

test("options normalize defaults, derived bin path, port range and env", () => {
  const defaults = normalizeOptions(undefined)
  assert.equal(defaults.dshApp, DEFAULT_DSH_APP)
  assert.equal(defaults.dshBin, "/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js")
  assert.equal(defaults.port, 0)
  assert.equal(defaults.autoStart, true)
  assert.equal(defaults.autoOpen, false)
  assert.equal(defaults.syncProfile, true)

  const custom = normalizeOptions({
    dshApp: "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness",
    dshHome: "/tmp/dsh-home",
    port: "4311",
    autoStart: false,
    autoOpen: false,
    syncProfile: false,
    syncScript: "/tmp/sync.mjs",
    extraArgs: ["--host", "127.0.0.1", 42],
    env: { MATTER_TOKEN: "t", BAD: 1 },
  })
  assert.equal(custom.dshBin, "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js")
  assert.equal(custom.port, 4311)
  assert.equal(custom.autoStart, false)
  assert.equal(custom.autoOpen, false)
  assert.equal(custom.syncProfile, false)
  assert.deepEqual(custom.extraArgs, ["--host", "127.0.0.1"])
  assert.deepEqual(custom.env, { MATTER_TOKEN: "t" })
  assert.equal(normalizeOptions({ port: -1 }).port, 0)
  assert.equal(normalizeOptions({ port: 70000 }).port, 0)
  assert.equal(normalizeOptions({ port: "abc" }).port, 0)
  assert.equal(normalizeOptions({ port: 1.5 }).port, 0)
})

test("process args and environment carry Electron node mode and optional DSH_HOME", () => {
  const options = normalizeOptions({ dshHome: "/tmp/dsh", extraArgs: ["--trusted-host", "localhost:1"], env: { FOO: "bar" } })
  assert.deepEqual(dshWebArgs(options), [
    options.dshBin,
    "web",
    "--no-open",
    "--port",
    "0",
    "--trusted-host",
    "localhost:1",
  ])
  assert.deepEqual(childEnv(options), {
    FOO: "bar",
    ELECTRON_RUN_AS_NODE: "1",
    DSH_HOME: "/tmp/dsh",
  })
  assert.deepEqual(childEnv(normalizeOptions({})), { ELECTRON_RUN_AS_NODE: "1" })
})

test("token URL extraction tolerates ANSI output, logs before the URL and trailing punctuation", () => {
  const raw = "\u001b[32m[info]\u001b[0m starting...\r\ndsh web: http://127.0.0.1:53908/?token=nl9zcGqqfoeAIKJ2PIliMvld9qL-ufCMwOF72v5zjQU\r\n"
  assert.equal(extractTokenUrl(raw), "http://127.0.0.1:53908/?token=nl9zcGqqfoeAIKJ2PIliMvld9qL-ufCMwOF72v5zjQU")
  assert.equal(extractTokenUrl("dsh web: https://host.local:8080/ui/?token=abc123),"), "https://host.local:8080/ui/?token=abc123")
  assert.equal(extractTokenUrl("dsh web: http://127.0.0.1:3823/"), null)
  assert.equal(extractTokenUrl("http://127.0.0.1:3823/?token="), null)
  assert.equal(extractTokenUrl("not a url token=abc"), null)
  assert.equal(stripAnsi("\u001b[31merr\u001b[0m"), "err")
})

test("base URL drops the token query and keeps path, other query parameters and fragment", () => {
  assert.equal(baseUrlOf("http://127.0.0.1:53908/?token=abc"), "http://127.0.0.1:53908/")
  assert.equal(baseUrlOf("http://127.0.0.1:53908?token=abc"), "http://127.0.0.1:53908/")
  assert.equal(baseUrlOf("http://127.0.0.1:53908/?x=1&token=abc&y=2"), "http://127.0.0.1:53908/?x=1&y=2")
  assert.equal(baseUrlOf("https://example.test/ui/?token=abc&x=1"), "https://example.test/ui/?x=1")
  assert.equal(baseUrlOf("https://example.test/ui/?token=abc#frag"), "https://example.test/ui/#frag")
  assert.equal(baseUrlOf("not a url"), null)
})
