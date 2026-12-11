/** One level-2 section. */
export interface Section {
  title: string
  body: string
}

/** Split a Markdown document into level-2 sections. */
export function h2Sections(text: string): Section[] {
  const sections: Section[] = []
  let current: Section | null = null
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      if (current !== null) sections.push(current)
      current = { title: line.slice(3).trim(), body: '' }
      continue
    }
    if (current !== null) current.body += `${line}\n`
  }
  if (current !== null) sections.push(current)
  return sections
}

/** Level-4 headings inside one section body. */
export function h4Headings(body: string): string[] {
  return body.split(/\r?\n/).filter(line => line.startsWith('#### ')).map(line => line.slice(5).trim())
}

/** Whether a section contains at least one Markdown bullet. */
export function hasBullet(body: string): boolean {
  return /^\s*- /m.test(body)
}
