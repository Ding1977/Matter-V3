import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

function repositoryUrl() {
  const remote = git('remote', 'get-url', 'origin')
  const match = /^(?:git@([^:]+):|ssh:\/\/git@([^/]+)\/|https?:\/\/([^/]+)\/)(.+?)(?:\.git)?$/.exec(remote)
  const host = match?.[1] ?? match?.[2] ?? match?.[3]
  if (host === undefined || match?.[4] === undefined) throw new Error(`Unsupported origin URL: ${remote}`)
  return `https://${host}/${match[4]}`
}

function localized(pluginDir, field) {
  const read = language => readJson(join(pluginDir, 'locale', `${language}.json`)).meta[field]
  return { en: read('en'), zh: read('zh') }
}

const commitAt = process.argv.indexOf('--commit')
const commit = commitAt === -1 ? git('rev-parse', 'HEAD') : process.argv[commitAt + 1]
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('--commit must be a full lowercase commit SHA')

const repository = repositoryUrl()
const candidateDirectories = [
  ...readdirSync(join(root, 'plugins'), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => `plugins/${entry.name}`),
  ...readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .flatMap(entry => readdirSync(join(root, 'packages', entry.name), { withFileTypes: true })
      .filter(child => child.isDirectory())
      .map(child => `packages/${entry.name}/${child.name}`)),
].sort()

const plugins = candidateDirectories
  .flatMap(relative => {
    const pluginDir = join(root, relative)
    const manifestPath = join(pluginDir, 'package.json')
    if (!existsSync(manifestPath)) return []
    const manifest = readJson(manifestPath)
    if (manifest.dsh?.bundle === undefined) return []
    const icon = readFileSync(join(pluginDir, 'icon.svg')).toString('base64')
    return [{
      name: manifest.name,
      title: localized(pluginDir, 'title'),
      description: localized(pluginDir, 'description'),
      icon: `data:image/svg+xml;base64,${icon}`,
      homepage: `${repository}/tree/main/${relative}`,
      repository: { url: repository, directory: relative },
      versions: [{
        version: manifest.version,
        publishTimestamp: Number(git('log', '-1', '--format=%ct', '--', relative)),
        source: { type: 'git', url: repository, commit, path: relative },
        ...(manifest.engines?.dsh === undefined ? {} : { engines: { dsh: manifest.engines.dsh } }),
      }],
    }]
  })

if (plugins.length === 0) throw new Error('No packages with dsh.bundle under plugins/ or packages/')

const index = {
  format: 1,
  title: { en: 'Matter V3 plugins', zh: 'Matter V3 插件' },
  description: { en: 'DSH plugins developed in the Matter V3 repository.', zh: 'Matter V3 仓库内开发的 DSH 插件。' },
  plugins,
}
writeFileSync(join(root, 'index.json'), `${JSON.stringify(index, null, 2)}\n`)
console.log(`index.json: ${plugins.length} plugins at ${commit}`)
