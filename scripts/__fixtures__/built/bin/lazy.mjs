import { writeFileSync } from 'node:fs'

const command = process.argv[2]

if (command === 'search') {
  if (process.env.LAZY_MARKER) writeFileSync(process.env.LAZY_MARKER, 'search-loaded')
  const { search } = await import('./search.mjs')
  console.log(search(process.argv[3] ?? 'needle'))
} else {
  console.log('usage: lazy <search|help>')
}
