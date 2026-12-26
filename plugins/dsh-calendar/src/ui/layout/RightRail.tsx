import {
  useCallback, useEffect, useId, useRef, useState,
  type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode,
} from 'react';
import type { RightRailController } from './controller';
import { cx, LayoutPanelGlyph } from './chrome';

/** All visible copy and accessible names come from the consuming feature. */
export interface RightRailLabels {
  readonly collapseAria: string;
  readonly tabsAria: string;
  readonly splitAria: string;
  readonly unsplitAria: string;
  readonly fullscreenAria: string;
  readonly exitFullscreenAria: string;
  readonly paneResizeAria: string;
  readonly emptyTitle?: string;
  readonly emptyBody?: string;
}

/** One reusable rail tab. Content stays owned by the consuming feature. */
export interface RightRailTab {
  readonly id: string;
  /** Plain title text; the tab exposes it as text and as a hover title/tooltip. */
  readonly title: string;
  readonly content: ReactNode;
  /** Keep the visited body mounted across tab switches and rail close. */
  readonly keepMounted?: boolean;
}

export interface RightRailProps {
  readonly rail: RightRailController;
  readonly tabs: readonly RightRailTab[];
  readonly labels: RightRailLabels;
  /** Overrides the tab list's accessible name for the surrounding landmark. */
  readonly ariaLabel?: string;
  readonly className?: string;
}

const MIN_SPLIT_RATIO = 0.2;
const MAX_SPLIT_RATIO = 0.8;
const SPLIT_STEP = 0.05;

/** Official DSH split-pane glyph (two equal panes with a centre divider). */
function SplitGlyph(): ReactNode {
  return (
    <svg width="16" height="16" className="dsh-calendar-rail-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      <path d="M13.5 1.5H2.5C1.94772 1.5 1.5 1.94772 1.5 2.5V13.5C1.5 14.0523 1.94772 14.5 2.5 14.5H13.5C14.0523 14.5 14.5 14.0523 14.5 13.5V2.5C14.5 1.94772 14.0523 1.5 13.5 1.5Z" stroke="currentColor" />
      <path d="M8 1.5V14.5" stroke="currentColor" />
    </svg>
  );
}

/** Official DSH expand-to-fullscreen glyph from the shared product artwork. */
function FullscreenGlyph(): ReactNode {
  return (
    <svg width="16" height="16" className="dsh-calendar-rail-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      <path d="M2.33203 10.4054V13.1681C2.33229 13.444 2.55605 13.6681 2.83203 13.6681H5.49512V14.6681H2.83203C2.00376 14.6681 1.33229 13.9963 1.33203 13.1681V10.4054H2.33203ZM14.6689 13.1681C14.6687 13.996 13.9968 14.6676 13.1689 14.6681H10.4951V13.6681H13.1689C13.4445 13.6676 13.6687 13.4437 13.6689 13.1681V10.4054H14.6689V13.1681ZM13.1689 1.33118C13.9969 1.33163 14.6688 2.00315 14.6689 2.83118V5.4054H13.6689V2.83118C13.6688 2.55544 13.4446 2.33162 13.1689 2.33118H10.4951V1.33118H13.1689ZM5.49512 2.33118H2.83203C2.55598 2.33118 2.33218 2.55516 2.33203 2.83118V5.4054H1.33203V2.83118C1.33218 2.00288 2.00369 1.33118 2.83203 1.33118H5.49512V2.33118Z" fill="currentColor" />
    </svg>
  );
}

/** Official DSH restore-from-fullscreen glyph from the shared product artwork. */
function ExitFullscreenGlyph(): ReactNode {
  return (
    <svg width="16" height="16" className="dsh-calendar-rail-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      <path d="M9 2.5V6C9 6.26522 9.10536 6.51957 9.29289 6.70711C9.48043 6.89464 9.73478 7 10 7H13.5" stroke="currentColor" />
      <path d="M7 13.5V10C7 9.73478 6.89464 9.48043 6.70711 9.29289C6.51957 9.10536 6.26522 9 6 9H2.5" stroke="currentColor" />
    </svg>
  );
}

function activeTabOf(tabs: readonly RightRailTab[], id: string | null | undefined, exclude?: string): RightRailTab | undefined {
  const chosen = tabs.find(tab => tab.id === id);
  if (chosen !== undefined) return chosen;
  const alternative = tabs.find(tab => tab.id !== exclude);
  return alternative ?? tabs[0];
}

/**
 * Token-only right rail chrome: one tab strip (or two split panes), a single
 * scrolling body per pane, and a guide-like empty state. It owns no business
 * data or service subscriptions.
 */
export function RightRail(props: RightRailProps): ReactNode {
  const { rail, tabs, labels } = props;
  const baseId = useId();
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const collapseRef = useRef<HTMLButtonElement>(null);
  const panesRef = useRef<HTMLDivElement>(null);
  const splitDrag = useRef<{ pointerId: number; element: HTMLElement } | null>(null);
  const wasOpen = useRef(rail.open);
  const restoreFocusOnClose = useRef(false);
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set());
  const [draggingSplit, setDraggingSplit] = useState(false);

  const splitActive = rail.split && tabs.length > 1;
  const paneCount = splitActive ? 2 : 1;
  const primaryTab = activeTabOf(tabs, rail.activeTabId);
  const secondaryTab = activeTabOf(tabs, rail.secondaryActiveTabId, primaryTab?.id);
  const activeTabs = paneCount === 2 ? [primaryTab, secondaryTab] : [primaryTab];
  const canSplit = tabs.length > 1;

  useEffect(() => {
    if (!rail.open || primaryTab === undefined) return;
    const keys = [`0:${primaryTab.id}`];
    if (paneCount === 2 && secondaryTab !== undefined) keys.push(`1:${secondaryTab.id}`);
    setVisited(current => {
      const missing = keys.filter(key => !current.has(key));
      if (missing.length === 0) return current;
      const next = new Set(current);
      for (const key of missing) next.add(key);
      return next;
    });
  }, [rail.open, paneCount, primaryTab, secondaryTab]);

  useEffect(() => {
    const previouslyOpen = wasOpen.current;
    wasOpen.current = rail.open;
    if (rail.open && !previouslyOpen) {
      if (primaryTab !== undefined) tabRefs.current.get(`0:${primaryTab.id}`)?.focus();
      else collapseRef.current?.focus();
    } else if (!rail.open && previouslyOpen && restoreFocusOnClose.current) {
      restoreFocusOnClose.current = false;
      const toggles = document.querySelectorAll<HTMLButtonElement>('[data-layout-toggle][data-side="right"]');
      const toggle = [...toggles].find(element => element.getAttribute('aria-controls') === rail.panelId);
      toggle?.focus();
    }
  }, [rail.open, rail.panelId, primaryTab]);

  useEffect(() => () => {
    const active = splitDrag.current;
    if (active !== null) {
      splitDrag.current = null;
      if (active.element.hasPointerCapture?.(active.pointerId)) active.element.releasePointerCapture(active.pointerId);
    }
  }, []);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, tabIndex: number, paneIndex: number): void => {
    let next: number | undefined;
    if (event.key === 'ArrowRight') next = (tabIndex + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (tabIndex - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const target = tabs[next];
    if (target !== undefined) tabRefs.current.get(`${paneIndex}:${target.id}`)?.focus();
  };

  const onSplitPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const active = splitDrag.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    const bounds = panesRef.current?.getBoundingClientRect();
    if (bounds === undefined || bounds.width <= 0) return;
    rail.setSplitRatio((event.clientX - bounds.left) / bounds.width);
  }, [rail]);

  const finishSplitDrag = useCallback((event?: PointerEvent<HTMLDivElement>) => {
    const active = splitDrag.current;
    if (active === null) return;
    splitDrag.current = null;
    if (event !== undefined && active.element.hasPointerCapture?.(active.pointerId)) {
      active.element.releasePointerCapture(active.pointerId);
    }
    setDraggingSplit(false);
  }, []);

  const onSplitPointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || splitDrag.current !== null) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    splitDrag.current = { pointerId: event.pointerId, element: event.currentTarget };
    setDraggingSplit(true);
  }, []);

  const onSplitKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    let next: number | undefined;
    if (event.key === 'ArrowLeft') next = rail.splitRatio - SPLIT_STEP;
    else if (event.key === 'ArrowRight') next = rail.splitRatio + SPLIT_STEP;
    else if (event.key === 'Home') next = MIN_SPLIT_RATIO;
    else if (event.key === 'End') next = MAX_SPLIT_RATIO;
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    rail.setSplitRatio(next);
  }, [rail]);

  const tabKey = (paneIndex: number, id: string): string => `${baseId}-p${paneIndex}-tab-${id}`;
  const panelKey = (paneIndex: number, id: string): string => `${baseId}-p${paneIndex}-panel-${id}`;

  const renderStrip = (paneIndex: number, active: RightRailTab | undefined, isLastPane: boolean): ReactNode => (
    <div className="dsh-calendar-rail-strip">
      {tabs.length > 0 && (
        <div className="dsh-calendar-rail-tablist" role="tablist" aria-label={labels.tabsAria}>
          {tabs.map((tab, index) => {
            const selected = tab.id === active?.id;
            return (
              <button
                key={tab.id}
                ref={(element) => {
                  if (element === null) tabRefs.current.delete(`${paneIndex}:${tab.id}`);
                  else tabRefs.current.set(`${paneIndex}:${tab.id}`, element);
                }}
                id={tabKey(paneIndex, tab.id)}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={panelKey(paneIndex, tab.id)}
                tabIndex={selected ? 0 : -1}
                title={tab.title}
                aria-label={tab.title}
                className={cx('dsh-calendar-rail-tab', tabs.length === 1 ? 'is-quiet' : undefined, selected && 'is-active')}
                onClick={() => {
                  if (paneIndex === 0) rail.setActiveTab(tab.id);
                  else rail.setSecondaryActiveTab(tab.id);
                }}
                onKeyDown={(event) => { onTabKeyDown(event, index, paneIndex); }}
              >
                <span className="dsh-calendar-rail-tab-title">{tab.title}</span>
              </button>
            );
          })}
        </div>
      )}
      {tabs.length === 0 && <div className="dsh-calendar-rail-tablist" />}
      {isLastPane && canSplit && (
        <button
          type="button"
          className="dsh-calendar-rail-control"
          data-dsh-calendar-rail-split=""
          aria-label={splitActive ? labels.unsplitAria : labels.splitAria}
          title={splitActive ? labels.unsplitAria : labels.splitAria}
          aria-pressed={splitActive}
          onClick={() => { rail.setSplit(!splitActive); }}
        >
          <SplitGlyph />
        </button>
      )}
      {isLastPane && (
        <button
          type="button"
          className="dsh-calendar-rail-control"
          data-dsh-calendar-rail-fullscreen=""
          aria-label={rail.fullscreen ? labels.exitFullscreenAria : labels.fullscreenAria}
          title={rail.fullscreen ? labels.exitFullscreenAria : labels.fullscreenAria}
          aria-pressed={rail.fullscreen}
          onClick={() => { rail.toggleFullscreen(); }}
        >
          {rail.fullscreen ? <ExitFullscreenGlyph /> : <FullscreenGlyph />}
        </button>
      )}
      {isLastPane && (
        <button
          ref={collapseRef}
          type="button"
          className="dsh-calendar-rail-control"
          aria-label={labels.collapseAria}
          title={labels.collapseAria}
          onClick={() => {
            restoreFocusOnClose.current = true;
            rail.close();
          }}
        >
          <LayoutPanelGlyph side="right" />
        </button>
      )}
    </div>
  );

  const renderBody = (paneIndex: number, active: RightRailTab | undefined, isLastPane: boolean): ReactNode => (
    <div className="dsh-calendar-rail-pane" data-pane={paneIndex}>
      {renderStrip(paneIndex, active, isLastPane)}
      <div className="dsh-calendar-rail-body">
        {active === undefined ? (
          paneIndex === 0 ? (
            <div className="dsh-calendar-rail-empty">
              <span className="dsh-calendar-rail-empty-icon" aria-hidden="true"><LayoutPanelGlyph side="right" size={24} /></span>
              {labels.emptyTitle !== undefined && <p className="dsh-calendar-rail-empty-title">{labels.emptyTitle}</p>}
              {labels.emptyBody !== undefined && <p className="dsh-calendar-rail-empty-body">{labels.emptyBody}</p>}
            </div>
          ) : null
        ) : (
          tabs.map(tab => {
            const selected = tab.id === active.id;
            const retained = tab.keepMounted === true && visited.has(`${paneIndex}:${tab.id}`);
            // Closing hides the rail and unmounts ordinary bodies, so their
            // effects stop. Only an explicitly retained body stays mounted.
            if (!retained && (!rail.open || !selected)) return null;
            return (
              <div
                key={tab.id}
                id={panelKey(paneIndex, tab.id)}
                role="tabpanel"
                aria-labelledby={tabKey(paneIndex, tab.id)}
                hidden={!selected}
                tabIndex={0}
                className="dsh-calendar-rail-tabpanel"
              >
                {tab.content}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  const style = paneCount === 2
    ? ({ '--dsh-calendar-rail-split-a': String(rail.splitRatio), '--dsh-calendar-rail-split-b': String(1 - rail.splitRatio) } as CSSProperties)
    : undefined;

  return (
    <section
      id={rail.panelId}
      className={cx('dsh-calendar-rail', props.className)}
      hidden={!rail.open}
      aria-label={props.ariaLabel ?? labels.tabsAria}
      data-dsh-calendar-rail=""
      data-split={splitActive || undefined}
    >
      <div ref={panesRef} className="dsh-calendar-rail-panes" style={style}>
        {activeTabs.map((active, paneIndex) => (
          <div key={paneIndex} className="dsh-calendar-rail-pane-slot" data-pane={paneIndex}>
            {renderBody(paneIndex, active, paneIndex === paneCount - 1)}
            {paneIndex === 0 && paneCount === 2 && (
              <div
                className="dsh-calendar-rail-split-handle"
                role="separator"
                aria-orientation="vertical"
                aria-label={labels.paneResizeAria}
                aria-valuemin={20}
                aria-valuemax={80}
                aria-valuenow={Math.round(rail.splitRatio * 100)}
                tabIndex={0}
                data-dragging={draggingSplit || undefined}
                onPointerDown={onSplitPointerDown}
                onPointerMove={onSplitPointerMove}
                onPointerUp={(event) => { finishSplitDrag(event); }}
                onPointerCancel={(event) => { finishSplitDrag(event); }}
                onLostPointerCapture={() => { finishSplitDrag(); }}
                onKeyDown={onSplitKeyDown}
              />
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
