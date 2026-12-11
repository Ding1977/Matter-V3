import { isMain } from './lib/cli.ts'
import { runReadmeGate } from './lib/package-gates.ts'
import { h2Sections, h4Headings } from './lib/readme.ts'

const GATE = 'verify-package-readme-model-experience'
const MODEL = 'Model Experience'
const LIMITATIONS = 'Known Limitations and Deferred Work'
const FIELDS = ['What the model sees', 'Token effect', 'KV Cache effect']

/** Validate the Model Experience section and its order. */
export function checkModelExperience(file: string, text: string): string[] {
  const sections = h2Sections(text)
  const titles = sections.map(section => section.title)
  const tail = titles.slice(-2)
  if (tail[0] !== MODEL || tail[1] !== LIMITATIONS) {
    return [`${file}: final H2 sections must be "## ${MODEL}" then "## ${LIMITATIONS}"`]
  }
  const section = sections.find(item => item.title === MODEL)
  const fields = h4Headings(section?.body ?? '')
  if (fields.join('|') !== FIELDS.join('|')) {
    return [`${file}: Model Experience H4 sections must be ${FIELDS.map(field => `"#### ${field}"`).join(', ')}`]
  }
  return []
}

/** Run the gate. */
export function run(): never {
  return runReadmeGate(GATE, checkModelExperience)
}

if (isMain(import.meta.url)) run()
