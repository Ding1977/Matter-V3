/**
 * Type-only declaration merges for the Bots panel's embedded Home chat.
 *
 * The client bundle never imports official DSH client packages at runtime;
 * these augmentations let `sessions.retain({ source: 'botsPanelChat', ... })`
 * and the `dsh-bots.chat` slot key type-check against the official contract
 * when the official type packages are present.
 */
declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** The Bots panel retains one Bot Home Session for its embedded Conversation. */
    botsPanelChat: unknown
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** Session-scoped Conversation occurrence embedded in the Bots panel. */
    'dsh-bots.chat': {
      kind: 'single'
      scope: 'session'
      inject: { readonly openWorkspace: (workspaceId: unknown, adopt: unknown) => Promise<void> | void }
    }
  }
}
