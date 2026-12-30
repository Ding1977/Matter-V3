/**
 * Test face of `@deepseek-ai/dsh-client-ui-primitives/client`.
 *
 * The published client entry is a `window.__ModuleLoader__.load(...)` bundle
 * that only the DSH browser runtime evaluates; the jsdom tests load the same
 * implementation from the installed package's source entry instead. Only the
 * primitives the Bots client face imports are forwarded.
 */
export { Button } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx'
export {
  focusWithoutRing, isMobileDevice,
} from '@deepseek-ai/dsh-client-ui-primitives/src/client/focus.ts'
export { isDarwinDesktop } from '@deepseek-ai/dsh-client-ui-primitives/src/client/darwin-desktop.ts'
export { Menu, MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.tsx'
export { Modal } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Modal.tsx'
export { ShortcutKeys } from '@deepseek-ai/dsh-client-ui-primitives/src/client/ShortcutKeys.tsx'
export { Switch } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Switch.tsx'
export { Toast } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Toast.tsx'
export { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tooltip.tsx'
export { closeTopModal, isBehindModal, modalSelector, useModalLayer } from '@deepseek-ai/dsh-client-ui-primitives/src/client/useModalLayer.ts'
export { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/src/client/clipboard.ts'
export { FishLogo } from '@deepseek-ai/dsh-client-ui-primitives/src/client/FishLogo.tsx'
export {
  IconAgentPresetOutlineRegular, IconAgentsOutlineRegular, IconAlarmClockOutlineRegular, IconAppsAddOutlineRegular,
  IconArchiveOutlineRegular, IconCheckCircleOutlineRegular, IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular, IconClockOutlineRegular, IconCloseOutlineRegular, IconCopyOutlineRegular,
  IconDatabaseOutlineRegular, IconEllipsisOutlineRegular, IconFolderOpenRegular, IconGlobeOutlineRegular, IconLayersOutlineRegular,
  IconLinkOutlineRegular, IconNewChatOutlineMedium, IconNewChatOutlineRegular, IconPanelLeftOutlineRegular,
  IconPersonalizationOutlineRegular, IconPinFillRegular, IconPlayOutlineRegular, IconPlusOutlineRegular,
  IconQuestionOutlineRegular, IconRefreshOutlineRegular,
  IconSearchOutlineRegular, IconSettingsOutlineRegular, IconShareOutlineRegular, IconSparkleRegular, IconShieldOutlineRegular,
  IconSkillOutlineRegular, IconSlidersTwoOutlineRegular, IconSpeakerOutlineRegular, IconTerminalOutlineRegular,
  IconTrashOutlineRegular, IconUnarchiveOutlineRegular, IconUsersOutlineRegular, IconWarningOutlineRegular,
  IconWarningTriangleOutlineRegular, IconWindowOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
