/** Type declarations for the Node ESM v1→v2 migration script. */
export interface MigrationArgs {
  apply: boolean
  yes: boolean
  json: boolean
  createHomeSessions: boolean
  source?: string
  target?: string
  report?: string
  backup?: string
  help?: boolean
}
export interface ParsedArgs { options?: MigrationArgs; error?: string }
export declare function parseArgs(argv: readonly string[]): ParsedArgs
export declare function getVersion(): number
export declare function main(argv?: readonly string[], opts?: { clock?: number }): number
export declare function parseRecordDocument(text: string): { version?: number; record?: unknown; error?: string }
export declare function readPerRecordTree(dir: string): {
  exists: boolean
  tables: any
  global?: any
  errors: any[]
}
export declare function planMigration(tree: any, options?: { clock?: number; createHomeSessions?: boolean }): any
