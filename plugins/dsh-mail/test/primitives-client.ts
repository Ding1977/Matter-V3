/**
 * Test face of `@deepseek-ai/dsh-client-ui-primitives/client`.
 *
 * The published client entry is a `window.__ModuleLoader__.load(...)` bundle
 * that only the DSH browser runtime evaluates; the jsdom tests load the same
 * implementation from the installed package's source entry instead. Only the
 * primitives the Mail client face imports are forwarded.
 */
export { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
export { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Checkbox.tsx'
export { Input } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx'
export { Menu } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.tsx'
export { Modal } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.tsx'
export { Switch } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Switch.tsx'
export { Tag } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx'
export { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tooltip.tsx'
export { closeTopModal, isBehindModal, modalSelector, useModalLayer } from '@deepseek-ai/dsh-client-ui-primitives/src/client/useModalLayer.ts'
