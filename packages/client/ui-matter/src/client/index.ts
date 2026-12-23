/**
 * Client entry for the Matter right-sidebar tabs.
 *
 * The assembly point is `apply/index.ts`: it registers the workspace page tab
 * and the issue detail tab on the shell's right sidebar. Everything else is a
 * layer re-export: contract types, pure domain rules, read sources, views and
 * the templates they share.
 *
 * @module @matter/ui-matter/client
 */

export * from "./apply/index.ts"
export * from "./contract/index.ts"
export * from "./detail/contract.ts"
export * from "./detail/registry.ts"
export * from "./detail/activity-events.ts"
export * from "./detail/activity-registry.tsx"
export * from "./domain/index.ts"
export * from "./locale.ts"
export * from "./sample.ts"
export * from "./source.ts"
export * from "./views/IssueDetailView.tsx"
export * from "./views/MembersSection.tsx"
export * from "./views/MatterCentralPage.tsx"
export * from "./views/DocumentDetailView.tsx"
export * from "./views/DocumentsSection.tsx"
export * from "./views/DetailTopBar.tsx"
export * from "./views/DocumentDetailTopBar.tsx"
export * from "./views/MatterPage.tsx"
export * from "./views/WorkspaceView.tsx"
export * from "./templates/index.ts"
