/** Probe the DSH Web shell DOM to find the mail entry and panel selectors. */
import { writeFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function probe({ base, token, page, shot, sleep, root }) {
  await page.goto(`${base}/?token=${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(3500)
  const info = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('button, [role="button"], a')].map(el => ({
      tag: el.tagName, label: el.getAttribute('aria-label') ?? '', text: (el.textContent ?? '').trim().slice(0, 50),
      attrs: [...el.attributes].filter(a => a.name.startsWith('data-') || a.name === 'id').map(a => `${a.name}=${a.value.slice(0, 40)}`).join(' '),
    }))
    const slots = [...document.querySelectorAll('[data-slot-error]')].length
    return { title: document.title, bodyText: (document.body.innerText ?? '').slice(0, 3000), buttons: buttons.slice(0, 120), slots, url: location.href.replace(/token=[^&]+/, 'token=<redacted>') }
  })
  writeFileSync(join(root, 'shell-probe.json'), JSON.stringify(info, null, 1))
  await shot(page, 'probe-shell.png')
  return info
}
