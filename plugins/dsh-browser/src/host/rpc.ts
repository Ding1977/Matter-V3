import { BROWSER_RPC_CHANNEL, type BrowserRpcResult } from '../shared/contracts.ts'
import type { BrowserService } from './service.ts'

export interface BrowserRpcPeer {
  readonly principal?: { readonly kind?: string }
}

export interface BrowserRpcConnection {
  readonly rpc: {
    handle(
      channel: string,
      handler: (endpoint: string, payload: unknown, signal: AbortSignal, peer?: BrowserRpcPeer) => Promise<BrowserRpcResult<unknown>>,
    ): () => Promise<void> | void
  }
}

export interface BrowserRpcHostContext {
  readonly connection: BrowserRpcConnection
}

/**
 * Connection RPC handler for `/dsh-browser`.
 * Only an admitted owner Peer may call; the handler never trusts payload identity.
 */
export function createBrowserRpcHandler(service: BrowserService) {
  return async (endpoint: string, payload: unknown, signal: AbortSignal, peer?: BrowserRpcPeer): Promise<BrowserRpcResult<unknown>> => {
    if (peer?.principal?.kind !== 'owner') {
      return {
        ok: false,
        error: {
          code: 'browser_privileged_denied',
          message: 'Browser RPC requests require owner access.',
          details: {},
        },
      }
    }
    if (signal.aborted) {
      return {
        ok: false,
        error: { code: 'browser_aborted', message: 'The browser request was aborted.', details: {} },
      }
    }
    try {
      return await service.handleRpc(endpoint, payload, signal)
    } catch {
      return { ok: false, error: { code: 'browser_internal_error', message: 'The browser RPC handler failed unexpectedly.', details: {} } }
    }
  }
}

/** Register the owner-only RPC channel (disposal belongs to the calling plugin context). */
export function registerBrowserRpc(ctx: BrowserRpcHostContext, service: BrowserService): () => Promise<void> | void {
  return ctx.connection.rpc.handle(BROWSER_RPC_CHANNEL, createBrowserRpcHandler(service))
}
