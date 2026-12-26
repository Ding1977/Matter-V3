import { useMemo, useSyncExternalStore, type CSSProperties } from 'react';
import { ShieldCheck } from 'lucide-react';
import { NativeCalendarView } from './NativeCalendarView';
import { connectionNativeRpc } from './nativeService';
import { langFromTranslation, type LocaleLang, type Translate } from './copy';

type ThemeSnapshot = { active?: { colorScheme?: string } } | null | undefined;
type ThemeHook = <T>(selector: (snapshot: ThemeSnapshot) => T) => T;
type ConnectionStore = {
  subscribe(listener: () => void): () => void;
  getSnapshot(): unknown;
};

export type CalendarPluginSettingsProps = {
  readonly t: Translate;
  readonly view?: 'page' | 'summary';
  readonly useTheme?: ThemeHook;
  readonly readLang?: () => LocaleLang;
  readonly connections: ConnectionStore;
};

function fallbackThemeHook<T>(selector: (snapshot: ThemeSnapshot) => T): T {
  return selector({ active: { colorScheme: 'light' } });
}

/**
 * The calendar bundle's own settings page inside the Plugins panel. It keeps
 * local-only calendar information and the optional read-only Mac calendar and
 * reminder readings off the main calendar surface; the system Settings panel
 * never lists this section.
 */
export function CalendarPluginSettings(props: CalendarPluginSettingsProps): React.ReactNode {
  const { t, view = 'page', connections, readLang } = props;
  const lang: LocaleLang = readLang ? readLang() : langFromTranslation(t);
  const connection = useSyncExternalStore(connections.subscribe, connections.getSnapshot, connections.getSnapshot);
  const rpc = useMemo(() => connectionNativeRpc(connection), [connection]);
  const themeHook = typeof props.useTheme === 'function' ? props.useTheme : fallbackThemeHook;
  const activeScheme = themeHook(snapshot => snapshot?.active?.colorScheme);
  const scheme = activeScheme === 'dark' ? 'dark' : 'light';
  const style = useMemo(() => ({ colorScheme: scheme, fontFamily: 'var(--dsw-font-family)' }) as CSSProperties, [scheme]);
  if (view === 'summary') return <>{t('settings.summary')}</>;
  return (
    <div
      className="dsh-cal-root cal-plugin-settings-host"
      data-scheme={scheme}
      style={style}
      lang={lang === 'zh' ? 'zh-CN' : 'en'}
    >
      <div className="cal-plugin-settings">
        <h4 className="cal-plugin-settings-title">{t('settings.title')}</h4>
        <section className="cal-plugin-local" aria-label={t('settings.localTitle')}>
          <span className="cal-plugin-local-mark" aria-hidden="true"><ShieldCheck size={18} /></span>
          <div className="cal-plugin-local-body">
            <h3>{t('settings.localTitle')}</h3>
            <p>{t('settings.localBody')}</p>
          </div>
        </section>
        <NativeCalendarView rpc={rpc} t={t} lang={lang} embedded />
      </div>
    </div>
  );
}
