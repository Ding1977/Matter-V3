import { BROWSER_RPC_CHANNEL, type BrowserRpcResult } from '../shared/contracts.ts'

export interface ConnectionRpcClient {
  readonly rpc: {
    call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<BrowserRpcResult<unknown>>
  }
}

export interface ConnectionHandleLike {
  readonly connection?: ConnectionRpcClient
}

/** Call the plugin owner RPC channel through the host connection service. */
export async function callBrowserRpc(connection: ConnectionRpcClient | undefined, endpoint: string, payload: unknown = {}, signal?: AbortSignal): Promise<unknown> {
  if (connection === undefined) throw new Error('The browser host connection is unavailable.')
  const result = await connection.rpc.call(BROWSER_RPC_CHANNEL, endpoint, payload, signal)
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}
