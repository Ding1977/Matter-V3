/**
 * Generator-only ambient shim for Typert Remote symbol recognition.
 *
 * DSH treats `@deepseek-ai/dsh-typert-protocol` as a workspace package, but
 * this repository installs it from npm, where the analyzer cannot attribute
 * the decorator symbol to a workspace registration. Staging maps the bare
 * specifier here so the generator sees a `declare module` ancestor; runtime
 * and typechecking keep using the installed npm protocol.
 *
 * No JSDoc comments belong inside the `declare module` block: tags there can
 * hide exports from the analyzer.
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
