/**
 * Static provider descriptors and the runtime shape the host assembles from
 * them. A provider module owns its route, catalog source, credential policy,
 * account posture, and balance adapter; the host only iterates descriptors.
 *
 * @module @matter/llm-controller/provider-types
 */

import type { CatalogSource } from "@matter/llm-catalog-kit"
import type { ProviderAccount } from "@matter/llm-accounting"
import type { BalanceAdapter } from "@matter/llm-balance"
import type { PriceBook } from "@matter/llm-pricing"

/** Provider settings a managed route writes into `llm-pi-ai`. */
export interface OfficialRoute {
  /** Wire protocol every model on the route speaks. */
  readonly api: string
  /** Route endpoint. */
  readonly baseURL: string
  /** Extra profile fields: display name, credential reference. */
  readonly extras?: Readonly<Record<string, unknown>>
}

/** One daily usage row for the account page. */
export interface UsageDay {
  /** Calendar day, `YYYY-MM-DD`. */
  readonly date: string
  /** Charged cost in {@link currency}. */
  readonly cost: number
  /** Currency of {@link cost}. */
  readonly currency: string
  /** Total tokens, including cache traffic. */
  readonly tokens: number
  /** Request count. */
  readonly requests: number
}

/** One provider's daily usage history and where it came from. */
export interface ProviderUsage {
  /** Upstream console history, or this machine's ledger. */
  readonly source: "upstream" | "ledger"
  /** Rows in ascending day order. */
  readonly days: readonly UsageDay[]
}

/** Credential seam that resolves and can store a reference. */
export interface CredentialsLike {
  resolve(ref: string): Promise<{ readonly value?: string } | undefined>
  set?(ref: string, value: string): Promise<void>
}

/** Context a descriptor uses to resolve or prepare credentials. */
export interface ProviderCredentialContext {
  /** Credential service, when the host has one. */
  readonly credentials?: CredentialsLike
}

/** Request metadata passed to a descriptor's header hook. */
export interface ProviderHeaderRequest {
  /** Route provider id selected by the request. */
  readonly provider?: string
  /** Conversation/session id, when the caller supplied one. */
  readonly sessionId?: unknown
}

/** Inputs a descriptor needs to build its catalog source. */
export interface ProviderSourceDeps {
  /** Resolve the current credential on each observation. */
  resolveKey(): Promise<string | undefined>
  /** Per-provider reference price books filled by the source. */
  readonly books: Map<string, PriceBook>
}

/** One provider's static declaration. */
export interface ProviderDescriptor {
  /** Canonical provider id. */
  readonly provider: string
  /** Provider label shown by settings surfaces. */
  readonly displayName: string
  /** Official `llm-pi-ai` route. */
  readonly route: OfficialRoute
  /** Accounting posture without the provider/balance-source identity. */
  readonly account: Omit<ProviderAccount, "provider" | "balanceSource">
  /** Create the balance adapter for this provider. */
  readonly balance: () => BalanceAdapter
  /** Build the catalog observation path. */
  readonly createSource: (deps: ProviderSourceDeps) => CatalogSource
  /** Resolve the current credential for catalog and balance reads. */
  readonly resolveKey: (ctx: ProviderCredentialContext) => Promise<string | undefined>
  /** Store a credential read from a provider-specific local source. */
  readonly prepareKey?: (ctx: ProviderCredentialContext, key: string) => Promise<void>
  /** Add provider-required request headers before dispatch. */
  readonly prepareHeaders?: (request: ProviderHeaderRequest, headers: Headers, fallbackSession: string) => void
  /** Upstream daily usage rows, when the provider exposes them. */
  readonly fetchUsageDays?: (signal?: AbortSignal) => Promise<readonly UsageDay[]>
}

/** One provider instance this Host generation observes and mirrors. */
export interface ManagedProvider {
  /** Static declaration. */
  readonly descriptor: ProviderDescriptor
  /** Canonical provider id. */
  readonly provider: string
  /** Official route written for this provider. */
  readonly route: OfficialRoute
  /** Catalog observation path. */
  readonly source: CatalogSource
  /** Accounting posture. */
  readonly account: ProviderAccount
  /** Balance adapter used by refresh actions. */
  readonly balance: BalanceAdapter
  /** Reference price books collected by the catalog source. */
  readonly books: Map<string, PriceBook>
  /** Resolve the credential used by balance refreshes and source snapshots. */
  resolveKey(): Promise<string | undefined>
}
