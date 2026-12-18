/**
 * End-to-end test through the plugin's own code path.
 *
 * Adds a real account, stores the credentials, and calls the same testAccount()
 * the UI button calls. Nothing is mocked: the service opens a real IMAP and SMTP
 * connection with the values the plugin itself would use.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const B = process.env.MAIL_PLUGIN_DIR ?? process.cwd()
const { createHostResources } = await import(B + '/src/host/resources.ts')
const { MemoryCredentialStore } = await import(B + '/src/runtime/credentials.ts')

const email = process.env.T_USER
const code = process.env.T_PASS
if (!email || !code) { console.log('需要 T_USER 与 T_PASS'); process.exit(2) }

const dir = mkdtempSync(join(tmpdir(), 'mail-e2e-real-'))
const credentials = new MemoryCredentialStore()
const resources = createHostResources({
  config: { dataDir: dir, ownerId: 'owner', maxRequestBytes: 1048576 },
  overrides: { credentials },
})
const owner = resources.ownerActor()

try {
  const account = await resources.service.addAccount(owner, {
    email, displayName: 'e2e', imapHost: 'imap.163.com', imapPort: 993, imapSecure: true,
    smtpHost: 'smtp.163.com', smtpPort: 465, smtpSecure: true,
    imapUsername: email, imapPassword: code, smtpUsername: email, smtpPassword: code,
  })
  console.log('1. 添加账户:', account.id.slice(0, 8), account.email)

  const stored = await credentials.get(account.id)
  console.log('2. 凭据已存:', stored.imapPassword === code ? '一致' : '不一致')

  console.log('3. 调用插件自己的 testAccount()…')
  const result = await resources.service.testAccount(owner, account.id)
  console.log('   结果:', JSON.stringify(result))
  console.log(result.imap && result.smtp ? '\n✅ 端到端通过' : '\n❌ 端到端失败')
} catch (error) {
  console.log('异常:', error?.code ?? '', error?.message)
  if (error?.detail) console.log('detail:', JSON.stringify(error.detail))
} finally {
  await resources.dispose()
  rmSync(dir, { recursive: true, force: true })
}
