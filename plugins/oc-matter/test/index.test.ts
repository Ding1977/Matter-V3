import assert from "node:assert/strict"
import { test } from "node:test"
import plugin from "../src/index.ts"
import { PLUGIN_ERROR_CODES } from "../src/errors.ts"

test("server part defines the matter plugin and registers every RPC contract", async () => {
  assert.equal(plugin.id, "matter")
  const registered: Array<{ definition: { id: string; methods: Record<string, unknown> }; handlers: Record<string, (input: unknown) => Promise<unknown>> }> = []
  const disposed: string[] = []
  const ctx = {
    options: {},
    rpc: {
      register: async (definition: { id: string; methods: Record<string, unknown> }, handlers: Record<string, (input: unknown) => Promise<unknown>>) => {
        registered.push({ definition, handlers })
        return { dispose: async () => { disposed.push(definition.id) } }
      },
    },
  }
  const cleanup = await plugin.setup(ctx as never)
  assert.deepEqual(registered.map(item => item.definition.id).sort(), [
    "matterDocuments",
    "matterEvents",
    "matterIdentity",
    "matterIssues",
    "matterProjects",
    "matterReferences",
    "matterSystem",
  ])
  for (const item of registered) {
    assert.deepEqual(Object.keys(item.handlers).sort(), Object.keys(item.definition.methods).sort())
  }
  const issues = registered.find(item => item.definition.id === "matterIssues")
  assert.ok(issues)
  const handler = issues.handlers["list"]
  assert.ok(handler)
  const result = await handler({})
  assert.equal((result as { ok: boolean }).ok, false)
  if ((result as { ok: boolean }).ok === false) {
    assert.equal((result as { error: { code: string } }).error.code, PLUGIN_ERROR_CODES.notConfigured)
  }
  const system = registered.find(item => item.definition.id === "matterSystem")
  const status = await system?.handlers["status"]?.({})
  assert.equal((status as { ok: boolean }).ok, true)
  assert.equal(typeof cleanup, "function")
  await cleanup?.()
  assert.equal(disposed.length, 7)
})
