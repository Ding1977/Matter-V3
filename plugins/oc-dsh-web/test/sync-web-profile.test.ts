import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const script = fileURLToPath(new URL("../scripts/sync-web-profile.mjs", import.meta.url))

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

test("syncs only allowlisted Desktop bundles into an isolated Web profile", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-dsh-web-sync-"))
  try {
    const desktop = path.join(root, "desktop")
    const web = path.join(root, "web")
    writeJson(path.join(desktop, "package.json"), {
      name: "dsh-profile-desktop",
      private: true,
      dependencies: {
        "@deepseek-ai/dsh-linear": "0.3.0-rc.1",
        "@local/dsh-mail": "link:/tmp/dsh-mail",
        "@deepseek-ai/dsh-desktop-host": "0.3.0-rc.1",
      },
      dsh: {
        profile: {
          bundles: [
            "@deepseek-ai/dsh-base",
            "@deepseek-ai/dsh-web-app",
            "@deepseek-ai/dsh-desktop-host",
            "@deepseek-ai/dsh-timeline",
            "@deepseek-ai/dsh-linear",
            "@local/dsh-mail",
            "@example/not-allowlisted",
          ],
        },
      },
    })
    fs.writeFileSync(path.join(desktop, "cordis.patch.yml"), "patch: desktop\n")
    const mailDir = path.join(desktop, "node_modules/@local/dsh-mail")
    fs.mkdirSync(mailDir, { recursive: true })
    fs.writeFileSync(path.join(mailDir, "index.js"), "export default 1\n")
    const linkedTarget = path.join(root, "linked-package")
    fs.mkdirSync(linkedTarget, { recursive: true })
    fs.writeFileSync(path.join(linkedTarget, "package.json"), "{\"name\":\"linked\"}\n")
    fs.symlinkSync(linkedTarget, path.join(desktop, "node_modules/@local/linked"), "dir")

    writeJson(path.join(web, "package.json"), {
      name: "dsh-profile-web",
      private: true,
      dependencies: { "web-only-dep": "^1.0.0" },
      dsh: {
        profile: {
          bundles: [
            "@deepseek-ai/dsh-base",
            "@deepseek-ai/dsh-web-app",
            "@deepseek-ai/dsh-timeline",
            "@deepseek-ai/dsh-web-only-bundle",
          ],
        },
      },
    })
    fs.writeFileSync(path.join(web, "cordis.patch.yml"), "patch: old-web\n")

    const result = spawnSync(
      process.execPath,
      [script, "--desktop", desktop, "--web", web],
      { encoding: "utf8", env: { ...process.env, DSH_HOME: root } },
    )
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /oc-dsh-web: synced 6 bundles, 3 dependencies, 1 node_modules entries/)

    const pkg = JSON.parse(fs.readFileSync(path.join(web, "package.json"), "utf8"))
    assert.deepEqual(pkg.dsh.profile.bundles, [
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-web-app",
      "@deepseek-ai/dsh-timeline",
      "@deepseek-ai/dsh-linear",
      "@local/dsh-mail",
      "@deepseek-ai/dsh-web-only-bundle",
    ])
    assert.deepEqual(pkg.dependencies, {
      "web-only-dep": "^1.0.0",
      "@deepseek-ai/dsh-linear": "0.3.0-rc.1",
      "@local/dsh-mail": "link:/tmp/dsh-mail",
    })
    assert.equal(fs.readFileSync(path.join(web, "cordis.patch.yml"), "utf8"), "patch: desktop\n")
    assert.equal(fs.readFileSync(path.join(web, "cordis.patch.yml.bak-oc-dsh-web"), "utf8"), "patch: old-web\n")
    assert.equal(fs.readFileSync(path.join(web, "cordis.yml"), "utf8"), "[]\n")
    assert.equal(fs.readFileSync(path.join(web, "pnpm-workspace.yaml"), "utf8"), "packages:\n  - .\n")
    assert.equal(fs.readFileSync(path.join(web, "node_modules/@local/dsh-mail/index.js"), "utf8"), "export default 1\n")
    const linked = path.join(web, "node_modules/@local/linked")
    assert.equal(fs.lstatSync(linked).isSymbolicLink(), true)
    assert.equal(fs.readlinkSync(linked), linkedTarget)
    // Desktop stays untouched.
    assert.equal(fs.readFileSync(path.join(desktop, "cordis.patch.yml"), "utf8"), "patch: desktop\n")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("sync script exits non-zero when the Desktop profile is missing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-dsh-web-sync-missing-"))
  try {
    const result = spawnSync(
      process.execPath,
      [script, "--desktop", path.join(root, "missing"), "--web", path.join(root, "web")],
      { encoding: "utf8", env: { ...process.env, DSH_HOME: root } },
    )
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /sync failed: desktop profile package\.json not found/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("syncs the Matter Web bundles and host/client packages from Desktop node_modules links", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-dsh-web-sync-matter-"))
  try {
    const desktop = path.join(root, "desktop")
    const web = path.join(root, "web")
    writeJson(path.join(desktop, "package.json"), {
      name: "dsh-profile-desktop",
      private: true,
      dependencies: { "@matter/dsh-calendar": "link:/tmp/dsh-calendar" },
      dsh: {
        profile: {
          bundles: [
            "@deepseek-ai/dsh-base",
            "@deepseek-ai/dsh-web-app",
            "@deepseek-ai/dsh-desktop-host",
            "@matter/dsh-calendar",
            "@matter/ui-appearance",
          ],
        },
      },
    })
    fs.writeFileSync(path.join(desktop, "cordis.patch.yml"), "- insert: []\n")
    const linked = [
      "@matter/ui-matter",
      "@matter/client-data",
      "@matter/ui-appearance",
      "@matter/ui-gateway",
      "@matter/issue-controller",
      "@matter/project-controller",
      "@matter/document-controller",
      "@matter/identity-controller",
      "@matter/team-controller",
      "@matter/comment-controller",
      "@matter/realtime-controller",
      "@matter/references-controller",
    ]
    for (const name of linked) {
      const target = path.join(root, "packages", name.replace("/", "__"))
      fs.mkdirSync(target, { recursive: true })
      fs.writeFileSync(path.join(target, "package.json"), `${JSON.stringify({ name, version: "0.0.0" })}\n`)
      const linkPath = path.join(desktop, "node_modules", ...name.split("/"))
      fs.mkdirSync(path.dirname(linkPath), { recursive: true })
      fs.symlinkSync(target, linkPath, "dir")
    }
    // A Desktop-only package outside the Matter list must stay out of the Web profile.
    const desktopOnly = path.join(root, "desktop-only")
    fs.mkdirSync(desktopOnly, { recursive: true })
    fs.writeFileSync(path.join(desktopOnly, "package.json"), "{\"name\":\"@matter/desktop-only\"}\n")
    const desktopOnlyLink = path.join(desktop, "node_modules/@matter/desktop-only")
    fs.symlinkSync(desktopOnly, desktopOnlyLink, "dir")

    const result = spawnSync(
      process.execPath,
      [script, "--desktop", desktop, "--web", web],
      { encoding: "utf8", env: { ...process.env, DSH_HOME: root } },
    )
    assert.equal(result.status, 0, result.stderr)
    const pkg = JSON.parse(fs.readFileSync(path.join(web, "package.json"), "utf8")) as {
      dsh: { profile: { bundles: string[] } }
      dependencies: Record<string, string>
    }
    assert.ok(pkg.dsh.profile.bundles.includes("@matter/ui-matter"))
    assert.ok(pkg.dsh.profile.bundles.includes("@matter/ui-appearance"))
    assert.equal(pkg.dsh.profile.bundles.includes("@matter/ui-workspace-hub"), false)
    assert.equal(pkg.dsh.profile.bundles.includes("@matter/desktop-only"), false)
    for (const name of linked) {
      const target = fs.realpathSync(path.join(root, "packages", name.replace("/", "__")))
      assert.equal(fs.realpathSync(pkg.dependencies[name].slice("link:".length)), target, name)
      const copied = path.join(web, "node_modules", ...name.split("/"))
      assert.equal(fs.lstatSync(copied).isSymbolicLink(), true, name)
      assert.equal(fs.realpathSync(copied), target, name)
    }
    assert.equal(pkg.dependencies["@matter/desktop-only"], undefined)
    assert.equal(pkg.dsh.profile.bundles.includes("@matter/desktop-only"), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
