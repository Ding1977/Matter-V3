import { NativeBridge, registerNativeRpc } from './native/bridge.js';

export const name = 'dsh-calendar';
export const inject = ['connection', 'webServer'];
export { NativeBridge, osascriptRunner } from './native/bridge.js';
export { nativeRpcHandler } from './native/bridge.js';
export { EVENTS_SCRIPT, REMINDERS_SCRIPT } from './native/scripts.js';
export * from './native/protocol.js';

export function apply(ctx: Parameters<typeof registerNativeRpc>[0]): void {
  // connection.rpc.handle already attaches the route disposal to this plugin's owner context.
  void registerNativeRpc(ctx);
}
