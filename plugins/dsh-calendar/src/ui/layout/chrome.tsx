import type { ReactNode } from 'react';

/** Join optional class names without introducing runtime dependencies. */
export function cx(...names: readonly (string | undefined | false)[]): string {
  return names.filter((name): name is string => typeof name === 'string' && name !== '').join(' ');
}

/**
 * Panel glyph copied from DSH's panel-left outline artwork as inline paths; no
 * host icon sprite id or another plugin's DOM is referenced. Right-side toggles
 * mirror the left-panel glyph so the control matches the official expand button.
 */
export function LayoutPanelGlyph(props: { readonly side: 'left' | 'right'; readonly size?: number }): ReactNode {
  const size = props.size ?? 15;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      className="dsh-calendar-layout-glyph"
      data-side={props.side}
      aria-hidden="true"
      focusable="false"
    >
      <path vectorEffect="non-scaling-stroke" d="M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5C1.5 14.0523 1.94772 14.5 2.5 14.5H13.5C14.0523 14.5 14.5 14.0523 14.5 13.5V2.5C14.5 1.94772 14.0523 1.5 13.5 1.5Z" />
      <path vectorEffect="non-scaling-stroke" d="M5.5 1.5V14.5" />
    </svg>
  );
}

export interface LayoutToggleLabels {
  /** Accessible name while the side panel is closed. */
  readonly expandAria: string;
}

export interface LayoutToggleProps {
  readonly panel: { readonly open: boolean; readonly panelId: string; readonly toggle: () => void };
  readonly side: 'left' | 'right';
  readonly labels: LayoutToggleLabels;
  readonly className?: string;
}

/**
 * Header button that reopens a collapsed side column. While the column is open
 * it keeps its footprint but is disabled and hidden (CSS); the open column's
 * own collapse control is the single close entry, matching DSH's sidebar chrome.
 */
export function LayoutToggle(props: LayoutToggleProps): ReactNode {
  const { panel, labels } = props;
  return (
    <button
      type="button"
      className={cx('dsh-calendar-layout-toggle', props.className)}
      data-layout-toggle=""
      data-side={props.side}
      data-open={panel.open ? 'true' : 'false'}
      disabled={panel.open}
      aria-controls={panel.panelId}
      aria-expanded={panel.open}
      aria-label={labels.expandAria}
      title={labels.expandAria}
      onClick={panel.toggle}
    >
      <LayoutPanelGlyph side={props.side} />
    </button>
  );
}
