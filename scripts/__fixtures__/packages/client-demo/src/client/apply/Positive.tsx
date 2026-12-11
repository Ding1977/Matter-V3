const t = (key: string): string => key

/** Localized demo view. */
export function Positive(): unknown {
  return (
    <button title={t('save')}>
      {t('save')}
    </button>
  )
}
