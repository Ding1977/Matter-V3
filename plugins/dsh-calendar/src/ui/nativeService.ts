import { NATIVE_CHANNEL, NATIVE_ENDPOINT, type NativeRequest } from '../native/protocol';
import type { NativeRpc } from './nativeCalendar';

type RpcCall = (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => Promise<unknown>;

/**
 * Read the official connection handle structurally. No host package is imported
 * into the browser bundle, and an absent service leaves the native entry offline
 * without disturbing the local planner. Envelopes and transport errors stay for
 * the controller to classify; they are never coerced into a successful read.
 */
export function connectionNativeRpc(connection: unknown): NativeRpc | null {
  if (typeof connection !== 'object' || connection === null) return null;
  const rpc = (connection as { rpc?: unknown }).rpc;
  if (typeof rpc !== 'object' || rpc === null) return null;
  const call = (rpc as { call?: unknown }).call;
  if (typeof call !== 'function') return null;
  return (payload: NativeRequest, signal: AbortSignal) =>
    (call as RpcCall).call(rpc, NATIVE_CHANNEL, NATIVE_ENDPOINT, payload, signal);
}
