/** Test doubles for the Bots panel embedded Home chat (`sessions.retain` / SessionProvider / renderSlot). */
import { createElement, type ReactNode } from 'react'
import type { SessionReferenceLike, SessionsLike } from '../src/client/bot-chat-types.ts'

export const released: string[] = []

export const sessions: SessionsLike = {
  retain(target: string, options): SessionReferenceLike {
    const reference: SessionReferenceLike = {
      sessionId: target,
      release() { released.push(target) },
    }
    void options
    return reference
  },
}

export function SessionProvider({ session, children }: { readonly session: SessionReferenceLike; readonly children?: ReactNode }): ReactNode {
  return createElement('div', { 'data-bot-chat-provider': session.sessionId }, children)
}

export function renderSlot(key: string, owner: Record<string, unknown>): ReactNode {
  void owner
  if (key !== 'dsh-bots.chat') return null
  return createElement('div', { 'data-bot-chat-slot': '', 'data-chat-session': 'home-1' })
}
