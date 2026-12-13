import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { runScript } from './fakes.ts'
import { firstDifference } from './expect-requests.ts'

const READS = [
  'GET /repos/o/r/pulls/2',
  'GET /repos/o/r/issues/2/comments',
  'GET /repos/o/r/pulls/2/comments',
  'GET /repos/o/r/pulls/2/files',
]

function entry(request: string, authorized = true): { method: string, path: string, query: string, authorized: boolean, status: number } {
  const [method, path] = request.split(' ') as [string, string]
  return {
    method,
    path,
    query: '',
    authorized,
    status: 200,
  }
}

describe('firstDifference', () => {
  it('finds none when the method and the path of each line are the expected ones, whatever the query', () => {
    expect(firstDifference([...READS, 'POST /repos/o/r/issues/2/comments'].map(request => entry(request)), [...READS, 'POST /repos/o/r/issues/2/comments'])).toBeUndefined()
  })

  it('finds none in an empty log when nothing is expected', () => {
    expect(firstDifference([], [])).toBeUndefined()
  })

  it('names the first line that is another request', () => {
    expect(firstDifference([...READS, 'POST /repos/o/r/pulls/2/reviews'].map(request => entry(request)), [...READS, 'POST /repos/o/r/issues/2/comments']))
      .toBe('request 5: expected "POST /repos/o/r/issues/2/comments", the log holds "POST /repos/o/r/pulls/2/reviews"')
  })

  it('tells a method from another one on the same path', () => {
    expect(firstDifference([
      entry('POST /repos/o/r/issues/2/comments'),
    ], ['PATCH /repos/o/r/issues/2/comments']))
      .toBe('request 1: expected "PATCH /repos/o/r/issues/2/comments", the log holds "POST /repos/o/r/issues/2/comments"')
  })

  it('names the request the log lacks', () => {
    expect(firstDifference(READS.slice(0, 3).map(request => entry(request)), READS))
      .toBe('request 4: expected "GET /repos/o/r/pulls/2/files", and the log has no more')
  })

  it('names the request the log holds and nobody expected, even after the expected ones', () => {
    expect(firstDifference([...READS, 'POST /repos/o/r/pulls/2/reviews'].map(request => entry(request)), READS))
      .toBe('request 5: the log holds "POST /repos/o/r/pulls/2/reviews", which is not expected')
    expect(firstDifference([
      entry('GET /repos/o/r/pulls/2'),
    ], []))
      .toBe('request 1: the log holds "GET /repos/o/r/pulls/2", which is not expected')
  })

  it('names the first line that did not carry the token, even when its request is the expected one', () => {
    expect(firstDifference([
      entry(READS[0]!),
      entry(READS[1]!, false),
    ], READS.slice(0, 2)))
      .toBe('request 2: "GET /repos/o/r/issues/2/comments" did not carry the token')
  })

  it('lets a * in an expected path stand for any one segment, a comment\'s id for one', () => {
    const patch = entry('PATCH /repos/o/r/issues/comments/1001')
    expect(firstDifference([patch], ['PATCH /repos/o/r/issues/comments/*'])).toBeUndefined()
    expect(firstDifference([patch], ['PATCH /repos/o/r/*/comments/1001'])).toBeUndefined()
    expect(firstDifference([patch], ['PATCH /repos/o/r/issues/*'])).toBe('request 1: expected "PATCH /repos/o/r/issues/*", the log holds "PATCH /repos/o/r/issues/comments/1001"')
    expect(firstDifference([
      entry('PATCH /repos/o/r/issues/comments/'),
    ], ['PATCH /repos/o/r/issues/comments/*'])).toStartWith('request 1:')
    expect(firstDifference([
      entry('GET /repos/o/r.x/pulls/2'),
    ], ['GET /repos/o/r.x/pulls/2'])).toBeUndefined()
    expect(firstDifference([
      entry('GET /repos/o/rzx/pulls/2'),
    ], ['GET /repos/o/r.x/pulls/2'])).toStartWith('request 1:')
  })

  it('names the first difference only', () => {
    expect(firstDifference([
      entry('GET /a'),
      entry('GET /b'),
    ], ['GET /x', 'GET /y'])).toStartWith('request 1:')
  })
})

describe('expect-requests.ts as a command', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'expect-requests-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function log(requests: string[]): string {
    const path = join(dir, 'log')
    writeFileSync(path, requests.map(request => `${JSON.stringify(entry(request))}\n`).join(''))
    return path
  }

  it('exits 0 and says nothing when the log is the expected requests', () => {
    const result = runScript('expect-requests.ts', [
      log(READS),
      ...READS,
    ])
    expect(result).toMatchObject({ status: 0, stderr: '' })
  })

  it('exits 0 for an empty log when no request is expected', () => {
    expect(runScript('expect-requests.ts', [
      log([]),
    ]).status).toBe(0)
  })

  it('exits 1 and says the first difference on stderr', () => {
    const result = runScript('expect-requests.ts', [
      log(READS),
      ...READS.slice(0, 3),
      'GET /repos/o/r/pulls/2/commits',
    ])
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('request 4: expected "GET /repos/o/r/pulls/2/commits", the log holds "GET /repos/o/r/pulls/2/files"\n')
  })

  it('exits 2 with its usage when it is given no log', () => {
    const result = runScript('expect-requests.ts', [])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('usage: bun tests/expect-requests.ts <log> <expected...>')
  })
})
