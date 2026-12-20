import type { ReactNode } from 'react';

/** Join optional class names without introducing runtime dependencies. */
export function cx(...names: readonly (string | undefined | false)[]): string {
  return names.filter((name): name is string => typeof name === 'string' && name !== '').join(' ');
}

/**
 * Panel glyph from the official DSH icon sprite. Right-side toggles mirror the
 * left-panel outline glyph so the control matches the official expand button.
 */
export function LayoutPanelGlyph(props: { readonly side: 'left' | 'right'; readonly size?: number }): ReactNode {
  const size = props.size ?? 15;
  return (
    <svg
      width={size}
      height={size}
      className="matter-layout-glyph"
      data-side={props.side}
      aria-hidden="true"
      focusable="false"
    >
      <use href="#dsw-icon-panel-left-outline-regular" />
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
      className={cx('matter-layout-toggle', props.className)}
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
