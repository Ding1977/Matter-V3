/** `sidebar` namespace dictionaries for the two-column shell and global panels. */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'panels.unpinTooltip': '从左侧栏取消固定',
  'panels.unpin': '从侧边栏取消固定{name}',
  'session.new': '新会话',
  'session.new.label': '新建会话',
  'toggle.open': '打开侧边栏',
  'toggle.collapse': '收起侧边栏',
  'panels.label': '全局面板',
  'navigation.label': '导航',
  'panels.more': '更多',
  'version.copied': '版本号复制成功',
  'rail.conversation': '对话',
  'rail.label': '全局导航',
  'rail.emptyTitle': '暂无列表',
  'rail.emptyHint': '这个入口没有自己的列表；点左侧图标即可打开主面板。',
} satisfies Record<string, string>

/** The sidebar namespace key union. */
export type SidebarKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'panels.unpinTooltip': 'Unpin from left sidebar',
  'panels.unpin': 'Unpin {name} from sidebar',
  'session.new': 'New Session',
  'session.new.label': 'New session',
  'toggle.open': 'Open sidebar',
  'toggle.collapse': 'Collapse sidebar',
  'panels.label': 'Global panels',
  'navigation.label': 'Navigation',
  'panels.more': 'More',
  'version.copied': 'Version copied',
  'rail.conversation': 'Conversation',
  'rail.label': 'Global navigation',
  'rail.emptyTitle': 'No list here',
  'rail.emptyHint': 'This entry has no list of its own; click the rail icon to open the panel.',
} satisfies Record<SidebarKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  ...en,
  'panels.unpinTooltip': '左サイドバーから固定解除',
  'panels.unpin': '{name}をサイドバーから固定解除',
  'session.new': '新規セッション',
  'session.new.label': '新規セッション',
  'toggle.open': 'サイドバーを開く',
  'toggle.collapse': 'サイドバーを折りたたむ',
  'panels.label': 'グローバルパネル',
  'navigation.label': 'ナビゲーション',
  'panels.more': 'その他',
  'version.copied': 'バージョンをコピーしました',
  'rail.conversation': '会話',
  'rail.label': 'グローバルナビゲーション',
  'rail.emptyTitle': 'リストはありません',
  'rail.emptyHint': 'この入口には専用のリストがありません。レールのアイコンをクリックするとパネルが開きます。',
} satisfies Record<keyof typeof en, string>

/** Spanish copy, checked against the English keys. */
export const es = {
  ...en,
  'panels.unpinTooltip': 'Desanclar de la barra lateral izquierda',
  'panels.unpin': 'Desfijar {name} de la barra lateral',
  'session.new': 'Nueva sesión',
  'session.new.label': 'Nueva sesión',
  'toggle.open': 'Abrir barra lateral',
  'toggle.collapse': 'Contraer barra lateral',
  'panels.label': 'Paneles globales',
  'navigation.label': 'Navegación',
  'panels.more': 'Más',
  'version.copied': 'Versión copiada',
  'rail.conversation': 'Conversación',
  'rail.label': 'Navegación global',
  'rail.emptyTitle': 'Sin lista',
  'rail.emptyHint': 'Esta entrada no tiene lista propia; haz clic en el icono de la barra para abrir el panel.',
} satisfies Record<keyof typeof en, string>

/** French copy, checked against the English keys. */
export const fr = {
  ...en,
  'panels.unpinTooltip': "Retirer l'épingle de la barre latérale gauche",
  'panels.unpin': 'Désépingler {name} de la barre latérale',
  'session.new': 'Nouvelle séance',
  'session.new.label': 'Nouvelle séance',
  'toggle.open': 'Ouvrir la barre latérale',
  'toggle.collapse': 'Réduire la barre latérale',
  'panels.label': 'Panneaux globaux',
  'navigation.label': 'Navigation',
  'panels.more': 'Plus',
  'version.copied': 'Version copiée',
  'rail.conversation': 'Conversation',
  'rail.label': 'Navigation globale',
  'rail.emptyTitle': 'Aucune liste',
  'rail.emptyHint': "Cette entrée n'a pas de liste propre ; cliquez sur l'icône de la barre pour ouvrir le panneau.",
} satisfies Record<keyof typeof en, string>

/** German copy, checked against the English keys. */
export const de = {
  ...en,
  'panels.unpinTooltip': 'Von der linken Seitenleiste lösen',
  'panels.unpin': '{name} von der Seitenleiste lösen',
  'session.new': 'Neue Sitzung',
  'session.new.label': 'Neue Sitzung',
  'toggle.open': 'Seitenleiste öffnen',
  'toggle.collapse': 'Seitenleiste einklappen',
  'panels.label': 'Globale Bereiche',
  'navigation.label': 'Navigation',
  'panels.more': 'Mehr',
  'version.copied': 'Version kopiert',
  'rail.conversation': 'Unterhaltung',
  'rail.label': 'Globale Navigation',
  'rail.emptyTitle': 'Keine Liste',
  'rail.emptyHint': 'Dieser Eintrag hat keine eigene Liste; klicken Sie auf das Symbol in der Leiste, um den Bereich zu öffnen.',
} satisfies Record<keyof typeof en, string>

/** Russian copy, checked against the English keys. */
export const ru = {
  ...en,
  'panels.unpinTooltip': 'Открепить от левой боковой панели',
  'panels.unpin': 'Открепить от боковой панели: {name}',
  'session.new': 'Новая сессия',
  'session.new.label': 'Новая сессия',
  'toggle.open': 'Открыть боковую панель',
  'toggle.collapse': 'Свернуть боковую панель',
  'panels.label': 'Глобальные панели',
  'navigation.label': 'Навигация',
  'panels.more': 'Ещё',
  'version.copied': 'Версия скопирована',
  'rail.conversation': 'Диалог',
  'rail.label': 'Глобальная навигация',
  'rail.emptyTitle': 'Списка нет',
  'rail.emptyHint': 'У этого пункта нет собственного списка; нажмите значок на панели навигации, чтобы открыть раздел.',
} satisfies Record<keyof typeof en, string>

/** Portuguese copy, checked against the English keys. */
export const pt = {
  ...en,
  'panels.unpinTooltip': 'Soltar da barra lateral esquerda',
  'panels.unpin': 'Desafixar {name} da barra lateral',
  'session.new': 'Nova sessão',
  'session.new.label': 'Nova sessão',
  'toggle.open': 'Abrir barra lateral',
  'toggle.collapse': 'Recolher barra lateral',
  'panels.label': 'Painéis globais',
  'navigation.label': 'Navegação',
  'panels.more': 'Mais',
  'version.copied': 'Versão copiada',
  'rail.conversation': 'Conversa',
  'rail.label': 'Navegação global',
  'rail.emptyTitle': 'Sem lista',
  'rail.emptyHint': 'Esta entrada não tem uma lista própria; clique no ícone da barra para abrir o painel.',
} satisfies Record<keyof typeof en, string>

/** Build a simple test translator over one bank with `{name}` interpolation. */
export function createTranslator(bank: Readonly<Record<string, string>>): (key: string, params?: Readonly<Record<string, string | number>>) => string {
  return (key, params) => {
    const template = bank[key] ?? key
    if (params === undefined) return template
    return template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
  }
}
