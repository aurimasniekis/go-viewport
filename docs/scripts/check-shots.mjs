// Fails when a page shows a picture that does not exist in light and dark, when
// one has no description, or when a picture is shown nowhere.
import fs from 'node:fs'
import path from 'node:path'

const docs = path.resolve(import.meta.dirname, '..')
const dir = path.join(docs, 'public', 'screenshots')
const files = new Set(fs.readdirSync(dir))
const shown = new Set()
const bad = []
const use = (file, name) => {
  for (const f of [`${name}-light.png`, `${name}-dark.png`]) {
    shown.add(f)
    if (!files.has(f)) bad.push(`${file}: ${f} is missing; run make screenshots`)
  }
}
for (const file of [...fs.readdirSync(docs).filter((f) => f.endsWith('.md')), '../README.md']) {
  const text = fs.readFileSync(path.join(docs, file), 'utf8')
  for (const [tag] of text.matchAll(/<Shot\b[^>]*>/g)) {
    const name = tag.match(/\bname="([^"]+)"/)?.[1]
    if (!name || !/\balt="[^"]{15,}"/.test(tag)) bad.push(`${file}: ${tag} needs a name and a description in alt`)
    if (name) use(file, name)
  }
  for (const [, name] of text.matchAll(/docs\/public\/screenshots\/([a-z-]+)-(?:light|dark)\.png/g)) use(file, name)
}
for (const f of files) if (!shown.has(f)) bad.push(`${f} is shown nowhere`)
if (bad.length) {
  console.error(bad.join('\n'))
  process.exit(1)
}
console.log(`${files.size} pictures are there and shown`)
