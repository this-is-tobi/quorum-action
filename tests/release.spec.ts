/* eslint-disable no-template-curly-in-string -- these strings are GitHub expressions, as the workflow writes them, not template literals */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'
import { parse } from 'yaml'

function read(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
}

const config = JSON.parse(read('release-please-config.json'))
const manifest = JSON.parse(read('.release-please-manifest.json'))
const cd = parse(read('.github/workflows/cd.yml'))

describe('the release', () => {
  describe('release-please-config.json', () => {
    it('releases the one root package, as docpress-action\'s does', () => {
      expect(config.$schema).toBe('https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json')
      expect(Object.keys(config.packages)).toEqual(['.'])
    })

    it('names the package quorum-action and releases it with the simple type', () => {
      expect(config.packages['.']['package-name']).toBe('quorum-action')
      expect(config.packages['.']['release-type']).toBe('simple')
    })

    it('makes the first release 0.1.0, which the manifest\'s 0.0.0 alone would not (it would be 1.0.0)', () => {
      expect(config.packages['.']['initial-version']).toBe('0.1.0')
    })

    it('tags a release v<version>, with no component in the tag', () => {
      expect(config.packages['.']['include-component-in-tag']).toBe(false)
    })

    it('keeps a breaking change below 1.0.0 a minor bump', () => {
      expect(config.packages['.']['bump-minor-pre-major']).toBe(true)
    })

    it('sets no other key on the package', () => {
      expect(Object.keys(config.packages['.']).sort()).toEqual([
        'bump-minor-pre-major',
        'include-component-in-tag',
        'initial-version',
        'package-name',
        'release-type',
      ])
    })
  })

  describe('.release-please-manifest.json', () => {
    // release-please's pull request rewrites the version at each release, so the test holds the manifest's
    // shape and not a version: 0.0.0 until the first release, then the last one released.
    it('records the one root package, at the version of the last release', () => {
      expect(Object.keys(manifest)).toEqual(['.'])
      expect(manifest['.']).toMatch(/^\d+\.\d+\.\d+$/)
    })
  })

  describe('cd.yml', () => {
    it('is named CD and grants nothing at the top', () => {
      expect(cd.name).toBe('CD')
      expect(cd.permissions).toEqual({})
    })

    it('runs on a push to main and by hand, and on nothing else', () => {
      expect(Object.keys(cd.on)).toEqual(['push', 'workflow_dispatch'])
      expect(cd.on.push.branches).toEqual(['main'])
      expect(cd.on.workflow_dispatch).toBeNull()
    })

    it('lets a change to review.yml release, and a change to the rest of .github not', () => {
      expect(cd.on.push.paths).toEqual(['**', '!.github/**', '.github/workflows/review.yml'])
      expect(cd.on.push['paths-ignore']).toBeUndefined()
    })

    it('has the one release job, which calls the catalogue\'s release-app.yml by its moving major tag', () => {
      expect(Object.keys(cd.jobs)).toEqual(['release'])
      expect(cd.jobs.release.uses).toBe('this-is-tobi/github-workflows/.github/workflows/release-app.yml@v0')
    })

    it('gives the release job the three permissions the catalogue documents, and no other', () => {
      expect(cd.jobs.release.permissions).toEqual({
        contents: 'write',
        issues: 'write',
        'pull-requests': 'write',
      })
    })

    it('moves the v0 and v0.N tags', () => {
      expect(cd.jobs.release.with).toEqual({ TAG_MAJOR_AND_MINOR: true })
    })

    it('passes the owner\'s App credentials, and no other secret', () => {
      expect(cd.jobs.release.secrets).toEqual({
        APP_CLIENT_ID: '${{ secrets.APP_CLIENT_ID }}',
        APP_PRIVATE_KEY: '${{ secrets.APP_PRIVATE_KEY }}',
      })
    })
  })
})
