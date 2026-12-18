/**
 * Tell a NetEase user which permission is missing.
 *
 * NetEase answers IMAP with the same text for a wrong code and a disabled service,
 * so the plugin cannot distinguish them. SMTP does: `535` means the account or code
 * is wrong, while `550 User has no permission` means the account exists but client
 * access is off. This script reports only that distinction; it never prints the code.
 *
 * Usage: T_USER=you@163.com T_PASS=<auth code> node scripts/check-163-permission.mjs
 */
import nodemailer from 'nodemailer'
import { ImapFlow } from 'imapflow'

const user = process.env.T_USER
const pass = process.env.T_PASS
if (!user || !pass) { console.log('请设置 T_USER 与 T_PASS。'); process.exit(2) }

const smtp = nodemailer.createTransport({ host: 'smtp.163.com', port: 465, secure: true, auth: { user, pass } })
let smtpText = ''
try { await smtp.verify() } catch (e) { smtpText = String(e.response || e.message) }

const imap = new ImapFlow({ host: 'imap.163.com', port: 993, secure: true, auth: { user, pass }, logger: false })
let imapText = ''
try { await imap.connect(); await imap.logout() } catch (e) { imapText = String(e.responseText || e.message) }

console.log('SMTP:', smtpText || '通过')
console.log('IMAP:', imapText || '通过')
console.log('')

if (!smtpText && !imapText) {
  console.log('结论：两个协议都通过，可以在插件里添加账户。')
} else if (/550/.test(smtpText)) {
  console.log('结论：账号存在，但没有客户端访问权限。')
  console.log('要做：163 网页版 → 设置 → POP3/SMTP/IMAP → 开启「IMAP/SMTP服务」')
  console.log('     然后点「新增授权密码」生成专用密码（只显示一次）。')
  console.log('     只开开关不生成授权密码，仍然连不上。')
} else if (/535/.test(smtpText)) {
  console.log('结论：账号或授权码不正确。')
  console.log('要做：确认邮箱地址完整（含 @163.com），授权码是刚生成的那一串。')
} else {
  console.log('结论：未识别的状态，把上面两行原样反馈。')
}
