# Three-column layout framework

Reusable React layout primitives for a resizable three-column page: a collapsible left sidebar, a flexible main column, and a collapsible right rail with tabs and two-pane splitting. The module depends only on React and the host's `--cal-*`/`--dsw-*` theme tokens; it does not import DSH services, slots, or calendar state.

## API

```tsx
const layout = useThreeColumnLayout({
  left: { defaultOpen: true, defaultWidth: 240, minWidth: 200, maxWidth: 320 },
  right: { defaultOpen: true, defaultWidth: 340, minWidth: 280, maxWidth: 560, defaultTab: "day" },
  minMainWidth: 400,
  storageKey: "matter.dsh-calendar:layout:v2",
});

<LayoutFrame
  layout={layout}
  labels={{ leftResizeAria, rightResizeAria }}
  left={<SidebarContent layout={layout} />}
  right={<RightRail rail={layout.right} tabs={tabs} labels={railLabels} />}
>
  <MainContent
    leftToggle={<LayoutToggle panel={layout.left} side="left" labels={{ expandAria: leftExpand }} />}
    rightToggle={<LayoutToggle panel={layout.right} side="right" labels={{ expandAria: rightExpand }} />}
  />
</LayoutFrame>
```

- `useThreeColumnLayout` owns `open`, `width`, active tabs, split state, and optional localStorage persistence per page instance. No global singleton.
- `LayoutFrame` renders push columns and, when the frame cannot keep `minMainWidth`, overlays the right rail above inert main content. Below `sidebarAutoCollapseWidth`, opening the left sidebar uses a drawer with a backdrop and inert background. Crossing from a wide frame below that threshold closes both sides once; starting narrow (a hidden preload or small window) keeps stored-open sides.
- `LayoutToggle` goes in the main header: visible when a side is closed, hidden/disabled while open. The open panel owns its collapse control.
- `RightRail` renders the tab strip, active tab body, split control, fullscreen toggle, collapse button, and a draggable/keyboard-accessible divider between two panes. Splitting an open rail grows it to a legible two-pane width (when it was narrower) and restores the prior width when the split closes. Fullscreen covers the layout frame with the same mounted content. Keyboard: Left/Right move tab focus, Enter/Space activates, Home/End jump to ends; separators resize with Arrow keys, Home/End. Tab icons hide inside narrow rail panes so both tab titles stay legible.
- `LayoutPanelGlyph` renders the official `dsw-icon-panel-left-outline-regular` sprite glyph (mirrored for the right side).

Styling lives in `layout.css` next to this file and is concatenated into the plugin stylesheet by `scripts/build.mjs`. Calendar-specific content (sidebar filters, day/upcoming rail panels) stays in the calendar UI.
