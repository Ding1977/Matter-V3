/**
 * Official modal keyboard/focus ownership from @deepseek-ai/dsh-client-ui-primitives.
 * Re-exported so Compose's non-modal dialog and the Modal-backed Overlay share
 * one global layer stack (Escape, Tab containment and focus return).
 */
export { closeTopModal, isBehindModal, modalSelector, useModalLayer } from '@deepseek-ai/dsh-client-ui-primitives/client'
