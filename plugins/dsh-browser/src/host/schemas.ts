import { z } from 'zod'
import { BROWSER_IDENTITY_MODES, type BrowserGrantLevel, type BrowserSettings } from '../shared/contracts.ts'
import { BROWSER_SEARCH_ENGINES } from '../shared/url.ts'
import { BROWSER_LIMITS } from '../shared/limits.ts'
import { BrowserError } from '../shared/errors.ts'

export const pageIdSchema = z.string().min(1).max(256)
export const sessionIdSchema = z.string().min(1).max(256)
const selectorSchema = z.string().min(1).max(2_048)
const elementRefSchema = z.string().regex(/^@e\d+$/).max(64)
const noteSchema = z.string().trim().min(1).max(BROWSER_LIMITS.noteChars)

const elementTarget = {
  element: elementRefSchema.optional(),
  selector: selectorSchema.optional(),
}

export const tabsArgsSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('open'), url: z.string().min(1).max(2_048) }).strict(),
  z.object({ action: z.literal('close'), pageId: pageIdSchema }).strict(),
  z.object({ action: z.literal('current'), pageId: pageIdSchema.optional() }).strict(),
])

export const readArgsSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('snapshot'),
    pageId: pageIdSchema,
    interactive: z.boolean().optional(),
    selector: selectorSchema.optional(),
    depth: z.number().int().min(0).max(BROWSER_LIMITS.snapshotDepth).optional(),
    compact: z.boolean().optional(),
    urls: z.boolean().optional(),
    delta: z.boolean().optional(),
  }).strict(),
  z.object({
    action: z.literal('find'),
    pageId: pageIdSchema,
    locator: z.enum(['role', 'text', 'label']),
    value: z.string().min(1).max(1_000),
  }).strict(),
  z.object({
    action: z.literal('get'),
    pageId: pageIdSchema,
    what: z.enum(['text', 'html', 'value', 'url', 'title']),
    element: elementRefSchema.optional(),
    selector: selectorSchema.optional(),
  }).strict(),
  z.object({
    action: z.literal('is'),
    pageId: pageIdSchema,
    what: z.enum(['visible', 'enabled', 'checked']),
    element: elementRefSchema.optional(),
    selector: selectorSchema.optional(),
  }).strict(),
  z.object({
    action: z.literal('console'),
    pageId: pageIdSchema,
    limit: z.number().int().min(1).max(BROWSER_LIMITS.consoleEntries).optional(),
  }).strict(),
  z.object({
    action: z.literal('network'),
    pageId: pageIdSchema,
    limit: z.number().int().min(1).max(BROWSER_LIMITS.networkEntries).optional(),
  }).strict(),
  z.object({
    action: z.literal('screenshot'),
    pageId: pageIdSchema,
    format: z.enum(['png', 'jpeg']).optional(),
    selector: selectorSchema.optional(),
  }).strict(),
  z.object({
    action: z.literal('fullScreenshot'),
    pageId: pageIdSchema,
    format: z.enum(['png', 'jpeg']).optional(),
  }).strict(),
  z.object({
    action: z.literal('pdf'),
    pageId: pageIdSchema,
    path: z.string().min(1).max(1_024).optional(),
  }).strict(),
  z.object({
    action: z.literal('annotations'),
    pageId: pageIdSchema,
  }).strict(),
])

export const actArgsSchema = z.object({
  action: z.enum([
    'click', 'dblclick', 'hover', 'fill', 'type', 'select', 'check', 'uncheck', 'focus', 'clear', 'selectAll',
    'scroll', 'scrollIntoView', 'keypress', 'drag', 'insertText', 'mouseMove', 'mouseClick', 'mouseDown', 'mouseUp', 'mouseWheel',
  ]),
  pageId: pageIdSchema,
  element: elementRefSchema.optional(),
  selector: selectorSchema.optional(),
  value: z.string().max(100_000).optional(),
  text: z.string().max(100_000).optional(),
  key: z.string().min(1).max(128).optional(),
  from: elementRefSchema.optional(),
  to: elementRefSchema.optional(),
  x: z.number().finite().min(-10_000).max(100_000).optional(),
  y: z.number().finite().min(-10_000).max(100_000).optional(),
  deltaX: z.number().finite().min(-10_000).max(10_000).optional(),
  deltaY: z.number().finite().min(-10_000).max(10_000).optional(),
  direction: z.enum(['up', 'down']).optional(),
  amount: z.number().finite().min(0).max(100_000).optional(),
}).strict()

export const navigateArgsSchema = z.object({
  action: z.enum(['goto', 'back', 'forward', 'reload', 'stop']),
  pageId: pageIdSchema,
  url: z.string().min(1).max(2_048).optional(),
  expectUrl: z.string().min(1).max(2_048).optional(),
  ignoreCache: z.boolean().optional(),
}).strict()

export const waitArgsSchema = z.object({
  pageId: pageIdSchema,
  text: z.string().min(1).max(10_000).optional(),
  textGone: z.string().min(1).max(10_000).optional(),
  url: z.string().min(1).max(2_048).optional(),
  selector: selectorSchema.optional(),
  load: z.enum(['load', 'networkidle']).optional(),
  timeoutMs: z.number().int().min(1).max(BROWSER_LIMITS.waitTimeoutMs).optional(),
}).strict()

export const dialogArgsSchema = z.object({
  pageId: pageIdSchema,
  action: z.enum(['read', 'accept', 'dismiss']),
  text: z.string().max(10_000).optional(),
}).strict()

export const envArgsSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('setViewport'),
    pageId: pageIdSchema,
    width: z.number().int().min(100).max(8_192),
    height: z.number().int().min(100).max(8_192),
    scale: z.number().finite().min(0.25).max(10).optional(),
    mobile: z.boolean().optional(),
    reset: z.boolean().optional(),
  }).strict(),
  z.object({ action: z.literal('setDevice'), pageId: pageIdSchema, name: z.string().min(1).max(128) }).strict(),
  z.object({ action: z.literal('setOffline'), pageId: pageIdSchema, state: z.enum(['on', 'off']) }).strict(),
  z.object({
    action: z.literal('setMedia'),
    pageId: pageIdSchema,
    colorScheme: z.enum(['dark', 'light']).optional(),
    reducedMotion: z.enum(['reduce', 'no-preference']).optional(),
  }).strict(),
  z.object({
    action: z.literal('setGeolocation'),
    pageId: pageIdSchema,
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
  }).strict(),
])

export const privilegedArgsSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('evaluate'),
    pageId: pageIdSchema,
    expression: z.string().min(1).max(BROWSER_LIMITS.evaluateExpressionChars),
  }).strict(),
  z.object({
    action: z.literal('upload'),
    pageId: pageIdSchema,
    files: z.array(z.string().min(1).max(1_024)).min(1).max(BROWSER_LIMITS.uploadFiles),
    ...elementTarget,
  }).strict(),
  z.object({ action: z.literal('download'), pageId: pageIdSchema, selector: selectorSchema, path: z.string().min(1).max(1_024) }).strict(),
  z.object({ action: z.literal('cookieGet'), pageId: pageIdSchema, url: z.string().max(2_048).optional() }).strict(),
  z.object({ action: z.literal('cookieSet'), pageId: pageIdSchema, cookie: z.record(z.string(), z.unknown()) }).strict(),
  z.object({
    action: z.literal('cookieDelete'),
    pageId: pageIdSchema,
    name: z.string().min(1).max(256),
    domain: z.string().max(512).optional(),
    url: z.string().max(2_048).optional(),
  }).strict(),
  z.object({ action: z.literal('cookieImport'), pageId: pageIdSchema, payload: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal('cookieRefresh'), pageId: pageIdSchema, payload: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal('storageGet'), pageId: pageIdSchema, storage: z.enum(['local', 'session']), key: z.string().min(1).max(512) }).strict(),
  z.object({
    action: z.literal('storageSet'),
    pageId: pageIdSchema,
    storage: z.enum(['local', 'session']),
    key: z.string().min(1).max(512),
    value: z.string().max(100_000),
  }).strict(),
  z.object({ action: z.literal('storageClear'), pageId: pageIdSchema, storage: z.enum(['local', 'session']) }).strict(),
  z.object({ action: z.literal('setHeaders'), pageId: pageIdSchema, headers: z.record(z.string().max(512), z.string().max(8_192)) }).strict(),
  z.object({
    action: z.literal('setCredentials'),
    pageId: pageIdSchema,
    username: z.string().max(512),
    password: z.string().max(2_048),
  }).strict(),
  z.object({
    action: z.literal('interceptEnable'),
    pageId: pageIdSchema,
    patterns: z.array(z.string().min(1).max(512)).max(100).optional(),
  }).strict(),
  z.object({ action: z.literal('interceptDisable'), pageId: pageIdSchema }).strict(),
  z.object({ action: z.literal('interceptList'), pageId: pageIdSchema }).strict(),
  z.object({ action: z.literal('clipboardRead'), pageId: pageIdSchema }).strict(),
  z.object({ action: z.literal('clipboardWrite'), pageId: pageIdSchema, text: z.string().max(100_000) }).strict(),
  z.object({
    action: z.literal('clearData'),
    pageId: pageIdSchema,
    scope: z.enum(['cookies', 'storage', 'cache', 'all']),
  }).strict(),
  z.object({ action: z.literal('proceedCertificate'), pageId: pageIdSchema }).strict(),
  z.object({ action: z.literal('highlight'), pageId: pageIdSchema, ...elementTarget }).strict(),
])

/** Validate action-specific requirements not expressible by the base object. */
export function assertActRequirements(args: z.infer<typeof actArgsSchema>): void {
  const invalid = (message: string): never => {
    throw new BrowserError('browser_invalid_request', message)
  }
  const needsTarget = ['click', 'dblclick', 'hover', 'fill', 'select', 'check', 'uncheck', 'focus', 'clear', 'scrollIntoView']
  if (needsTarget.includes(args.action) && args.element === undefined && args.selector === undefined) invalid(`${args.action} requires element or selector.`)
  if (['fill', 'select'].includes(args.action) && args.value === undefined) invalid(`${args.action} requires value.`)
  if (args.action === 'type' && args.value === undefined && args.text === undefined) invalid('type requires value or text.')
  if (args.action === 'insertText' && args.text === undefined) invalid('insertText requires text.')
  if (args.action === 'keypress' && args.key === undefined) invalid('keypress requires key.')
  if (args.action === 'drag' && (args.from === undefined || args.to === undefined)) invalid('drag requires from and to refs.')
  if (args.action === 'scroll' && (args.direction === undefined || args.amount === undefined)) invalid('scroll requires direction and amount.')
  if (['mouseMove', 'mouseClick', 'mouseDown', 'mouseUp'].includes(args.action) && (args.x === undefined || args.y === undefined)) invalid(`${args.action} requires x and y.`)
  if (args.action === 'mouseWheel' && args.deltaY === undefined && args.deltaX === undefined) invalid('mouseWheel requires deltaY or deltaX.')
}

export function parseWaitCondition(args: z.infer<typeof waitArgsSchema>): { condition: 'text' | 'textGone' | 'url' | 'selector' | 'load'; value: string } {
  const present: { condition: 'text' | 'textGone' | 'url' | 'selector' | 'load'; value: string }[] = []
  if (args.text !== undefined) present.push({ condition: 'text', value: args.text })
  if (args.textGone !== undefined) present.push({ condition: 'textGone', value: args.textGone })
  if (args.url !== undefined) present.push({ condition: 'url', value: args.url })
  if (args.selector !== undefined) present.push({ condition: 'selector', value: args.selector })
  if (args.load !== undefined) present.push({ condition: 'load', value: args.load })
  if (present.length !== 1) {
    throw new BrowserError('browser_invalid_request', 'Provide exactly one wait condition: text, textGone, url, selector or load.')
  }
  return present[0] as { condition: 'text' | 'textGone' | 'url' | 'selector' | 'load'; value: string }
}

export const grantLevelSchema = z.enum(['observe', 'interact'])

export const rpcStatusArgs = z.object({}).strict().optional()
export const rpcGrantListArgs = z.object({ sessionId: sessionIdSchema }).strict()
export const rpcGrantSetArgs = z.object({ sessionId: sessionIdSchema, pageId: pageIdSchema, level: grantLevelSchema }).strict()
export const rpcGrantRevokeArgs = z.object({ sessionId: sessionIdSchema, pageId: pageIdSchema }).strict()
export const rpcAnnotationListArgs = z.object({ sessionId: sessionIdSchema, pageId: pageIdSchema.optional() }).strict()
export const rpcAnnotationAddArgs = z.object({
  sessionId: sessionIdSchema,
  pageId: pageIdSchema,
  pageUrl: z.string().min(1).max(2_048),
  pageTitle: z.string().max(1_024).optional(),
  note: noteSchema,
  anchor: z.unknown().optional(),
  screenshotPath: z.string().max(4_096).nullable().optional(),
  styleEvidence: z.unknown().optional(),
}).strict()
export const rpcAnnotationUpdateArgs = z.object({
  id: z.string().min(1).max(128),
  note: noteSchema.optional(),
  anchor: z.unknown().optional(),
  screenshotPath: z.string().max(4_096).nullable().optional(),
  styleEvidence: z.unknown().optional(),
  state: z.enum(['live', 'stale', 'detached']).optional(),
}).strict()
export const rpcAnnotationIdArgs = z.object({ id: z.string().min(1).max(128) }).strict()
export const rpcAnnotationDeliverArgs = z.object({ sessionId: sessionIdSchema, ids: z.array(z.string().min(1).max(128)).min(1).max(1000) }).strict()
export const rpcDrawingSendArgs = z.object({
  sessionId: sessionIdSchema,
  pageId: pageIdSchema,
  pageUrl: z.string().min(1).max(2_048),
  pageTitle: z.string().max(1_024).optional(),
  screenshotPath: z.string().min(1).max(4_096),
}).strict()
export const settingsPatchSchema: z.ZodType<Partial<BrowserSettings>> = z.object({
  defaultSearchEngine: z.enum(BROWSER_SEARCH_ENGINES).optional(),
  defaultZoom: z.number().finite().min(-50).max(50).optional(),
  memorySaverHours: z.number().finite().min(0).max(720).optional(),
  historyEnabled: z.boolean().optional(),
  browserIdentity: z.enum(BROWSER_IDENTITY_MODES).optional(),
  extensionsEnabled: z.boolean().optional(),
  passwordManagerEnabled: z.boolean().optional(),
  webStoreEnabled: z.boolean().optional(),
}).strict() as unknown as z.ZodType<Partial<BrowserSettings>>
export const rpcSettingsSetArgs = z.object({ patch: settingsPatchSchema }).strict()
export const rpcProfilesArgs = z.object({ action: z.enum(['list', 'create', 'delete', 'setDefault']), profileId: z.string().min(1).max(128).optional(), label: z.string().min(1).max(128).optional(), scope: z.enum(['default', 'isolated']).optional() }).strict()
export const rpcIdentityArgs = z.object({ action: z.enum(['get', 'set']), mode: z.enum(BROWSER_IDENTITY_MODES).optional() }).strict()
export const rpcHistoryListArgs = z.object({
  profileId: z.string().min(1).max(128).optional(),
  scope: z.string().min(1).max(4_096).optional(),
  limit: z.number().int().min(1).max(BROWSER_LIMITS.historyEntries).optional(),
}).strict()
export const rpcHistoryClearArgs = z.object({ profileId: z.string().min(1).max(128).optional() }).strict()
export const rpcViewportArgs = z.object({
  pageId: pageIdSchema,
  preset: z.enum(['desktop', 'iphone 15', 'iphone 14', 'pixel 7', 'ipad mini']),
}).strict()

export const rpcDomainArgs = z.object({
  domain: z.enum(['cookies', 'dataImport', 'extensions', 'passwords']),
  action: z.string().min(1).max(64),
  payload: z.record(z.string(), z.unknown()).optional(),
}).strict()

/** Shape validated RPC payload as a grant level. */
export function asGrantLevel(level: z.infer<typeof grantLevelSchema>): BrowserGrantLevel {
  return level
}
