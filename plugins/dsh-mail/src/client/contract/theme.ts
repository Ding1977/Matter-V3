/**
 * The portal target a themed overlay must render into.
 *
 * The host mounts one layer beside the scheme surface; a view asks this context
 * for it instead of importing the assembler that provides it. Null means the
 * caller should render in place.
 */
import { createContext, use } from 'react'

export const MailModalTarget = createContext<HTMLElement | null>(null)

/** Read the overlay target supplied by the assembler above this view. */
export function useMailModalTarget(): HTMLElement | null { return use(MailModalTarget) }
