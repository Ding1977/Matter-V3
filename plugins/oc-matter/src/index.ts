/**
 * Matter plugin server part.
 *
 * Registers the portable RPC contracts that forward to the standalone Matter
 * service and owns one SSE consumer for cursor polling. The desktop window
 * only talks to these RPCs; the personal token never crosses the RPC boundary.
 *
 * @module @matter/oc-matter
 */

import { Plugin } from "@opencode/plugin"
import { MatterGateway } from "./gateway.js"
import { RPC_DEFINITIONS } from "./rpc.js"

/** Build one handler per method, forwarding to the gateway. */
function handlersFor(
  namespace: string,
  methods: Readonly<Record<string, unknown>>,
  gateway: MatterGateway,
): Record<string, (input: unknown) => Promise<unknown>> {
  const handlers: Record<string, (input: unknown) => Promise<unknown>> = {}
  for (const method of Object.keys(methods)) {
    handlers[method] = async (input: unknown): Promise<unknown> => gateway.call(namespace, method, input)
  }
  return handlers
}

export default Plugin.define({
  id: "matter",
  async setup(ctx) {
    const gateway = new MatterGateway({ options: ctx.options })
    const registrations: Array<{ dispose(): Promise<void> }> = []
    for (const definition of Object.values(RPC_DEFINITIONS)) {
      const handlers = handlersFor(definition.id, definition.methods, gateway)
      const register = ctx.rpc.register.bind(ctx.rpc) as unknown as (
        definition: unknown,
        handlers: unknown,
      ) => Promise<{ dispose(): Promise<void> }>
      registrations.push(await register(definition, handlers))
    }
    return async () => {
      await Promise.allSettled(registrations.map(registration => registration.dispose()))
      await gateway.stop()
    }
  },
})
