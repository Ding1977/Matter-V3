import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const calendarCss = await readFile(new URL('../src/calendar.css', import.meta.url), 'utf8');
const layoutCss = await readFile(new URL('../src/ui/layout/layout.css', import.meta.url), 'utf8');
const css = `${calendarCss}\n${layoutCss}`.replace(/\/\*[\s\S]*?\*\//g, '');

/** Extract a top-level rule by its exact selector, ignoring indentation and line breaks. */
function bodyOf(selector: string): string {
  const compact = css.replace(/\s+/g, ' ');
  const start = compact.indexOf(`${selector} {`);
  expect(start, `missing rule ${selector}`).toBeGreaterThanOrEqual(0);
  const open = compact.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < compact.length; i++) {
    if (compact[i] === '{') depth++;
    else if (compact[i] === '}' && --depth === 0) return compact.slice(open + 1, i);
  }
  throw new Error(`unclosed rule ${selector}`);
}

const root = bodyOf('.dsh-cal-root');
const definitions = [...root.matchAll(/(--cal-[\w-]+)\s*:\s*([^;]+);/g)].map(match => [match[1]!, match[2]!.trim()] as const);
const tokens = new Map(definitions);
const references = [...css.matchAll(/var\((--cal-[\w-]+)\)/g)].map(match => match[1]!);

function withoutBlockAt(value: string, marker: string): string {
  const start = value.indexOf(marker);
  if (start < 0) return value;
  const open = value.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < value.length; i++) {
    if (value[i] === '{') depth++;
    else if (value[i] === '}' && --depth === 0) return value.slice(0, open) + value.slice(i + 1);
  }
  throw new Error(`unclosed ${marker}`);
}

describe('DSH token contract for the scoped calendar stylesheet', () => {
  it('maps foundational colors to official semantic tokens and never to a local scheme override', () => {
    const official = {
      '--cal-surface': 'var(--dsw-alias-bg-base)',
      '--cal-surface-2': 'var(--dsw-alias-bg-module-platform)',
      '--cal-raised': 'var(--dsw-alias-bg-layer-2)',
      '--cal-border': 'var(--dsw-alias-border-l2)',
      '--cal-border-strong': 'var(--dsw-alias-border-l4)',
      '--cal-text': 'var(--dsw-alias-label-primary)',
      '--cal-text-2': 'var(--dsw-alias-label-secondary)',
      '--cal-text-3': 'var(--dsw-alias-label-tertiary)',
      '--cal-hover': 'var(--dsw-alias-interactive-bg-hover)',
      '--cal-active': 'var(--dsw-alias-interactive-bg-active)',
      '--cal-selected-border': 'var(--dsw-alias-appearance-selected-border)',
      '--cal-focus': 'var(--dsw-alias-state-business-primary)',
      '--cal-shadow': 'var(--dsw-elevation-panel)',
      '--cal-duration': 'var(--ds-transition-duration-fast)',
      '--cal-accent': 'var(--dsw-alias-link)',
      '--cal-danger': 'var(--dsw-alias-state-error-primary)',
      '--cal-primary-fill': 'var(--dsw-alias-button-primary-fill)',
      '--cal-primary-hover': 'var(--dsw-alias-button-primary-hover)',
      '--cal-primary-foreground': 'var(--dsw-alias-label-primary-foreground)',
      '--cal-switch-thumb': 'var(--dsw-alias-switch-thumb)',
    };
    for (const [name, value] of Object.entries(official)) expect(tokens.get(name), name).toBe(value);
    // Derived accents/danger fills must remain mixes of official values, not hard-coded colors.
    for (const name of ['--cal-accent-soft', '--cal-accent-soft-hover', '--cal-accent-ink', '--cal-danger-bg', '--cal-danger-border', '--cal-danger-ink', '--cal-danger-fill', '--cal-danger-hover', '--cal-success-ink', '--cal-warning-ink']) {
      expect(tokens.get(name), name).toMatch(/^color-mix\(in srgb, var\(--(?:dsw|cal)-[\w-]+\)\s+\d+%, (?:transparent|var\(--(?:dsw|cal)-[\w-]+\))\)$/);
    }
    for (const [name, value] of definitions) expect(value, name).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(|\b(?:white|black|red|green|blue|orange|yellow|gray|grey)\b/i);
    expect(css.match(/\.dsh-cal-root[^,{]*data-scheme="dark"[^{]*\{[^}]*\}/g)).toEqual(['.dsh-cal-root[data-scheme="dark"] { color-scheme: dark; }']);
  });

  it('keeps every local token consumed and defined, with no legacy backdrop brightness filter', () => {
    expect(references.length).toBeGreaterThan(100);
    expect([...new Set(references)].filter(name => !tokens.has(name))).toEqual([]);
    expect([...tokens.keys()].filter(name => !references.includes(name))).toEqual([]);
    expect(definitions.length).toBe(tokens.size);
    expect(css).not.toMatch(/\bfilter\s*:\s*(?:brightness|contrast|saturate|grayscale|invert|hue-rotate)|backdrop-filter\s*:/i);
    const colors = withoutBlockAt(withoutBlockAt(css, '@media (forced-colors: active)'), '@keyframes cal-spin');
    // Transparent is allowed only for neutral outlines/margins and color-mix, never as an authored slot.
    const colorDecls = [...colors.matchAll(/(?:^|[;{])\s*(color|background|background-color|border-color|fill|stroke)\s*:\s*([^;{}]+)/g)].map(match => match[2]!.trim());
    for (const value of colorDecls) {
      if (value === 'transparent') {
        expect(colors, 'transparent is allowed only for chrome and color-mix').toMatch(/(?:border(?:-color)?|background(?:-color)?):\s*transparent;|color-mix\([^;]+transparent\)/);
        continue;
      }
      expect(value, value).not.toMatch(/(?:^|\s)(?:transparent|white|black|#[0-9a-f]{3,8}|(?:rgba?|hsla?|oklch|lab|lch)\(|red|green|blue|orange|yellow|gray|grey)(?=$|\s)/i);
    }
    for (const border of colors.matchAll(/(?:^|[;{])\s*border\s*:\s*([^;{}]+)/g)) expect(border[1], border[1]).toMatch(/^(?:(?:0\.5px|1px) solid (?:transparent|var\(--cal-(?:border|border-strong|danger-border)\))|0)$/);
    const hosts = withoutBlockAt(colors, '@keyframes cal-spin');
    expect(hosts).not.toMatch(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|lch)\(|:\s*(?:white|black|red|green|blue|orange|yellow|gray|grey)\s*;/i);
    // Only local system colors remain in forced-colors mode, which the browser owner overrides.
    expect(css).toContain('@media (forced-colors: active)');
    expect(css).toContain('CanvasText');
  });

  it('uses shared semantic roles for button, today, selected, notice and validation states', () => {
    expect(bodyOf('.cal-btn-primary')).toContain('background: var(--cal-primary-fill); color: var(--cal-primary-foreground);');
    expect(bodyOf('.cal-btn-secondary')).toContain('background: var(--cal-surface); color: var(--cal-text); border-color: var(--cal-border-strong);');
    expect(bodyOf('.cal-btn-soft')).toContain('background: var(--cal-accent-soft); color: var(--cal-accent-ink);');
    expect(bodyOf('.cal-btn-danger')).toContain('background: var(--cal-danger-fill); color: var(--cal-danger-foreground);');
    expect(bodyOf('.cal-btn-danger-outline')).toContain('color: var(--cal-danger-ink); border-color: var(--cal-danger);');
    expect(bodyOf('.cal-btn-secondary:active:not(:disabled)')).toContain('background: var(--cal-active);');
    expect(bodyOf('.cal-btn-soft:active:not(:disabled)')).toContain('background: var(--cal-accent-soft-hover);');
    expect(bodyOf('.cal-btn-danger:active:not(:disabled)')).toContain('background: var(--cal-danger-hover);');
    expect(bodyOf('.cal-cell.is-selected')).toContain('background: var(--cal-accent-soft); box-shadow: inset 0 0 0 1px var(--cal-selected-border);');
    expect(bodyOf('.cal-cell.is-today .cal-cell-date')).toContain('background: var(--cal-primary-fill); color: var(--cal-primary-foreground);');
    expect(bodyOf('.cal-notice.is-error')).toContain('background: var(--cal-danger-bg); border-color: var(--cal-danger-border);');
    expect(bodyOf('.cal-notice.is-error > svg')).toContain('color: var(--cal-danger-ink);');
    expect(bodyOf('.cal-input[aria-invalid="true"]')).toContain('border-color: var(--cal-danger);');
    expect(bodyOf('.cal-field-error')).toContain('color: var(--cal-danger-ink);');
    expect(bodyOf('.cal-overlay')).toContain('background: var(--dsw-alias-bg-mask-3); color: var(--cal-text);');
    expect(bodyOf('.cal-dialog')).toContain('background: var(--cal-raised); border: 0; box-shadow: var(--dsw-elevation-panel);');
    expect(bodyOf('.cal-switch input:checked + .cal-switch-track')).toContain('background: var(--cal-primary-fill);');
    expect(bodyOf('.cal-switch-thumb')).toContain('background: var(--cal-switch-thumb);');
    // Every focus ring reads the theme, with the official width fallback rather than a hard-coded thickness.
    const ringDecls = [...css.matchAll(/(?:^|[;{]\s*)outline:\s*([^;]+);/g)].map(match => match[1]!.trim());
    expect(ringDecls.filter(value => value === 'none').length).toBeGreaterThanOrEqual(1);
    expect(ringDecls.filter(value => value === '2px solid Highlight')).toHaveLength(1); // Forced colors only.
    const rings = ringDecls.filter(value => value !== 'none' && value !== '2px solid Highlight');
    expect(rings.length).toBeGreaterThanOrEqual(4);
    for (const ring of rings) expect(ring).toMatch(/^var\(--dsw-focus-ring-width, 2px\) solid var\(--cal-focus\)$/);
    // Hover fills are the theme's hover color; translucent derived hues belong only to event semantic roles.
    const hover = css.slice(css.indexOf('@media (hover: hover)'));
    expect(hover).toContain('.cal-btn-primary:hover:not(:disabled) { background: var(--cal-primary-hover); }');
    expect(hover).toContain('.cal-btn-secondary:hover:not(:disabled) { background: var(--cal-hover); }');
    expect(hover).toContain('.cal-btn-danger:hover:not(:disabled) { background: var(--cal-danger-hover); }');
  });

  it('uses the dsh-calendar namespace, inlines its own glyph, and does not style another plugin\'s DOM', async () => {
    const [chrome, frame, rail] = await Promise.all([
      readFile(new URL('../src/ui/layout/chrome.tsx', import.meta.url), 'utf8'),
      readFile(new URL('../src/ui/layout/LayoutFrame.tsx', import.meta.url), 'utf8'),
      readFile(new URL('../src/ui/layout/RightRail.tsx', import.meta.url), 'utf8'),
    ]);
    expect(css).not.toMatch(/\.matter-(?:layout|rail)/);
    expect(css).not.toContain('data-matter-');
    expect(css).not.toMatch(/--matter-/);
    expect(css).not.toContain('task-manager-page');
    expect(css).not.toContain('cal-page-automation');
    expect(css).not.toContain('portaled into body');
    for (const source of [chrome, frame, rail]) {
      expect(source).not.toContain('dsw-icon');
      expect(source).not.toContain('<use');
      expect(source).not.toMatch(/\.matter-(?:layout|rail)/);
    }
    expect(chrome).toContain('viewBox="0 0 16 16"');
    const client = await readFile(new URL('../src/client.tsx', import.meta.url), 'utf8');
    expect(client).not.toContain('hideRepeatedSidebarPanels');
    expect(client).not.toContain('entriesOfSlot');
    expect(client).not.toContain('AutomationTasks');
    expect(client).not.toContain('export default');
    expect(client).not.toContain('export const BUNDLE_PACKAGE');
  });

  it('keeps control resets at zero specificity so authored theme colors and typography win', () => {
    expect(css).toContain(':where(.dsh-cal-root) :where(button, input, textarea) { font: inherit; color: inherit; margin: 0; }');
    expect(css).toContain('.cal-overlay :where(button, input, textarea) { font: inherit; color: inherit; margin: 0; }');
    expect(css).not.toMatch(/(?:\.dsh-cal-root|\.cal-overlay)\s+(?:button|input|textarea)\s*\{[^}]*\b(?:font|color|margin):\s*inherit/);
    for (const selector of ['.cal-btn-primary', '.cal-btn-soft', '.cal-btn-danger', '.cal-btn-danger-outline', '.cal-btn-danger-ghost', '.cal-linkbtn', '.cal-input']) {
      expect(bodyOf(selector), selector).toMatch(/(?:^|;\s*)color:\s*var\(--cal-/);
    }
  });
});
