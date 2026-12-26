import {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
  type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode,
} from 'react';
import type { PanelController, ThreeColumnLayoutController } from './controller';
import { cx } from './chrome';

export interface LayoutResizeLabels {
  readonly leftResizeAria: string;
  readonly rightResizeAria: string;
}

export interface LayoutFrameProps {
  readonly layout: ThreeColumnLayoutController;
  readonly children: ReactNode;
  /** Left sidebar content, rendered as a resizable/collapsible first column. */
  readonly left?: ReactNode;
  /** Right rail content, rendered as a resizable/collapsible third column. */
  readonly right?: ReactNode;
  readonly labels: LayoutResizeLabels;
  readonly className?: string;
  readonly mainClassName?: string;
  readonly leftClassName?: string;
  readonly rightClassName?: string;
}

const RESIZE_STEP = 16;

interface DragState {
  readonly pointerId: number;
  readonly startX: number;
  readonly startWidth: number;
  readonly element: HTMLElement;
}

function ResizeHandle(props: {
  readonly side: 'left' | 'right';
  readonly panel: PanelController;
  readonly label: string;
  readonly dragging: boolean;
  readonly onDraggingChange: (dragging: boolean) => void;
}): ReactNode {
  const { panel, side, onDraggingChange } = props;
  const drag = useRef<DragState | null>(null);
  const draggingChangeRef = useRef(onDraggingChange);
  draggingChangeRef.current = onDraggingChange;

  const finish = useCallback((event?: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (active === null) return;
    drag.current = null;
    if (event !== undefined && active.element.hasPointerCapture?.(active.pointerId)) {
      active.element.releasePointerCapture(active.pointerId);
    }
    draggingChangeRef.current(false);
  }, []);

  // Cleanup only on unmount: re-running on a new callback identity would cancel an active drag.
  useEffect(() => () => {
    if (drag.current !== null) {
      drag.current = null;
      draggingChangeRef.current(false);
    }
  }, []);

  const onPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current !== null) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: panel.width, element: event.currentTarget };
    draggingChangeRef.current(true);
  }, [panel.width]);

  const onPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    const dx = event.clientX - active.startX;
    panel.setWidth(side === 'left' ? active.startWidth + dx : active.startWidth - dx);
  }, [panel, side]);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? RESIZE_STEP * 3 : RESIZE_STEP;
    let next: number | undefined;
    if (event.key === 'Home') next = panel.minWidth;
    else if (event.key === 'End') next = panel.maxWidth;
    else if (event.key === 'ArrowLeft') next = panel.width + (side === 'left' ? -step : step);
    else if (event.key === 'ArrowRight') next = panel.width + (side === 'left' ? step : -step);
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    panel.setWidth(next);
  }, [panel, side]);

  return (
    <div
      className="dsh-calendar-layout-handle"
      data-side={side}
      data-dragging={props.dragging || undefined}
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      aria-valuemin={panel.minWidth}
      aria-valuemax={panel.maxWidth}
      aria-valuenow={Math.round(panel.width)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => { finish(event); }}
      onPointerCancel={(event) => { finish(event); }}
      onLostPointerCapture={() => { finish(); }}
      onKeyDown={onKeyDown}
    />
  );
}

/**
 * Reusable three-column frame: optional resizable left sidebar, flexible main
 * column, and a resizable right rail. Widths arrive from the controller so a
 * consumer can persist or animate them independently. When the frame cannot
 * keep `minMainWidth`, the open right rail overlays the frame and the covered
 * main/left columns become inert. Below the auto-collapse width the left
 * sidebar opens as a drawer over the frame.
 */
export function LayoutFrame(props: LayoutFrameProps): ReactNode {
  const { layout } = props;
  const frameRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const [frameWidth, setFrameWidth] = useState(0);
  const [dragging, setDragging] = useState<'left' | 'right' | null>(null);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const previousLeftOpen = useRef(layout.left.open);
  const previousNarrow = useRef(false);
  const everWide = useRef(false);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    const measure = (): void => {
      const width = frame.getBoundingClientRect().width;
      if (Number.isFinite(width)) setFrameWidth(width);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => { window.removeEventListener('resize', measure); };
    }
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      setFrameWidth(width === undefined ? frame.getBoundingClientRect().width : width);
    });
    observer.observe(frame);
    return () => { observer.disconnect(); };
  }, []);

  const leftOpen = layout.left.open;
  const rightOpen = layout.right.open;
  const narrow = frameWidth > 0 && frameWidth < layout.sidebarAutoCollapseWidth;
  const leftDrawer = leftOpen && narrow;
  const rightFullscreen = rightOpen && layout.right.fullscreen;
  const leftColumnWidth = leftOpen && !leftDrawer ? layout.left.width : 0;
  const rightOverlay = !rightFullscreen && rightOpen && frameWidth > 0
    && frameWidth - leftColumnWidth - layout.right.width < layout.minMainWidth;

  // Crossing from a wide frame into a narrow one folds the three-column layout
  // to one column once; reopening a side afterwards is an explicit drawer
  // request, not undone. Starting narrow (a hidden preload or a small window)
  // never closes stored-open sides; only a real wide-to-narrow crossing does.
  useEffect(() => {
    const threshold = layout.sidebarAutoCollapseWidth;
    if (frameWidth >= threshold) {
      everWide.current = true;
      previousNarrow.current = false;
      return;
    }
    const nowNarrow = frameWidth > 0 && frameWidth < threshold;
    if (!nowNarrow || !everWide.current || previousNarrow.current) return;
    const timer = window.setTimeout(() => {
      previousNarrow.current = true;
      layoutRef.current.left.close();
      layoutRef.current.right.close();
    }, 360);
    return () => { window.clearTimeout(timer); };
  }, [frameWidth, layout.sidebarAutoCollapseWidth]);

  // Opening the left sidebar (including as a drawer) moves focus into it;
  // closing returns focus to the header toggle that owns the same region id.
  useEffect(() => {
    const wasOpen = previousLeftOpen.current;
    previousLeftOpen.current = leftOpen;
    if (leftOpen && !wasOpen) {
      const root = leftRef.current;
      if (root !== null) {
        const target = root.querySelector<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
        target?.focus({ preventScroll: true });
      }
    } else if (!leftOpen && wasOpen) {
      const toggles = document.querySelectorAll<HTMLButtonElement>('[data-layout-toggle][data-side="left"]');
      const toggle = [...toggles].find(element => element.getAttribute('aria-controls') === layout.left.panelId);
      toggle?.focus();
    }
  }, [leftOpen, layout.left.panelId]);

  const leftMode = !leftOpen ? 'closed' : leftDrawer ? 'drawer' : 'push';
  const rightMode = !rightOpen ? 'closed' : rightFullscreen ? 'fullscreen' : rightOverlay ? 'overlay' : 'push';
  const coverMain = rightOverlay || rightFullscreen || leftDrawer;
  const coverLeft = rightOverlay || rightFullscreen;
  const coverRight = leftDrawer && !rightOverlay && !rightFullscreen;
  const style = {
    '--dsh-calendar-left-width': `${layout.left.width}px`,
    '--dsh-calendar-right-width': `${layout.right.width}px`,
  } as CSSProperties;

  return (
    <div
      ref={frameRef}
      className={cx('dsh-calendar-layout-frame', props.className)}
      style={style}
      data-dsh-calendar-layout-frame=""
      data-left-mode={leftMode}
      data-right-mode={rightMode}
      data-dragging={dragging ?? undefined}
    >
      <div className="dsh-calendar-layout-grid">
        <div
          ref={leftRef}
          id={layout.left.panelId}
          className={cx('dsh-calendar-layout-left', props.leftClassName)}
          hidden={!leftOpen}
          inert={coverLeft ? true : undefined}
          aria-hidden={coverLeft ? true : undefined}
        >
          {props.left}
          {leftOpen && leftMode === 'push' && (
            <ResizeHandle
              side="left"
              panel={layout.left}
              label={props.labels.leftResizeAria}
              dragging={dragging === 'left'}
              onDraggingChange={(active) => { setDragging(active ? 'left' : null); }}
            />
          )}
        </div>
        <div
          className={cx('dsh-calendar-layout-main', props.mainClassName)}
          inert={coverMain ? true : undefined}
          aria-hidden={coverMain ? true : undefined}
        >
          {props.children}
        </div>
        {props.right !== undefined && (
          <div
            className={cx('dsh-calendar-layout-right', props.rightClassName)}
            hidden={!rightOpen}
            inert={coverRight ? true : undefined}
            aria-hidden={coverRight ? true : undefined}
          >
            {props.right}
            {rightOpen && rightMode === 'push' && (
              <ResizeHandle
                side="right"
                panel={layout.right}
                label={props.labels.rightResizeAria}
                dragging={dragging === 'right'}
                onDraggingChange={(active) => { setDragging(active ? 'right' : null); }}
              />
            )}
          </div>
        )}
      </div>
      {leftDrawer && !rightOverlay && (
        <div className="dsh-calendar-layout-backdrop" aria-hidden="true" onClick={() => { layout.left.close(); }} />
      )}
    </div>
  );
}
