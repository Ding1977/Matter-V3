# Three-column layout framework

Reusable React layout primitives for a resizable three-column page: a collapsible left sidebar, a flexible main column, and a collapsible right rail with tabs and two-pane splitting. The module depends only on React and the host's `--dsw-*` theme tokens via the calendar stylesheet; it defines internal `--dsh-calendar-*` geometry variables and `dsh-calendar-layout-*` / `dsh-calendar-rail-*` class names so it never collides with other plugins. It does not import DSH services, slots, or calendar state, and never reads or writes browser storage.

## API

```tsx
const layout = useThreeColumnLayout({
  left: { defaultOpen: true, defaultWidth: 240, minWidth: 200, maxWidth: 320 },
  right: { defaultOpen: true, defaultWidth: 340, minWidth: 280, maxWidth: 560, defaultTab: "day", splitMinWidth: 500 },
  minMainWidth: 400,
  persisted: {
    initial: hostLoadedLayout, // undefined while the Host read is pending; null when no record exists
    save: (state) => saveLayoutToHost(state),
  },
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

- `useThreeColumnLayout` owns `open`, `width`, active tabs, split state, and optional Host persistence (`persisted.initial` is applied once while untouched; `persisted.save` runs after user changes only). No global singleton, no localStorage; a late snapshot is ignored after the user interacts.
- `LayoutFrame` renders push columns and, when the frame cannot keep `minMainWidth`, overlays the right rail above inert main content. Below `sidebarAutoCollapseWidth`, opening the left sidebar uses a drawer with a backdrop and inert background. Crossing from a wide frame below that threshold closes both sides once; starting narrow keeps stored-open sides. Pointer drag uses stable callback refs and pointer capture; keyboard separators move with Arrow keys/Home/End.
- `LayoutToggle` goes in the main header: visible when a side is closed, hidden/disabled while open. The open panel owns its collapse control.
- `RightRail` renders a tab strip (each tab has plain-string `title` and `aria-label`; narrow panes keep full labels in a horizontally scrollable strip instead of ellipsis), active tab body, split control, fullscreen toggle, collapse button, and a draggable/keyboard-accessible divider between two panes. Splitting an open rail grows it to `splitMinWidth` (when it was narrower) and restores the prior width when the split closes. Fullscreen covers the layout frame with the same mounted content. Keyboard: Left/Right move tab focus, Enter/Space activates, Home/End jump to ends; separators resize with Arrow keys, Home/End.
- `LayoutPanelGlyph` renders inline panel-outline SVG paths (same geometry as the host's panel-left glyph, mirrored by CSS for the right side) with no dependency on a host sprite id or another plugin's DOM.

Styling lives in `layout.css` next to this file and is concatenated into the plugin stylesheet by `scripts/build.mjs`. Calendar-specific content (sidebar filters, day/upcoming rail panels) stays in the calendar UI.
