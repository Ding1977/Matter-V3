/**
 * Test face of `@deepseek-ai/dsh-client-ui-primitives/client`.
 *
 * The published client entry is a `window.__ModuleLoader__.load(...)` bundle
 * that only the DSH browser runtime can evaluate; vitest loads the same
 * implementation from the package's source entry instead. Only the primitives
 * Matter uses are forwarded, so the rest of the barrel's markdown dependencies
 * never enter the test module graph.
 */

export { Button } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx"
export {
  IconApiOutlineRegular, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconDeliverDocRegular,
  IconEyeOutlineRegular, IconPlayOutlineRegular, IconSpeakerOutlineRegular, IconTerminalOutlineRegular,
  IconThinkOutlineRegular,
} from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx"
export { Input } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx"
export { Menu, MenuItemButton } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.tsx"
export { MenuSurface } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/MenuSurface.tsx"
export { Modal } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.tsx"
export { Pill } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Pill.tsx"
export { RiskConfirmation } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/RiskConfirmation.tsx"
export { SegmentedTabs } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/SegmentedTabs.tsx"
export { Switch } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Switch.tsx"
export { Toast } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Toast.tsx"
export { Tooltip } from "../node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/Tooltip.tsx"
