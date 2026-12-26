/** Platform-formatted shortcut keycaps (plain and tooltip variants). */

/**
 * Render one command's effective key labels.
 * @param props.keys - platform key names from the shortcut catalog; `+` acts as a separator.
 * @param props.variant - plain keys or compact tooltip keycaps.
 */
export function ShortcutKeys({
  keys,
  variant = 'plain',
  className,
}: {
  readonly keys: readonly string[]
  readonly variant?: 'plain' | 'tooltip'
  readonly className?: string | undefined
}) {
  return (
    <span className={`dsh-bots-keys${variant === 'tooltip' ? ' dsh-bots-keys-tooltip' : ''}${className === undefined ? '' : ` ${className}`}`}>
      {keys.map((key, index) => (
        <kbd key={index} className={key === '+' ? 'dsh-bots-key-sep' : 'dsh-bots-key'}>
          {key}
        </kbd>
      ))}
    </span>
  )
}
