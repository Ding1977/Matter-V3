/**
 * Bot home-directory validation, creation, and file-backed projections.
 *
 * Home directories live under `Config.botsRoot`: `AGENTS.md` is the native
 * instruction file read by DSH `agent-instructions`, `SOUL.md` and `MEMORY.md`
 * are Bot-private files exposed only as bounded read-only context/preview, and
 * `skills/` holds native-format skill files (directory `<name>/SKILL.md` or
 * flat `<name>.md` with YAML frontmatter). Existing files are never overwritten.
 */
import { constants, promises as fs, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { BotLaunchDto, BotSkillDto, BotWhoCanAskDto } from '../shared/remote-types.ts'
import { LOCAL_HOST_ID, parseHostId } from '../shared/host-identity.ts'
import type { WhoCanAskEntry } from './registry.ts'

/** Folder name rule from the BotRecord contract. */
export const BOT_FOLDER_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/

/** Validation failure for one Bot request field. */
export class BotValidationError extends Error {
  /**
   * @param field - rejected request field.
   * @param reason - short machine-readable reason.
   */
  constructor(readonly field: string, readonly reason: string) {
    super(`invalid ${field}: ${reason}`)
    this.name = 'BotValidationError'
  }
}

/** Normalized launch settings persisted on a Bot record. */
export type NormalizedLaunch = BotLaunchDto | undefined

/** Expand a leading `~` and resolve an absolute path. */
export function expandHomePath(input: string): string {
  if (input === '~') return homedir()
  if (input.startsWith('~/')) return path.join(homedir(), input.slice(2))
  return path.resolve(input)
}

/** Validate a Bot display name and return the trimmed value. */
export function validateBotName(value: unknown): string {
  if (typeof value !== 'string') throw new BotValidationError('name', 'must-be-string')
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new BotValidationError('name', 'empty')
  if (Array.from(trimmed).length > 64) throw new BotValidationError('name', 'too-long')
  if (CONTROL_CHARS.test(trimmed)) throw new BotValidationError('name', 'control-characters')
  return trimmed
}

/** Validate a folder name and return it unchanged. */
export function validateBotFolder(value: unknown): string {
  if (typeof value !== 'string') throw new BotValidationError('folder', 'must-be-string')
  if (!BOT_FOLDER_PATTERN.test(value)) throw new BotValidationError('folder', 'pattern')
  return value
}

/** Derive a folder slug from a Bot name; non-ASCII names fall back to `bot`. */
export function deriveFolderSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug.length > 0 ? slug.slice(0, 64) : 'bot'
}

/** Validate an avatar filename; only a bare filename inside the home directory is allowed. */
export function validateAvatar(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) throw new BotValidationError('avatar', 'empty')
  if (value === '.' || value === '..') throw new BotValidationError('avatar', 'path-traversal')
  if (value.includes('/') || value.includes('\\') || path.isAbsolute(value) || value.includes('\0')) {
    throw new BotValidationError('avatar', 'not-a-filename')
  }
  if (value.length > 255) throw new BotValidationError('avatar', 'too-long')
  return value
}

/** Validate a short free-form color label. */
export function validateAvatarColor(value: unknown): string {
  if (typeof value !== 'string') throw new BotValidationError('avatarColor', 'must-be-string')
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 64 || CONTROL_CHARS.test(trimmed)) {
    throw new BotValidationError('avatarColor', 'invalid')
  }
  return trimmed
}

/** Validate an agent preset id. */
export function validateAgentPreset(value: unknown): string {
  if (typeof value !== 'string') throw new BotValidationError('agentPreset', 'must-be-string')
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 128 || CONTROL_CHARS.test(trimmed)) {
    throw new BotValidationError('agentPreset', 'invalid')
  }
  return trimmed
}

/** Validate a permission preset name. */
export function validatePermissionMode(value: unknown): string {
  if (typeof value !== 'string') throw new BotValidationError('permissionMode', 'must-be-string')
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 128 || CONTROL_CHARS.test(trimmed)) {
    throw new BotValidationError('permissionMode', 'invalid')
  }
  return trimmed
}

/** Validate and normalize launch settings. */
export function normalizeLaunch(value: unknown, base?: BotLaunchDto): NormalizedLaunch {
  if (value === undefined) {
    return base === undefined ? undefined : normalizeLaunch(base)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BotValidationError('launch', 'must-be-object')
  }
  const input = value as { readonly model?: unknown; readonly options?: unknown }
  let model = base?.model
  if (input.model !== undefined) {
    if (typeof input.model !== 'string') throw new BotValidationError('launch.model', 'must-be-string')
    const trimmed = input.model.trim()
    if (trimmed.length === 0 || trimmed.length > 256 || CONTROL_CHARS.test(trimmed)) {
      throw new BotValidationError('launch.model', 'invalid')
    }
    model = trimmed
  }
  let options: Record<string, unknown> = { ...(base?.options ?? {}) }
  if (input.options !== undefined) {
    if (typeof input.options !== 'object' || input.options === null || Array.isArray(input.options)) {
      throw new BotValidationError('launch.options', 'must-be-object')
    }
    try {
      // Validate JSON safety now; DTOs never carry non-JSON values.
      JSON.stringify(input.options)
    } catch {
      throw new BotValidationError('launch.options', 'not-json-safe')
    }
    options = { ...(input.options as Record<string, unknown>) }
  }
  if (model === undefined && Object.keys(options).length === 0) return undefined
  return {
    ...(model === undefined ? {} : { model }),
    options: options as NonNullable<BotLaunchDto['options']>,
  }
}

/** Validate who-can-ask entries. */
export function validateWhoCanAsk(value: unknown): readonly WhoCanAskEntry[] {
  if (!Array.isArray(value)) throw new BotValidationError('whoCanAsk', 'must-be-array')
  if (value.length > 200) throw new BotValidationError('whoCanAsk', 'too-many')
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new BotValidationError(`whoCanAsk[${index}]`, 'must-be-object')
    }
    const entry = item as Record<string, unknown>
    const kind = entry.kind
    if (kind !== 'member' && kind !== 'channel-member' && kind !== 'group') {
      throw new BotValidationError(`whoCanAsk[${index}].kind`, 'invalid')
    }
    if (typeof entry.id !== 'string' || entry.id.trim().length === 0 || entry.id.length > 256) {
      throw new BotValidationError(`whoCanAsk[${index}].id`, 'invalid')
    }
    let name: string | undefined
    if (entry.name !== undefined) {
      if (typeof entry.name !== 'string' || entry.name.length > 256 || CONTROL_CHARS.test(entry.name)) {
        throw new BotValidationError(`whoCanAsk[${index}].name`, 'invalid')
      }
      name = entry.name
    }
    let source: 'matter' | 'manual' | undefined
    if (entry.source !== undefined) {
      if (entry.source !== 'matter' && entry.source !== 'manual') {
        throw new BotValidationError(`whoCanAsk[${index}].source`, 'invalid')
      }
      source = entry.source
    }
    return {
      kind,
      id: entry.id,
      ...(name === undefined ? {} : { name }),
      ...(source === undefined ? {} : { source }),
    }
  })
}

/** Validate a sidebar order value. */
export function validateSidebarOrder(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || !Number.isFinite(value)) {
    throw new BotValidationError('sidebarOrder', 'must-be-integer')
  }
  return value
}

/** Validate a requestId. */
export function validateRequestId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 256 || CONTROL_CHARS.test(value)) {
    throw new BotValidationError('requestId', 'invalid')
  }
  return value
}

/** Validate a Bot id. */
export function validateBotId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 256 || CONTROL_CHARS.test(value)) {
    throw new BotValidationError('botId', 'invalid')
  }
  return value
}

/** Validate a Bot host id (`local` or `ssh:<alias>`); omitted means `local`. */
export function validateHostId(value: unknown): string {
  if (value === undefined) return LOCAL_HOST_ID
  const parsed = parseHostId(value)
  if (!parsed.ok) throw new BotValidationError('hostId', parsed.reason)
  return parsed.hostId
}

/** Validate a boolean field. */
export function validateBoolean(field: string, value: unknown): boolean {
  if (typeof value !== 'boolean') throw new BotValidationError(field, 'must-be-boolean')
  return value
}

/**
 * Ensure the path is inside the canonical bots root after symlink resolution.
 * @param root - resolved bots root directory.
 * @param candidate - absolute path candidate.
 * @returns the canonical candidate path inside the root.
 */
export async function assertInsideRoot(root: string, candidate: string): Promise<string> {
  const relative = path.relative(root, candidate)
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new BotValidationError('folder', 'outside-root')
  }
  try {
    const real = await fs.realpath(candidate)
    const realRelative = path.relative(root, real)
    if (realRelative === '' || realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
      throw new BotValidationError('folder', 'symlink-outside-root')
    }
    return real
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // The folder itself does not exist yet; its parent is the canonical root.
      return candidate
    }
    throw error
  }
}

/** Resolve and prepare the canonical bots root directory. */
export async function ensureBotsRoot(botsRoot: string): Promise<string> {
  const configured = expandHomePath(botsRoot)
  await fs.mkdir(configured, { recursive: true, mode: 0o700 })
  const real = await fs.realpath(configured)
  const stat = await fs.stat(real)
  if (!stat.isDirectory()) throw new BotValidationError('folder', 'bots-root-not-directory')
  return real
}

/** Pick a folder for a new Bot, appending `-2`, `-3`, ... on collisions. */
export async function allocateFolder(
  root: string,
  base: string,
  takenFolders: ReadonlySet<string>,
): Promise<string> {
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = index === 1 ? base : `${base}-${index}`
    if (takenFolders.has(candidate)) continue
    const exists = await pathExists(path.join(root, candidate))
    if (!exists) return candidate
  }
  throw new BotValidationError('folder', 'exhausted')
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function writeIfMissing(filePath: string, content: string): Promise<void> {
  try {
    await fs.writeFile(filePath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/**
 * Create the home directory and initial Orca-compatible layout without
 * overwriting existing files.
 * @param root - canonical bots root.
 * @param folder - validated folder name.
 * @returns the absolute home directory path inside the root.
 */
export async function prepareBotHome(root: string, folder: string): Promise<string> {
  const candidate = path.join(root, folder)
  const resolved = await assertInsideRoot(root, candidate)
  const stat = await statOrUndefined(resolved)
  if (stat !== undefined && !stat.isDirectory()) {
    throw new BotValidationError('folder', 'not-a-directory')
  }
  await fs.mkdir(resolved, { recursive: true, mode: 0o700 })
  const finalStat = await fs.stat(resolved)
  if (!finalStat.isDirectory()) throw new BotValidationError('folder', 'not-a-directory')
  // Home directories are owner-only; existing shared directories are tightened
  // instead of recreated.
  await fs.chmod(resolved, 0o700)
  await fs.mkdir(path.join(resolved, 'skills'), { recursive: true, mode: 0o700 })
  await fs.mkdir(path.join(resolved, 'memory'), { recursive: true, mode: 0o700 })
  await writeIfMissing(path.join(resolved, 'AGENTS.md'), '# Agent Instructions\n')
  await writeIfMissing(path.join(resolved, 'SOUL.md'), '# Soul\n')
  await writeIfMissing(path.join(resolved, 'MEMORY.md'), '# Memory\n')
  return resolved
}

async function statOrUndefined(target: string): Promise<import('node:fs').Stats | undefined> {
  try {
    return await fs.stat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** Read a text file from a home directory; errors degrade to undefined. */
export async function readHomeFile(root: string, homeDir: string, relativePath: string): Promise<string | undefined> {
  const target = path.join(homeDir, relativePath)
  try {
    await assertInsideRoot(root, homeDir)
    const real = await fs.realpath(target)
    const relative = path.relative(root, real)
    if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined
    return await fs.readFile(real, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    return undefined
  }
}

/** Truncate text by Unicode code points without splitting surrogate pairs. */
export function truncateText(text: string, max: number): string {
  if (max <= 0) return ''
  const chars = Array.from(text)
  return chars.length <= max ? text : chars.slice(0, max).join('')
}

/** First non-heading paragraph of SOUL.md, truncated for the summary purpose. */
export function extractPurpose(soulText: string | undefined): string | undefined {
  if (soulText === undefined) return undefined
  return extractFirstParagraph(soulText, 200)
}

function extractFirstParagraph(text: string, max: number): string | undefined {
  const blocks = text.replace(/\r\n/g, '\n').split(/\n\s*\n/)
  for (const block of blocks) {
    const lines = block.split('\n').map(line => line.trim()).filter(line => line.length > 0)
    const paragraph = lines.filter(line => !/^#{1,6}\s+/.test(line)).join(' ')
    if (paragraph.length > 0) return truncateText(paragraph, max)
  }
  return undefined
}

/** Count MEMORY.md topics (level-2+ headings, falling back to bullet entries). */
export function countMemoryTopics(memoryText: string | undefined): number {
  if (memoryText === undefined) return 0
  const lines = memoryText.replace(/\r\n/g, '\n').split('\n')
  let headings = 0
  for (const line of lines) {
    if (/^\s*#{2,6}\s+\S/.test(line)) headings += 1
  }
  if (headings > 0) return headings
  let bullets = 0
  for (const line of lines) {
    if (/^\s*[-*]\s+\S/.test(line)) bullets += 1
  }
  return bullets
}

/** Native skill-name grammar (matches DSH `dsh-skill`). */
export const BOT_SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Parsed frontmatter fields needed for Bot skill discovery. */
export interface ParsedSkillFrontmatter {
  readonly name?: string
  readonly description?: string
  readonly body: string
}

/**
 * Parse the small YAML frontmatter subset shared with DSH `skill-filesystem`:
 * `name` and `description` string fields between leading `---` fences.
 * @param content - raw skill file text.
 * @returns extracted fields and the body after the closing fence.
 */
export function parseSkillFrontmatter(content: string): ParsedSkillFrontmatter {
  const normalized = content.replace(/\r\n/g, '\n')
  const firstLineEnd = normalized.indexOf('\n')
  if (firstLineEnd < 0 || normalized.slice(0, firstLineEnd) !== '---') return { body: normalized }
  // Closing fence is a line that is exactly `---` after the opening line.
  const lineRe = /^---\r?$/gm
  lineRe.lastIndex = firstLineEnd + 1
  const closing = lineRe.exec(normalized)
  if (closing === null) return { body: normalized }
  const block = normalized.slice(firstLineEnd + 1, closing.index)
  const restStart = normalized.indexOf('\n', closing.index + closing[0].length)
  const body = restStart === -1 ? '' : normalized.slice(restStart + 1)
  const fields: Record<string, string> = {}
  for (const line of block.split('\n')) {
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim())
    if (match === null) continue
    const key = match[1] ?? ''
    let value = match[2] ?? ''
    value = value.trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (value.length > 0) fields[key] = value
  }
  return {
    ...(fields.name === undefined ? {} : { name: fields.name }),
    ...(fields.description === undefined ? {} : { description: fields.description }),
    body,
  }
}

/** Skill source label for Bot-home discovered skills. */
export const BOT_HOME_SKILL_SOURCE = 'dsh-bots-home'

/** One discovered Bot-home skill file with its required frontmatter fields. */
export interface HomeSkillFile {
  readonly name: string
  readonly description: string
  readonly filePath: string
  readonly directory: string
}

/**
 * Discover native-format skill files under `<homeDir>/skills`: directory bundles
 * `<name>/SKILL.md` and flat `<name>.md` files whose frontmatter carries a
 * kebab-case `name` and a non-empty `description`. Malformed entries are skipped.
 * @param root - canonical bots root for path containment.
 * @param homeDir - Bot home directory.
 * @returns discovered skill files sorted by name.
 */
export async function discoverHomeSkillFiles(root: string, homeDir: string): Promise<readonly HomeSkillFile[]> {
  try {
    await assertInsideRoot(root, homeDir)
    const skillsRoot = path.join(homeDir, 'skills')
    const realSkills = await fs.realpath(skillsRoot)
    const relative = path.relative(root, realSkills)
    if (relative.startsWith('..') || path.isAbsolute(relative)) return []
    const entries = await fs.readdir(realSkills, { withFileTypes: true })
    const skills: HomeSkillFile[] = []
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (entry.isSymbolicLink()) continue
      let filePath: string | undefined
      if (entry.isDirectory()) {
        filePath = path.join(realSkills, entry.name, 'SKILL.md')
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        filePath = path.join(realSkills, entry.name)
      }
      if (filePath === undefined) continue
      try {
        const content = await fs.readFile(filePath, 'utf8')
        const parsed = parseSkillFrontmatter(content)
        if (parsed.name === undefined || parsed.description === undefined) continue
        if (!BOT_SKILL_NAME_PATTERN.test(parsed.name) || parsed.description.length === 0) continue
        if (skills.some(existing => existing.name === parsed.name)) continue
        skills.push({ name: parsed.name, description: parsed.description, filePath, directory: path.dirname(filePath) })
      } catch {
        // Missing or unreadable skill entry is skipped; siblings remain available.
      }
    }
    return skills.sort((left, right) => left.name.localeCompare(right.name))
  } catch {
    return []
  }
}

/**
 * List skills under `skills/`, sorted by name; missing directories degrade to empty.
 * Mirrors DSH `skill-filesystem` discovery: directory bundles `<name>/SKILL.md`
 * and flat `<name>.md` files with valid frontmatter (`name` kebab-case and a
 * non-empty `description`). Malformed files are skipped.
 */
export async function listHomeSkills(root: string, homeDir: string): Promise<readonly BotSkillDto[]> {
  return (await discoverHomeSkillFiles(root, homeDir)).map(skill => ({
    name: skill.name,
    description: skill.description,
    source: BOT_HOME_SKILL_SOURCE,
  }))
}

/** Bounded limits for the read-only Bot context (memory index and soul summary). */
export interface BotContextLimits {
  readonly maxIndexChars: number
  readonly maxHeadings: number
  readonly maxSoulChars: number
  readonly maxContextBytes: number
}

/** Default bounds for Bot-private context; never admits full files. */
export const DEFAULT_BOT_CONTEXT_LIMITS: BotContextLimits = {
  maxIndexChars: 1200,
  maxHeadings: 24,
  maxSoulChars: 300,
  maxContextBytes: 2048,
}

/**
 * Build a bounded read-only index of MEMORY.md: headings (or leading bullets when
 * the file has no headings), capped by count and characters. Body paragraphs are
 * never included.
 * @param memoryText - raw MEMORY.md content, if present.
 * @param limits - count and character caps.
 * @returns bounded index text, or an empty string.
 */
export function renderMemoryIndex(memoryText: string | undefined, limits: Pick<BotContextLimits, 'maxIndexChars' | 'maxHeadings'> = DEFAULT_BOT_CONTEXT_LIMITS): string {
  if (memoryText === undefined) return ''
  const lines = memoryText.replace(/\r\n/g, '\n').split('\n')
  const entries: string[] = []
  for (const line of lines) {
    const heading = /^\s*(#{2,6})\s+(\S.*)$/.exec(line)
    if (heading !== null) {
      entries.push(`${heading[1] ?? '##'} ${(heading[2] ?? '').trim()}`)
      if (entries.length >= limits.maxHeadings) break
    }
  }
  if (entries.length === 0) {
    for (const line of lines) {
      const bullet = /^\s*[-*]\s+(\S.*)$/.exec(line)
      if (bullet !== null) {
        entries.push(`- ${(bullet[1] ?? '').trim()}`)
        if (entries.length >= limits.maxHeadings) break
      }
    }
  }
  if (entries.length === 0) return ''
  return truncateText(entries.join('\n'), limits.maxIndexChars)
}

/**
 * Compose the bounded per-Bot context (SOUL first paragraph + MEMORY index) for
 * `systemPrompt.context`. Full SOUL/MEMORY text never enters the system prefix.
 */
export function renderBotContextText(
  soulText: string | undefined,
  memoryText: string | undefined,
  limits: BotContextLimits = DEFAULT_BOT_CONTEXT_LIMITS,
): string {
  const parts: string[] = []
  if (soulText !== undefined) {
    const brief = extractFirstParagraph(soulText, limits.maxSoulChars)
    if (brief !== undefined && brief.length > 0) parts.push(`<bot-soul-summary>\n${brief}\n</bot-soul-summary>`)
  }
  const index = renderMemoryIndex(memoryText, limits)
  if (index.length > 0) parts.push(`<bot-memory-index>\n${index}\n</bot-memory-index>`)
  if (parts.length === 0) return ''
  const text = `<bot-context>\n${parts.join('\n')}\n</bot-context>`
  if (Buffer.byteLength(text, 'utf8') <= limits.maxContextBytes) return text
  const budget = Math.max(0, limits.maxContextBytes - 64)
  return truncateText(text, budget)
}

/** Map internal who-can-ask entries to the wire DTO. */
export function whoCanAskDtos(entries: readonly WhoCanAskEntry[]): readonly BotWhoCanAskDto[] {
  return entries.map(entry => ({
    kind: entry.kind,
    name: entry.name ?? entry.id,
    ...(entry.id === entry.name ? {} : { id: entry.id }),
    ...(entry.source === undefined ? {} : { source: entry.source }),
  }))
}

/**
 * Render the bounded per-agent Bot context (SOUL summary + MEMORY index).
 * Full files are never rendered into prompts.
 */
export async function renderBotPrompt(root: string, homeDir: string): Promise<string> {
  const [soul, memory] = await Promise.all([
    readHomeFile(root, homeDir, 'SOUL.md'),
    readHomeFile(root, homeDir, 'MEMORY.md'),
  ])
  return renderBotContextText(soul, memory)
}

/** Read SOUL/MEMORY-backed detail fields for one Bot home. */
export async function readHomeProjection(root: string, homeDir: string): Promise<{
  readonly soulPreview?: string
  readonly purpose?: string
  readonly memoryTopicCount: number
  readonly skills: readonly BotSkillDto[]
}> {
  const [soul, memory, skills] = await Promise.all([
    readHomeFile(root, homeDir, 'SOUL.md'),
    readHomeFile(root, homeDir, 'MEMORY.md'),
    listHomeSkills(root, homeDir),
  ])
  const soulTrimmed = soul?.trim()
  const purpose = extractPurpose(soulTrimmed)
  const soulPreview = soulTrimmed === undefined || soulTrimmed.length === 0
    ? undefined
    : truncateText(soulTrimmed, 500)
  return {
    ...(soulPreview === undefined ? {} : { soulPreview }),
    ...(purpose === undefined ? {} : { purpose }),
    memoryTopicCount: countMemoryTopics(memory),
    skills,
  }
}

/** Check whether a path exists without following a final symlink. */
export async function pathExistsNoFollow(target: string): Promise<boolean> {
  try {
    await fs.lstat(target)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** Check write access on a directory, used by import/validation paths. */
export async function canAccess(target: string, mode: number): Promise<boolean> {
  try {
    await fs.access(target, mode ?? constants.F_OK)
    return true
  } catch {
    return false
  }
}


/** Synchronous bounded Bot context used by a dynamic prompt context provider. */
export function renderBotPromptSync(root: string, homeDir: string): string {
  const read = (name: string): string | undefined => {
    try {
      const target = path.join(homeDir, name)
      const relativeHome = path.relative(root, homeDir)
      if (relativeHome.startsWith('..') || path.isAbsolute(relativeHome)) return undefined
      const real = realpathSync(target)
      const relative = path.relative(root, real)
      if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined
      return readFileSync(real, 'utf8').trim()
    } catch {
      return undefined
    }
  }
  return renderBotContextText(read('SOUL.md'), read('MEMORY.md'))
}
