/** Read the configured session store through the owning config surface. */
export function readStore(config: { get(key: string): unknown }): unknown {
  return config.get('session.store')
}
