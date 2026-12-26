import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

test.each([
  'empty-message',
  'group-at-message',
  'group-at-message-media',
  'group-at-message-quote',
])('keeps scene credentials synthetic in %s', (name) => {
  const fixture = readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')
  const tokens = Array.from(fixture.matchAll(/auth_token=([^"\\\s]+)/g), match => match[1])
  expect(tokens).toEqual(['0'.repeat(32)])
})
