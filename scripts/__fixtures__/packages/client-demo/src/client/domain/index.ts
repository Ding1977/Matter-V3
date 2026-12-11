import type { Note } from '../contract/index.ts'

/** Create a demo note. */
export function make(id: string): Note {
  return { id }
}
