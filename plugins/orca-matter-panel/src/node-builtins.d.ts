// Minimal declarations for the Node built-ins the worker and its tests use. Orca's generated
// typings cover `orca*` only, so these stay local to the plugin.
declare module 'node:fs' {
  export interface Stats {
    isFile(): boolean
    isSymbolicLink(): boolean
    isDirectory?(): boolean
    mode: number
  }
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function writeFileSync(
    path: string,
    data: string,
    options?: { mode?: number; encoding?: 'utf8' } | string
  ): void
  export function chmodSync(path: string, mode: number): void
  export function mkdirSync(path: string, options?: { recursive?: boolean; mode?: number }): string | undefined
  export function mkdtempSync(prefix: string): string
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
  export function cpSync(
    source: string,
    destination: string,
    options?: { recursive?: boolean; verbatimSymlinks?: boolean; force?: boolean }
  ): void
  export function readdirSync(path: string): string[]
  export function statSync(path: string): Stats
  export function lstatSync(path: string): Stats
  export function symlinkSync(target: string, path: string, type?: 'dir' | 'file'): void
  export function readlinkSync(path: string): string
  export function realpathSync(path: string): string
  export function unlinkSync(path: string): void
}

declare module 'node:fs/promises' {
  export function mkdtemp(prefix: string): Promise<string>
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
}

declare module 'node:child_process' {
  export interface ReadableLike {
    on(event: 'data', listener: (chunk: { toString(): string } | string) => void): unknown
    destroy?(): void
  }
  export interface SpawnedChild {
    pid?: number
    stdout?: ReadableLike | null
    stderr?: ReadableLike | null
    on(event: 'exit', listener: (code: number | null, signal: string | null) => void): unknown
    on(event: 'error', listener: (error: Error) => void): unknown
    kill(signal?: string): boolean
  }
  export function spawn(
    command: string,
    args: readonly string[],
    options?: {
      env?: Record<string, string | undefined>
      cwd?: string
      stdio?: unknown
      detached?: boolean
    }
  ): SpawnedChild
  export function execFileSync(
    command: string,
    args: readonly string[],
    options?: {
      timeout?: number
      encoding?: 'utf8'
      stdio?: unknown
      env?: Record<string, string | undefined>
    }
  ): string
  export function execFile(
    command: string,
    args: readonly string[],
    options: {
      timeout?: number
      maxBuffer?: number
      env?: Record<string, string | undefined>
      cwd?: string
      encoding?: 'utf8'
    },
    callback: (
      error: (Error & { code?: unknown; killed?: boolean }) | null,
      stdout: string,
      stderr: string
    ) => void
  ): { kill(): boolean }
}

declare module 'node:os' {
  export function tmpdir(): string
  export function homedir(): string
}

declare module 'node:path' {
  export function join(...parts: string[]): string
  export function resolve(...parts: string[]): string
  export function dirname(path: string): string
}

declare const process: {
  readonly platform: string
  readonly env: Record<string, string | undefined>
  readonly cwd: () => string
  readonly pid: number
  readonly execPath: string
  readonly argv: string[]
  kill(pid: number, signal?: string | number): boolean
  on(event: string, listener: (...args: unknown[]) => void): unknown
}
