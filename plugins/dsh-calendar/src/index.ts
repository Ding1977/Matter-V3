import { NativeBridge, registerNativeRpc } from './native/bridge.js';
import { Config, normalizeHostConfig } from './host/config.js';
import { attachCalendarStore } from './host/storage.js';
import type { HostConfig } from './host/config.js';

export const name = 'dsh-calendar';
export const inject: string[] = [];
export { Config };

interface HostScope {
  connection: { rpc: { handle(channel: string, handler: (...args: unknown[]) => unknown): () => Promise<void> } };
  webServer: unknown;
  storageDomain: unknown;
  effect(fn: () => (() => void) | void, label?: string): void;
}

interface HostContext extends HostScope {
  inject(deps: string[], callback: (scope: HostScope) => void): unknown;
}

export function apply(ctx: HostContext, input?: unknown): void {
  const config: HostConfig = normalizeHostConfig(input ?? {});
  const bridge = new NativeBridge(undefined, {
    readTimeoutMs: config.nativeReadTimeoutMs,
    maxOutputBytes: config.nativeMaxOutputBytes,
    reminderSpinMs: config.nativeReminderSpinMs,
  });
  // Optional services: the plugin stays active in profiles without a WebServer or
  // storage domain; local planner features that need DSH storage degrade to an
  // explicit unavailable state instead of throwing at activation.
  ctx.inject(['connection', 'webServer'], (scope) => {
    registerNativeRpc(scope as unknown as Parameters<typeof registerNativeRpc>[0], bridge, {
      minIntervalMs: config.nativeMinIntervalMs,
      maxConcurrent: config.nativeMaxConcurrent,
      maxConcurrentPerPeer: config.nativeMaxConcurrentPerPeer,
    });
  });
  ctx.inject(['connection', 'webServer', 'storageDomain'], (scope) => {
    attachCalendarStore(scope as unknown as Parameters<typeof attachCalendarStore>[0], config.storeMaxRecordBytes);
  });
}
