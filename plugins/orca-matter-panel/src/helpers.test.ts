// Helpers, config, profile sync and Orca CLI invocation tests (run by `orca plugin test .`).
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  lstatSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import {
  DEFAULT_DSH_APP,
  DEFAULT_DSH_BIN,
  baseUrlOf,
  buildDshEnvironment,
  execOrcaCli,
  extractTokenUrl,
  isExecutableFile,
  missingTokenWarning,
  portOfUrl,
  readMatterTokenFile,
  redactSecrets,
  resolveConfig,
  resolveMatterToken,
  resolveOrcaCli,
  resolveOrcaCliCandidates,
  stripAnsi,
  syncWebProfile
} from './worker'

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

function withTempDir(prefix: string, task: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  try {
    task(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('token URL extraction tolerates ANSI output, logs before the URL and trailing punctuation', () => {
  const raw =
    '\u001b[32m[info]\u001b[0m starting...\r\ndsh web: http://127.0.0.1:53908/?token=nl9zcGqqfoeAIKJ2PIliMvld9qL-ufCMwOF72v5zjQU\r\n'
  assert.equal(
    extractTokenUrl(raw),
    'http://127.0.0.1:53908/?token=nl9zcGqqfoeAIKJ2PIliMvld9qL-ufCMwOF72v5zjQU'
  )
  assert.equal(
    extractTokenUrl('dsh web: https://host.local:8080/ui/?token=abc123),'),
    'https://host.local:8080/ui/?token=abc123'
  )
  assert.equal(extractTokenUrl('dsh web: http://127.0.0.1:3823/'), null)
  assert.equal(extractTokenUrl('http://127.0.0.1:3823/?token='), null)
  assert.equal(extractTokenUrl('not a url token=abc'), null)
  assert.equal(stripAnsi('\u001b[31merr\u001b[0m'), 'err')
  assert.equal(portOfUrl('http://127.0.0.1:53908/?token=abc'), 53908)
  assert.equal(portOfUrl('https://example.test/'), 443)
  assert.equal(portOfUrl('file:///tmp/x'), null)
})

test('base URL drops the token query and keeps path, other query parameters and fragment', () => {
  assert.equal(baseUrlOf('http://127.0.0.1:53908/?token=abc'), 'http://127.0.0.1:53908/')
  assert.equal(baseUrlOf('http://127.0.0.1:53908?token=abc'), 'http://127.0.0.1:53908/')
  assert.equal(baseUrlOf('http://127.0.0.1:53908/?x=1&token=abc&y=2'), 'http://127.0.0.1:53908/?x=1&y=2')
  assert.equal(baseUrlOf('https://example.test/ui/?token=abc&x=1'), 'https://example.test/ui/?x=1')
  assert.equal(baseUrlOf('https://example.test/ui/?token=abc#frag'), 'https://example.test/ui/#frag')
  assert.equal(baseUrlOf('not a url'), null)
})

test('redaction removes every URL and token value', () => {
  const text = 'failed at http://127.0.0.1:59088/?token=SECRET123 and https://x.test/a?token=OTHER&x=1'
  const redacted = redactSecrets(text)
  assert.ok(!redacted.includes('SECRET123'))
  assert.ok(!redacted.includes('OTHER'))
  assert.ok(!redacted.includes('http'))
  assert.ok(redacted.includes('已隐藏'))
  assert.ok(!redactSecrets('left ?token=abcdef').includes('abcdef'))
})

test('config resolves defaults from settings only and ignores worker environment overrides', () => {
  const home = '/tmp/home-test'
  const defaults = resolveConfig({}, home)
  assert.equal(defaults.dshApp, DEFAULT_DSH_APP)
  assert.equal(defaults.dshBin, DEFAULT_DSH_BIN)
  assert.equal(defaults.dshHome, '/tmp/home-test/.dsh')
  assert.equal(defaults.syncProfile, false)
  assert.equal(defaults.tokenFile, '')

  const custom = resolveConfig(
    {
      MATTER_PANEL_DSH_APP: '/Applications/Env.app/Contents/MacOS/DeepSeek Harness',
      MATTER_PANEL_DSH_HOME: '~/env-dsh',
      MATTER_PANEL_SYNC_PROFILE: '1',
      DSH_HOME: '/tmp/env-dsh',
      MATTER_PANEL_TOKEN_FILE: '/tmp/env.token'
    },
    home,
    {
      dshApp: '/Applications/Settings.app/Contents/MacOS/DeepSeek Harness',
      dshHome: '~/custom-dsh',
      syncProfile: true,
      tokenFile: '~/matter.token'
    }
  )
  assert.equal(custom.dshApp, '/Applications/Settings.app/Contents/MacOS/DeepSeek Harness')
  assert.equal(
    custom.dshBin,
    '/Applications/Settings.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'
  )
  assert.equal(custom.dshHome, '/tmp/home-test/custom-dsh')
  assert.equal(custom.syncProfile, true)
  assert.equal(custom.tokenFile, '/tmp/home-test/matter.token')

  const fromUserData = resolveConfig({ ORCA_USER_DATA_PATH: '/tmp/orca-data', DSH_HOME: '/tmp/dsh' }, home)
  assert.equal(fromUserData.dshHome, '/tmp/home-test/.dsh')
  assert.equal(resolveConfig({}, home, { dshBin: '/tmp/dsh-bin.js' }).dshBin, '/tmp/dsh-bin.js')
})

test('readMatterTokenFile accepts only owner-only token files with content', () => {
  withTempDir('matter-v3-token-', (dir) => {
    const tokenFile = join(dir, 'matter.token')
    writeFileSync(tokenFile, '  TOKEN_FROM_FILE\n')
    chmodSync(tokenFile, 0o600)
    assert.equal(readMatterTokenFile(tokenFile), 'TOKEN_FROM_FILE')

    chmodSync(tokenFile, 0o644)
    assert.equal(readMatterTokenFile(tokenFile), null)

    const emptyFile = join(dir, 'empty.token')
    writeFileSync(emptyFile, '\n  \n')
    chmodSync(emptyFile, 0o600)
    assert.equal(readMatterTokenFile(emptyFile), null)

    assert.equal(readMatterTokenFile(join(dir, 'missing.token')), null)
  })
})

test('Matter token resolution uses secrets, then the settings token file, then macOS launchctl only', () => {
  assert.deepEqual(
    resolveMatterToken({
      secret: '  SECRET_TOKEN  ',
      tokenFile: '/tmp/matter-file.token',
      platform: 'darwin',
      runLaunchctl: () => 'LAUNCHCTL_TOKEN',
      readTokenFile: () => {
        throw new Error('file should not be read when secrets has the token')
      }
    }),
    { token: 'SECRET_TOKEN', source: 'secret' }
  )

  assert.deepEqual(
    resolveMatterToken({
      secret: '',
      tokenFile: '/tmp/matter-file.token',
      platform: 'darwin',
      runLaunchctl: () => 'LAUNCHCTL_TOKEN',
      readTokenFile: (path) => (path === '/tmp/matter-file.token' ? ' FILE_TOKEN ' : null)
    }),
    { token: 'FILE_TOKEN', source: 'file' }
  )

  assert.deepEqual(
    resolveMatterToken({
      secret: null,
      tokenFile: '/tmp/loose.token',
      platform: 'darwin',
      runLaunchctl: () => '  LAUNCHCTL_TOKEN \n',
      readTokenFile: () => null
    }),
    { token: 'LAUNCHCTL_TOKEN', source: 'launchctl' }
  )

  // Worker environment variables are invisible to plugins and are never consulted.
  const previous = process.env.MATTER_TOKEN
  process.env.MATTER_TOKEN = 'ENV_TOKEN_SHOULD_NOT_BE_USED'
  try {
    assert.deepEqual(
      resolveMatterToken({
        secret: null,
        tokenFile: '',
        platform: 'darwin',
        runLaunchctl: () => ''
      }),
      { token: null, source: null }
    )
  } finally {
    if (previous === undefined) delete process.env.MATTER_TOKEN
    else process.env.MATTER_TOKEN = previous
  }

  // Non-macOS has no launchctl fallback.
  assert.deepEqual(
    resolveMatterToken({
      secret: null,
      tokenFile: '',
      platform: 'linux',
      runLaunchctl: () => {
        throw new Error('launchctl must not be called on non-macOS')
      }
    }),
    { token: null, source: null }
  )
  assert.deepEqual(
    resolveMatterToken({
      secret: '',
      tokenFile: '/tmp/loose.token',
      platform: 'linux',
      readTokenFile: () => {
        throw new Error('unreadable token file')
      }
    }),
    { token: null, source: null }
  )
  assert.ok(missingTokenWarning('linux').includes('需要配置 MATTER_TOKEN'))
  assert.ok(!missingTokenWarning('linux').includes('launchctl setenv'))
  assert.ok(missingTokenWarning('darwin').includes('需要配置 MATTER_TOKEN'))
})

test('buildDshEnvironment passes only the resolved Matter token in the child env', () => {
  const config = resolveConfig({}, '/tmp/home-test')
  const withToken = buildDshEnvironment(config, {
    baseEnv: { PATH: '/bin', MATTER_TOKEN: 'INHERITED_TOKEN' },
    token: '  CHILD_TOKEN  '
  })
  assert.equal(withToken.tokenResolved, true)
  assert.equal(withToken.env.MATTER_TOKEN, 'CHILD_TOKEN')
  assert.equal(withToken.env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(withToken.env.DSH_HOME, config.dshHome)
  assert.equal(withToken.env.PATH, '/bin')

  const withoutToken = buildDshEnvironment(config, {
    baseEnv: { PATH: '/bin', MATTER_TOKEN: 'INHERITED_TOKEN' },
    token: null
  })
  assert.equal(withoutToken.tokenResolved, false)
  assert.equal('MATTER_TOKEN' in withoutToken.env, false)
  assert.equal(withoutToken.env.ELECTRON_RUN_AS_NODE, '1')
})

test('Orca CLI resolution prefers the environment and falls back to known app paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'matter-v3-cli-'))
  try {
    const fakeCli = join(dir, 'orca-fake')
    writeFileSync(fakeCli, '#!/bin/sh\necho ok\n')
    chmodSync(fakeCli, 0o755)
    assert.equal(isExecutableFile(fakeCli), true)
    const env = {
      ORCA_CLI_COMMAND: fakeCli,
      ORCA_CLI_BIN_DIR: '/tmp/no-such-bin-dir',
      PATH: '/usr/bin:/bin'
    }
    const candidates = resolveOrcaCliCandidates(env)
    assert.equal(candidates[0], fakeCli)
    assert.ok(candidates.includes('/tmp/no-such-bin-dir/orca'))
    assert.ok(candidates.includes('/Applications/Orca.app/Contents/Resources/bin/orca'))
    assert.equal(resolveOrcaCli(env), fakeCli)
    assert.equal(
      resolveOrcaCliCandidates({ PATH: '/tmp/no-such-path', ORCA_CLI_COMMAND: '/tmp/nope' }).includes(
        join(homedir(), 'AItools', 'apps', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca')
      ),
      true
    )
    writeFileSync(join(dir, 'not-exec'), 'x')
    assert.equal(isExecutableFile(join(dir, 'not-exec')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('execOrcaCli parses JSON and never leaks arguments or URLs in errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'matter-v3-exec-'))
  try {
    const okCli = join(dir, 'ok-cli')
    writeFileSync(okCli, '#!/bin/sh\nprintf \'%s\' \'{"ok":true,"result":{"browserPageId":"p1"}}\'\n')
    chmodSync(okCli, 0o755)
    const badCli = join(dir, 'bad-cli')
    writeFileSync(
      badCli,
      '#!/bin/sh\nprintf \'%s\' \'{"ok":false,"error":{"code":"selector_not_found","message":"bad http://127.0.0.1:59088/?token=SECRETARG"}}\'\n'
    )
    chmodSync(badCli, 0o755)
    const crashCli = join(dir, 'crash-cli')
    writeFileSync(crashCli, '#!/bin/sh\necho "err http://127.0.0.1:59088/?token=SECRETSTDERR" >&2\nexit 2\n')
    chmodSync(crashCli, 0o755)
    const secretUrl = 'http://127.0.0.1:59088/?token=SECRETARG'
    await Promise.all([
      execOrcaCli(okCli, ['tab', 'list', '--worktree', 'all', '--json']).then((result) => {
        assert.equal(result.ok, true)
        assert.equal(result.data?.browserPageId, 'p1')
      }),
      execOrcaCli(badCli, ['goto', '--url', secretUrl, '--json']).then((result) => {
        assert.equal(result.ok, false)
        assert.ok(result.error?.includes('selector_not_found'))
        assert.ok(!result.error?.includes('SECRETARG'))
        assert.ok(!result.error?.includes('http'))
      }),
      execOrcaCli(crashCli, ['tab', 'create', '--url', secretUrl, '--json']).then((result) => {
        assert.equal(result.ok, false)
        assert.ok(!result.error?.includes('SECRETSTDERR'))
        assert.ok(!result.error?.includes('59088'))
        assert.ok(!result.error?.includes('token=SECRET'))
      })
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('syncWebProfile syncs only allowlisted desktop bundles into an isolated web profile', () => {
  withTempDir('matter-v3-sync-', (root) => {
    const desktop = join(root, 'desktop')
    const web = join(root, 'web')
    mkdirSync(desktop, { recursive: true })
    mkdirSync(web, { recursive: true })
    writeJson(join(desktop, 'package.json'), {
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {
        '@deepseek-ai/dsh-linear': '0.3.0-rc.1',
        '@local/dsh-mail': 'link:/tmp/dsh-mail',
        '@deepseek-ai/dsh-desktop-host': '0.3.0-rc.1'
      },
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-base',
            '@deepseek-ai/dsh-web-app',
            '@deepseek-ai/dsh-desktop-host',
            '@deepseek-ai/dsh-timeline',
            '@deepseek-ai/dsh-linear',
            '@local/dsh-mail',
            '@example/not-allowlisted'
          ]
        }
      }
    })
    writeFileSync(join(desktop, 'cordis.patch.yml'), 'patch: desktop\n')
    const mailDir = join(desktop, 'node_modules/@local/dsh-mail')
    mkdirSync(mailDir, { recursive: true })
    writeFileSync(join(mailDir, 'index.js'), 'export default 1\n')
    const linkedTarget = join(root, 'linked-package')
    mkdirSync(linkedTarget, { recursive: true })
    writeFileSync(join(linkedTarget, 'package.json'), '{"name":"linked"}\n')
    symlinkSync(linkedTarget, join(desktop, 'node_modules/@local/linked'), 'dir')

    writeJson(join(web, 'package.json'), {
      name: 'dsh-profile-web',
      private: true,
      dependencies: { 'web-only-dep': '^1.0.0' },
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-base',
            '@deepseek-ai/dsh-web-app',
            '@deepseek-ai/dsh-timeline',
            '@deepseek-ai/dsh-web-only-bundle'
          ]
        }
      }
    })
    writeFileSync(join(web, 'cordis.patch.yml'), 'patch: old-web\n')

    const result = syncWebProfile({ dshHome: root, desktopDir: desktop, webDir: web })
    assert.ok(result.summary.includes('synced 6 bundles, 3 dependencies, 1 node_modules entries'))
    assert.equal(result.bundles, 6)
    assert.equal(result.dependencies, 3)
    assert.equal(result.copiedPatch, true)

    const pkg = JSON.parse(readFileSync(join(web, 'package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } }
      dependencies: Record<string, string>
    }
    assert.deepEqual(pkg.dsh.profile.bundles, [
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      '@deepseek-ai/dsh-timeline',
      '@deepseek-ai/dsh-linear',
      '@local/dsh-mail',
      '@deepseek-ai/dsh-web-only-bundle'
    ])
    assert.deepEqual(pkg.dependencies, {
      'web-only-dep': '^1.0.0',
      '@deepseek-ai/dsh-linear': '0.3.0-rc.1',
      '@local/dsh-mail': 'link:/tmp/dsh-mail'
    })
    assert.equal(readFileSync(join(web, 'cordis.patch.yml'), 'utf8'), 'patch: desktop\n')
    assert.equal(readFileSync(join(web, 'cordis.patch.yml.bak-matter-v3'), 'utf8'), 'patch: old-web\n')
    assert.equal(readFileSync(join(web, 'cordis.yml'), 'utf8'), '[]\n')
    assert.equal(readFileSync(join(web, 'pnpm-workspace.yaml'), 'utf8'), 'packages:\n  - .\n')
    assert.equal(readFileSync(join(web, 'node_modules/@local/dsh-mail/index.js'), 'utf8'), 'export default 1\n')
    const linked = join(web, 'node_modules/@local/linked')
    assert.equal(lstatSync(linked).isSymbolicLink(), true)
    assert.equal(readlinkSync(linked), linkedTarget)
    assert.equal(readFileSync(join(desktop, 'cordis.patch.yml'), 'utf8'), 'patch: desktop\n')
    assert.equal(existsSync(join(web, 'node_modules/@deepseek-ai/dsh-desktop-host')), false)
  })
})

test('syncWebProfile carries the allowlisted dsh-bots link bundle, dependency and node_modules link into web', () => {
  withTempDir('matter-v3-sync-bots-', (root) => {
    const desktop = join(root, 'desktop')
    const web = join(root, 'web')
    mkdirSync(desktop, { recursive: true })
    mkdirSync(web, { recursive: true })
    writeJson(join(desktop, 'package.json'), {
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {
        '@matter/dsh-calendar': 'link:/tmp/dsh-calendar',
        '@matter/dsh-bots': 'link:/tmp/dsh-bots'
      },
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-base',
            '@deepseek-ai/dsh-web-app',
            '@matter/dsh-calendar',
            '@matter/dsh-bots'
          ]
        }
      }
    })
    const botsTarget = join(root, 'bots-package')
    mkdirSync(join(botsTarget, 'lib'), { recursive: true })
    writeFileSync(join(botsTarget, 'package.json'), '{"name":"@matter/dsh-bots"}\n')
    writeFileSync(join(botsTarget, 'lib', 'index.js'), 'export default 1\n')
    mkdirSync(join(desktop, 'node_modules/@matter'), { recursive: true })
    symlinkSync(botsTarget, join(desktop, 'node_modules/@matter/dsh-bots'), 'dir')

    const result = syncWebProfile({ dshHome: root, desktopDir: desktop, webDir: web })
    assert.equal(result.bundles, 4)
    assert.equal(result.dependencies, 2)

    const pkg = JSON.parse(readFileSync(join(web, 'package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } }
      dependencies: Record<string, string>
    }
    assert.deepEqual(pkg.dsh.profile.bundles, [
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      '@matter/dsh-calendar',
      '@matter/dsh-bots'
    ])
    assert.deepEqual(pkg.dependencies, {
      '@matter/dsh-calendar': 'link:/tmp/dsh-calendar',
      '@matter/dsh-bots': 'link:/tmp/dsh-bots'
    })
    const linked = join(web, 'node_modules/@matter/dsh-bots')
    assert.equal(lstatSync(linked).isSymbolicLink(), true)
    assert.equal(readlinkSync(linked), botsTarget)
    assert.equal(readFileSync(join(linked, 'lib', 'index.js'), 'utf8'), 'export default 1\n')
  })
})

test('syncWebProfile carries the Matter Web bundle and host/client links into the web profile', () => {
  withTempDir('matter-v3-sync-matter-', (root) => {
    const desktop = join(root, 'desktop')
    const web = join(root, 'web')
    mkdirSync(desktop, { recursive: true })
    mkdirSync(web, { recursive: true })
    writeJson(join(desktop, 'package.json'), {
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: { '@matter/dsh-calendar': 'link:/tmp/dsh-calendar' },
      dsh: {
        profile: {
          bundles: [
            '@deepseek-ai/dsh-base',
            '@deepseek-ai/dsh-web-app',
            '@deepseek-ai/dsh-desktop-host',
            '@matter/dsh-calendar',
            '@matter/ui-appearance'
          ]
        }
      }
    })
    writeFileSync(join(desktop, 'cordis.patch.yml'), '- insert: []\n')
    const linked = [
      '@matter/ui-matter',
      '@matter/client-data',
      '@matter/ui-appearance',
      '@matter/ui-gateway',
      '@matter/issue-controller',
      '@matter/project-controller',
      '@matter/document-controller',
      '@matter/identity-controller',
      '@matter/team-controller',
      '@matter/comment-controller',
      '@matter/realtime-controller',
      '@matter/references-controller'
    ]
    for (const name of linked) {
      const target = join(root, 'packages', name.replace('/', '__'))
      mkdirSync(target, { recursive: true })
      writeFileSync(join(target, 'package.json'), `${JSON.stringify({ name, version: '0.0.0' })}\n`)
      const linkPath = join(desktop, 'node_modules', ...name.split('/'))
      mkdirSync(join(linkPath, '..'), { recursive: true })
      symlinkSync(target, linkPath, 'dir')
    }
    const desktopOnlyTarget = join(root, 'desktop-only')
    mkdirSync(desktopOnlyTarget, { recursive: true })
    writeFileSync(join(desktopOnlyTarget, 'package.json'), '{"name":"@matter/desktop-only"}\n')
    symlinkSync(desktopOnlyTarget, join(desktop, 'node_modules/@matter/desktop-only'), 'dir')

    const result = syncWebProfile({ dshHome: root, desktopDir: desktop, webDir: web })
    const pkg = JSON.parse(readFileSync(join(web, 'package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } }
      dependencies: Record<string, string>
    }
    assert.equal(result.bundles, 5)
    assert.deepEqual(pkg.dsh.profile.bundles, [
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      '@matter/dsh-calendar',
      '@matter/ui-appearance',
      '@matter/ui-matter'
    ])
    for (const name of linked) {
      const target = realpathSync(join(root, 'packages', name.replace('/', '__')))
      assert.equal(realpathSync(pkg.dependencies[name].slice('link:'.length)), target, name)
      const copied = join(web, 'node_modules', ...name.split('/'))
      assert.equal(lstatSync(copied).isSymbolicLink(), true, name)
      assert.equal(realpathSync(copied), target, name)
    }
    assert.equal(pkg.dependencies['@matter/desktop-only'], undefined)
    assert.equal(pkg.dsh.profile.bundles.includes('@matter/desktop-only'), false)
  })
})

test('syncWebProfile throws when the desktop profile is missing', () => {
  withTempDir('matter-v3-sync-missing-', (root) => {
    let message = ''
    try {
      syncWebProfile({
        dshHome: root,
        desktopDir: join(root, 'missing'),
        webDir: join(root, 'web')
      })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    assert.ok(message.includes('desktop profile package.json not found'))
  })
})
