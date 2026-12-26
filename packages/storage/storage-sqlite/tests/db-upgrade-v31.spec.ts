import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import { MATTER_APPLICATION_ID, MATTER_SCHEMA_VERSION, MIGRATIONS, openMatterDb } from "../src/index.ts"

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "matter-storage-upgrade-"))
  dirs.push(dir)
  return dir
}

function open(file: string) {
  return openMatterDb({ file, workspaceId: "ws-1", now: () => 1000 })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function columns(raw: DatabaseSync, table: string): string[] {
  return raw.prepare(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`).all()
    .map(row => String((row as { name: string }).name))
}

/** Build a lightweight legacy database from the ordered migrations at one version. */
function createBaseline(file: string, version: number, seed?: (raw: DatabaseSync) => void): void {
  const raw = new DatabaseSync(file)
  raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
  raw.exec("BEGIN IMMEDIATE")
  for (const migration of MIGRATIONS.filter(entry => entry.version <= version)) raw.exec(migration.sql)
  seed?.(raw)
  raw.prepare("INSERT INTO matter_meta (singleton, version) VALUES (1, ?)").run(version)
  raw.exec("COMMIT")
  raw.close()
}

function seedDocument(raw: DatabaseSync, id = "DOC-OLD", title = "Legacy document"): void {
  raw.prepare(`
    INSERT INTO document (
      id, workspace_id, kind, source, path, sort_key, title, visibility, created_by, rev, content_rev, created_at, updated_at
    ) VALUES (?, 'ws-1', 'doc', 'matter', ?, '0001', ?, 'workspace', 'USR-1', 3, 7, 100, 200)
  `).run(id, `/${id}`, title)
}

function versionOf(raw: DatabaseSync): number {
  return Number(raw.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)
}

describe("schema version 31 through 33 upgrades", () => {
  it("declares MATTER_SCHEMA_VERSION 33 and migrates v30 to v33 with idempotent labels_json reconcile", () => {
    expect(MATTER_SCHEMA_VERSION).toBe(33)
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    createBaseline(file, 30, raw => seedDocument(raw, "DOC-30"))

    const before = new DatabaseSync(file, { readOnly: true })
    expect(versionOf(before)).toBe(30)
    expect(columns(before, "document")).not.toContain("labels_json")
    before.close()

    const db = open(file)
    expect(db.read(tx => tx.documents.get("DOC-30"))).toMatchObject({
      id: "DOC-30", title: "Legacy document", labels: [], rev: 3, contentRev: 7,
    })
    const updated = db.transaction(tx => tx.documents.updateMeta("DOC-30", 3, { labels: ["评审"] }, 300))
    expect(updated.labels).toEqual(["评审"])
    db.close()

    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v30-"))).toHaveLength(1)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(versionOf(upgraded)).toBe(33)
    expect(columns(upgraded, "document").filter(name => name === "labels_json")).toHaveLength(1)
    expect({ ...upgraded.prepare("SELECT id, title, labels_json, rev, content_rev FROM document WHERE id = 'DOC-30'").get() }).toEqual({
      id: "DOC-30", title: "Legacy document", labels_json: "[\"评审\"]", rev: 4, content_rev: 7,
    })
    upgraded.close()

    // Reopening an up-to-date database runs reconcileSchema; labels_json must not be added twice.
    open(file).close()
    open(file).close()
    const reopened = new DatabaseSync(file, { readOnly: true })
    expect(versionOf(reopened)).toBe(33)
    expect(columns(reopened, "document").filter(name => name === "labels_json")).toHaveLength(1)
    expect(reopened.prepare("SELECT labels_json FROM document WHERE id = 'DOC-30'").get()?.labels_json).toBe("[\"评审\"]")
    reopened.close()
  })

  it("upgrades a v14 baseline to v33 while preserving labels, properties and documents", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    createBaseline(file, 14, raw => {
      seedDocument(raw, "DOC-14")
      raw.prepare("INSERT INTO label (id, workspace_id, name, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run("LBL-14", "ws-1", "bug", "#ff0000", 10, 10)
      raw.prepare("INSERT INTO issue_property (id, workspace_id, name, type, options_json, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run("PROP-14", "ws-1", "Severity", "select", "[]", 1, 10)
    })

    const before = new DatabaseSync(file, { readOnly: true })
    expect(versionOf(before)).toBe(14)
    expect(columns(before, "document")).not.toContain("labels_json")
    expect(columns(before, "document")).not.toContain("team_id")
    before.close()

    const db = open(file)
    expect(db.read(tx => tx.documents.list("ws-1")).map(doc => doc.id)).toEqual(["DOC-14"])
    expect(db.read(tx => tx.labels.list("ws-1")).map(label => label.id)).toEqual(["LBL-14"])
    expect(db.read(tx => tx.issueProperties.list("ws-1")).map(property => property.id)).toEqual(["PROP-14"])
    db.close()

    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v14-"))).toHaveLength(1)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(versionOf(upgraded)).toBe(33)
    expect(columns(upgraded, "document").filter(name => name === "labels_json")).toHaveLength(1)
    expect(columns(upgraded, "document")).toContain("team_id")
    expect(columns(upgraded, "project")).toEqual(expect.arrayContaining(["team_id", "summary", "icon", "color", "update_cadence"]))
    expect({ ...upgraded.prepare("SELECT id, title, labels_json, rev, content_rev FROM document WHERE id = 'DOC-14'").get() }).toEqual({
      id: "DOC-14", title: "Legacy document", labels_json: null, rev: 3, content_rev: 7,
    })
    upgraded.close()

    open(file).close()
    const reopened = new DatabaseSync(file, { readOnly: true })
    expect(versionOf(reopened)).toBe(33)
    expect(columns(reopened, "document").filter(name => name === "labels_json")).toHaveLength(1)
    reopened.close()
  })

  it("upgrades a v27 baseline to v33 and reconciles mainline team and project columns idempotently", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    createBaseline(file, 27, raw => {
      seedDocument(raw, "DOC-27")
      raw.prepare("INSERT INTO project (id, workspace_id, key, title, status, rev, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 2, 10, 20)")
        .run("PRJ-27", "ws-1", "OLD", "Legacy project", "active")
      raw.prepare("INSERT INTO team (id, workspace_id, name, slug, visibility, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'workspace', 'USR-1', 10, 10)")
        .run("TEAM-27", "ws-1", "Legacy team", "legacy-team")
    })

    const before = new DatabaseSync(file, { readOnly: true })
    expect(versionOf(before)).toBe(27)
    expect(columns(before, "document")).not.toContain("labels_json")
    expect(columns(before, "project")).not.toContain("team_id")
    expect(existsSync(file)).toBe(true)
    before.close()

    const db = open(file)
    expect(db.read(tx => tx.documents.list("ws-1")).map(doc => doc.id)).toEqual(["DOC-27"])
    expect(db.read(tx => tx.projects.list("ws-1")).map(project => project.id)).toEqual(["PRJ-27"])
    db.close()

    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v27-"))).toHaveLength(1)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(versionOf(upgraded)).toBe(33)
    expect(columns(upgraded, "document").filter(name => name === "labels_json")).toHaveLength(1)
    expect(columns(upgraded, "document")).toContain("team_id")
    expect(columns(upgraded, "issue")).toContain("team_id")
    expect(columns(upgraded, "project")).toEqual(expect.arrayContaining(["team_id", "summary", "icon", "color", "update_cadence"]))
    expect({ ...upgraded.prepare("SELECT id, key, title, team_id, summary FROM project WHERE id = 'PRJ-27'").get() }).toEqual({
      id: "PRJ-27", key: "OLD", title: "Legacy project", team_id: null, summary: null,
    })
    expect({ ...upgraded.prepare("SELECT id, name FROM team WHERE id = 'TEAM-27'").get() }).toEqual({
      id: "TEAM-27", name: "Legacy team",
    })
    expect({ ...upgraded.prepare("SELECT id, labels_json FROM document WHERE id = 'DOC-27'").get() }).toEqual({
      id: "DOC-27", labels_json: null,
    })
    upgraded.close()

    open(file).close()
    const reopened = new DatabaseSync(file, { readOnly: true })
    expect(versionOf(reopened)).toBe(33)
    expect(columns(reopened, "document").filter(name => name === "labels_json")).toHaveLength(1)
    reopened.close()
  })
})
