/**
 * Developer & advanced fold at the bottom of the members page. It hosts the
 * caller's personal tokens with a controlled `TOKEN_SCOPES` checkbox list, the
 * existing create / rotate / revoke flow and one-time secret display, collapsed
 * by default with aria-expanded/controls.
 *
 * @module @matter/ui-matter/client/views/members/DeveloperSection
 */

import { useCallback, useState, type ReactNode } from "react"
import { TOKEN_SCOPES } from "@matter/vocab"
import type { IssuedTokenDto, PersonalTokenDto, RotatedTokenDto } from "@matter/identity-controller/types"
import type { MatterIssueSource } from "../../contract/index.ts"
import type { Translate } from "../../locale.ts"
import { tokenScopeDescKey } from "./members-view-model.ts"
import { newMemberRequestId } from "./request-id.ts"
import css from "../members.module.css"

/** Props of the developer fold. */
export interface DeveloperSectionProps {
  /** Dictionary lookup. */
  readonly t: Translate
  /** Source carrying the caller's token port. */
  readonly source: MatterIssueSource
  /** Caller's tokens, possibly empty. */
  readonly tokens: readonly PersonalTokenDto[]
  /** Reload the members page after token writes. */
  readonly onChanged: () => void
}

/**
 * Render the collapsed developer/advanced section.
 * @param props - dictionary, source and tokens.
 * @returns the section element.
 */
export function DeveloperSection(props: DeveloperSectionProps): ReactNode {
  const { t, source, tokens, onChanged } = props
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [scopes, setScopes] = useState<readonly string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [secret, setSecret] = useState<string | undefined>(undefined)

  const run = useCallback(async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      await action()
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }, [])

  const toggleScope = (scope: string): void => {
    setScopes(current => current.includes(scope) ? current.filter(item => item !== scope) : [...current, scope])
  }

  const submitToken = (): void => {
    const create = source.createOwnToken
    if (create === undefined || name.trim() === "") return
    void run(async () => {
      const issued: IssuedTokenDto = await create({
        requestId: newMemberRequestId(),
        name: name.trim(),
        scopes: [...scopes],
      })
      setSecret(issued.token)
      setName("")
      setScopes([])
      onChanged()
    })
  }

  const rotateToken = (token: PersonalTokenDto): void => {
    const rotate = source.rotateOwnToken
    if (rotate === undefined) return
    void run(async () => {
      const rotated: RotatedTokenDto = await rotate({
        requestId: newMemberRequestId(),
        tokenId: token.tokenId,
        name: `${token.name}-rotated`,
        scopes: token.scopes,
      })
      setSecret(rotated.token)
      onChanged()
    })
  }

  const revokeToken = (token: PersonalTokenDto): void => {
    const revoke = source.revokeOwnToken
    if (revoke === undefined) return
    void run(async () => {
      await revoke(token.tokenId)
      onChanged()
    })
  }

  return (
    <section className={css.developer} data-members-developer="" aria-label={t("membersDeveloperTitle")}>
      <button
        type="button"
        className={css.foldToggle}
        data-members-developer-toggle=""
        aria-expanded={open}
        aria-controls="members-developer-panel"
        onClick={() => { setOpen(value => !value) }}
      >
        <span className={open ? `${css.foldChevron} ${css.foldChevronOpen}` : css.foldChevron} aria-hidden="true">▸</span>
        {t("membersDeveloperTitle")}
      </button>
      <p className={css.hint}>{t("membersDeveloperHint")}</p>
      <div id="members-developer-panel" className={css.developerBody} hidden={!open}>
        {error === undefined ? null : <div className={css.error} role="alert">{t("membersActionFailed")}: {error}</div>}
        {secret === undefined
          ? null
          : (
            <div className={css.secret} data-member-secret="token">
              <span>{t("tokensSecret")}</span>
              <code className={css.secretCode}>{secret}</code>
            </div>
          )}
        <header className={css.head}>
          <h3 className={css.heading}>{t("tokensTitle")}</h3>
          <span className={css.count}>{tokens.length}</span>
        </header>
        <p className={css.hint}>{t("tokensScopesHint")}</p>
        {source.createOwnToken !== undefined
          ? (
            <div className={css.form}>
              <input
                className={css.input}
                placeholder={t("tokensName")}
                aria-label={t("tokensName")}
                value={name}
                onChange={(event) => { setName(event.target.value) }}
              />
              <button type="button" className={css.btn} disabled={busy || name.trim() === ""} onClick={submitToken}>
                {t("tokensCreate")}
              </button>
            </div>
          )
          : <p className={css.hint}>{t("membersUnavailableBody")}</p>}
        <div className={css.scopePanel} data-token-scopes-input="" role="group" aria-label={t("tokensScopes")}>
          <div className={css.scopeHead}>
            <span className={css.dialogLabel}>{t("tokensScopesTitle")}</span>
            <span className={css.hint}>{t("tokensScopesAll")}</span>
          </div>
          <ul className={css.scopeGrid}>
            {TOKEN_SCOPES.map(scope => (
              <li key={scope} className={css.scopeOption}>
                <label className={css.scopeLabel}>
                  <input
                    type="checkbox"
                    data-token-scope={scope}
                    checked={scopes.includes(scope)}
                    onChange={() => { toggleScope(scope) }}
                    disabled={busy || source.createOwnToken === undefined}
                  />
                  <span className={css.scopeText}>
                    <code className={css.scopeCode}>{scope}</code>
                    <span className={css.hint}>{t(tokenScopeDescKey(scope))}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
        {tokens.length === 0
          ? <p className={css.hint}>{t("tokensEmpty")}</p>
          : (
            <ul className={css.list} data-token-list="">
              {tokens.map(token => (
                <li key={token.tokenId} className={css.tokenRow} data-token-row={token.tokenId}>
                  <div className={css.tokenMain}>
                    <span className={css.tokenName}>{token.name}</span>
                    <span className={css.tokenScopes}>
                      {token.scopes.length === 0
                        ? <span className={css.badge}>{t("tokensFullRole")}</span>
                        : token.scopes.map(scope => <span key={scope} className={css.badge}>{scope}</span>)}
                      {token.revokedAt === undefined
                        ? null
                        : <span className={css.hint}> · {t("tokensRevoked")}</span>}
                    </span>
                  </div>
                  {token.revokedAt === undefined && source.rotateOwnToken !== undefined
                    ? (
                      <button type="button" className={css.btn} disabled={busy} onClick={() => { rotateToken(token) }}>
                        {t("tokensRotate")}
                      </button>
                    )
                    : null}
                  {token.revokedAt === undefined && source.revokeOwnToken !== undefined
                    ? (
                      <button type="button" className={`${css.btn} ${css.danger}`} disabled={busy} onClick={() => { revokeToken(token) }}>
                        {t("tokensRevoke")}
                      </button>
                    )
                    : null}
                </li>
              ))}
            </ul>
          )}
      </div>
    </section>
  )
}
