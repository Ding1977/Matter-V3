import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('./page.html', import.meta.url), 'utf8')
const heading = /<h1>(.*?)<\/h1>/.exec(html)?.[1] ?? ''
const button = /<button>(.*?)<\/button>/.exec(html)?.[1] ?? ''
console.log(`heading: ${heading}`)
console.log(`button: ${button}`)
