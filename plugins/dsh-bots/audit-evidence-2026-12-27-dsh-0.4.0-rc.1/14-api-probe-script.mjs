import { chromium } from '/Users/dylan/.npm-global/lib/node_modules/playwright-core/index.mjs'
const url = process.argv[2]
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] })
const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } })
const page = await ctx.newPage()
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }); await page.waitForTimeout(6000)
const out = await page.evaluate(async () => {
  const call = async (method, args = {}) => {
    const r = await fetch('/api/' + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'client-request', rpcId: 'p-' + method + Math.random(), method, payload: { args } }) })
    const text = await r.text(); let j; try { j = JSON.parse(text) } catch { return { status: r.status, text: text.slice(0, 300) } }
    return j
  }
  const presets = await call('agentPresets/list')
  const snap = await call('dshBots/getBotsSnapshot')
  const board = await call('dshBots/getBoard', { options: { limit: 200 } })
  const runs = await call('dshBots/listWorkerRuns', { options: {} })
  const list = await call('session/list', { _request: {} })
  return { presets, snap, board, runs, list }
})
const brief = x => JSON.stringify(x).slice(0, 500)
console.log('presets:', brief(out.presets))
console.log('snap:', brief(out.snap))
console.log('board:', brief(out.board))
console.log('runs:', brief(out.runs))
console.log('list:', brief(out.list))
await browser.close()
