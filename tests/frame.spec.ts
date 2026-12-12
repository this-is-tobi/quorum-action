import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

describe('the repository frame', () => {
  it('is private, so nothing publishes it', () => {
    expect(manifest.private).toBe(true)
  })

  it('has no runtime dependency, so the action installs nothing to run', () => {
    expect(manifest.dependencies).toBeUndefined()
  })
})
