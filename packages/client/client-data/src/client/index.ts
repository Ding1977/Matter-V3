/**
 * Client data layer for Matter.
 *
 * Three layers, each importing only the ones before it: `contract` declares the
 * seam a page talks to, `domain` holds the cache and its rules, `apply` wires the
 * cache to the Host's Remote gateway.
 *
 * @module @matter/client-data/client
 */

export * from "./contract/index.ts"
export * from "./domain/cache.ts"
export * from "./apply/index.ts"
