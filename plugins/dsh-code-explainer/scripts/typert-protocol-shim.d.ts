/**
 * Generator-only ambient shim for Typert Remote symbol recognition.
 * Mirrors the dsh-bots staging shim without adding JSDoc tags inside the block.
 */
declare module '@deepseek-ai/dsh-typert-protocol' {
  export class RemoteError<Code extends string = string> extends Error {
    readonly code: Code
    readonly details: unknown
    constructor(code: Code, message: string, details?: unknown, options?: unknown)
  }
  export abstract class TypertRemoteService<T = never> {
    constructor(ctx: unknown, key: string)
    readonly ctx: any
  }
  export function Remote(name: string): MethodDecorator
  export function RemoteScope(key: string, name?: string): MethodDecorator
  export function bindTypertRemote(service: unknown, key: string, options?: { readonly namespace?: string }): unknown
  export function principalOf(invocation: unknown): unknown
  export interface RemoteErrorDetailsMap {}
  export interface RemoteInvocation {}
}
