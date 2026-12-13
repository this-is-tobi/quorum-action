import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { runScript, startFake } from './fakes.ts'
import { AUTHOR, serve, TOKEN } from './fake-github.ts'
import type { LoggedRequest } from './fake-github.ts'

const REPOSITORY = 'example/project'
const HEAD = '4b1d0c3e5f7a9b2c4d6e8f0a1b3c5d7e9f102a3b'
const PULL = `/repos/${REPOSITORY}/pulls/7`
const ISSUE = `/repos/${REPOSITORY}/issues/7`

let dir: string
let server: ReturnType<typeof serve> | undefined

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fake-github-'))
})

afterEach(() => {
  server?.stop(true)
  server = undefined
  rmSync(dir, { recursive: true, force: true })
})

/** An event file as GitHub writes a `pull_request` run's, trimmed to the fields the fake reads and the ones beside them. */
function eventFile(): string {
  const path = join(dir, 'event.json')
  writeFileSync(path, JSON.stringify({
    action: 'synchronize',
    number: 7,
    pull_request: {
      number: 7,
      head: {
        sha: HEAD,
        repo: { full_name: REPOSITORY },
      },
      base: {
        repo: { full_name: REPOSITORY },
      },
    },
    repository: { full_name: REPOSITORY },
  }))
  return path
}

function start(state: 'open' | 'closed' = 'open'): string {
  server = serve({
    event: eventFile(),
    state,
    log: join(dir, 'log'),
  })
  return `http://127.0.0.1:${server.port}`
}

function send(base: string, method: string, path: string, body?: unknown, token: string | null = TOKEN): Promise<Response> {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      ...token === null
        ? {}
        : { authorization: `Bearer ${token}` },
      accept: 'application/vnd.github+json',
    },
    ...body === undefined
      ? {}
      : {
          body: JSON.stringify(body),
        },
  })
}

function logged(): LoggedRequest[] {
  return readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as LoggedRequest)
}

describe('the fake GitHub', () => {
  it('serves the event\'s pull request: its state and its head', async () => {
    const base = start()
    const response = await send(base, 'GET', PULL)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      number: 7,
      state: 'open',
      head: { sha: HEAD },
    })
  })

  it('serves the pull request as closed when it is started closed', async () => {
    const base = start('closed')
    expect(((await (await send(base, 'GET', PULL)).json()) as { state: string }).state).toBe('closed')
  })

  it('has one file and no comment at start', async () => {
    const base = start()
    const files = await (await send(base, 'GET', `${PULL}/files?per_page=100`)).json() as { filename: string, status: string, patch: string }[]
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({ filename: 'README.md', status: 'modified' })
    expect(files[0]!.patch).toStartWith('@@ ')
    expect(await (await send(base, 'GET', `${ISSUE}/comments`)).json()).toEqual([])
    expect(await (await send(base, 'GET', `${PULL}/comments`)).json()).toEqual([])
  })

  it('keeps a summary comment it was sent, gives it back, and updates it in place', async () => {
    const base = start()
    const first = await send(base, 'POST', `${ISSUE}/comments`, { body: 'first' })
    expect(first.status).toBe(201)
    const { id, user } = await first.json() as { id: number, user: { login: string } }
    expect(user.login).toBe(AUTHOR)
    expect(await (await send(base, 'GET', `${ISSUE}/comments`)).json()).toEqual([
      {
        id,
        user: { login: AUTHOR },
        body: 'first',
      },
    ])

    const patched = await send(base, 'PATCH', `/repos/${REPOSITORY}/issues/comments/${id}`, { body: 'second' })
    expect(patched.status).toBe(200)
    expect(await (await send(base, 'GET', `${ISSUE}/comments`)).json()).toEqual([
      {
        id,
        user: { login: AUTHOR },
        body: 'second',
      },
    ])
  })

  it('takes a review, a review comment and a file comment, and keeps their comments as review comments', async () => {
    const base = start()
    const review = await send(base, 'POST', `${PULL}/reviews`, {
      commit_id: HEAD,
      event: 'COMMENT',
      body: 'review',
      comments: [
        {
          path: 'README.md',
          line: 1,
          side: 'RIGHT',
          body: 'in review',
        },
      ],
    })
    expect(review.status).toBe(200)
    expect(await review.json()).toMatchObject({
      id: expect.any(Number),
      user: { login: AUTHOR },
    })
    expect((await send(base, 'POST', `${PULL}/comments`, {
      commit_id: HEAD,
      path: 'README.md',
      line: 1,
      side: 'RIGHT',
      body: 'alone',
    })).status).toBe(201)
    expect((await send(base, 'POST', `${PULL}/comments`, {
      commit_id: HEAD,
      path: 'README.md',
      subject_type: 'file',
      body: 'on the file',
    })).status).toBe(201)
    const comments = await (await send(base, 'GET', `${PULL}/comments`)).json() as { body: string }[]
    expect(comments.map(({ body }) => body)).toEqual(['in review', 'alone', 'on the file'])
  })

  it('answers 404 to a route of another pull request or repository, an unknown route, and an update of an unknown comment', async () => {
    const base = start()
    for (const [method, path, body] of [
      ['GET', `/repos/${REPOSITORY}/pulls/8`],
      ['GET', `/repos/other/project/pulls/7`],
      ['GET', `${PULL}/commits`],
      ['POST', `${PULL}/merge`, {}],
      [
        'PATCH',
        `/repos/${REPOSITORY}/issues/comments/1`,
        { body: 'x' },
      ],
      ['DELETE', PULL],
    ] as const) {
      expect((await send(base, method, path, body)).status, `${method} ${path}`).toBe(404)
    }
  })

  it('answers 401 to a request without the token or with another one, whatever the route', async () => {
    const base = start()
    expect((await send(base, 'GET', PULL, undefined, null)).status).toBe(401)
    expect((await send(base, 'GET', PULL, undefined, 'another-token')).status).toBe(401)
    expect((await send(base, 'GET', '/nowhere', undefined, null)).status).toBe(401)
    expect((await send(base, 'POST', `${ISSUE}/comments`, { body: 'x' }, 'another-token')).status).toBe(401)
    expect(await (await send(base, 'GET', `${ISSUE}/comments`)).json()).toEqual([])
  })

  it('logs every request as one JSON line: method, path, query, token, body and status, the 401s too', async () => {
    const base = start()
    await send(base, 'GET', PULL)
    await send(base, 'GET', `${ISSUE}/comments?per_page=100`)
    await send(base, 'POST', `${ISSUE}/comments`, { body: 'hello' })
    await send(base, 'GET', PULL, undefined, 'wrong')
    await send(base, 'GET', '/nowhere')
    expect(logged()).toEqual([
      {
        method: 'GET',
        path: PULL,
        query: '',
        authorized: true,
        status: 200,
      },
      {
        method: 'GET',
        path: `${ISSUE}/comments`,
        query: 'per_page=100',
        authorized: true,
        status: 200,
      },
      {
        method: 'POST',
        path: `${ISSUE}/comments`,
        query: '',
        authorized: true,
        body: { body: 'hello' },
        status: 201,
      },
      {
        method: 'GET',
        path: PULL,
        query: '',
        authorized: false,
        status: 401,
      },
      {
        method: 'GET',
        path: '/nowhere',
        query: '',
        authorized: true,
        status: 404,
      },
    ])
    expect(readFileSync(join(dir, 'log'), 'utf8')).not.toContain(TOKEN)
  })

  it('starts with an empty log, whatever the file held', () => {
    writeFileSync(join(dir, 'log'), 'old\n')
    start()
    expect(readFileSync(join(dir, 'log'), 'utf8')).toBe('')
  })

  it('refuses an event file that names no pull request', () => {
    const path = join(dir, 'push.json')
    writeFileSync(path, JSON.stringify({ ref: 'refs/heads/main' }))
    expect(() => serve({
      event: path,
      state: 'open',
      log: join(dir, 'log'),
    })).toThrow('no pull request')
  })

  describe('as a command', () => {
    it('listens on 127.0.0.1 on a port of its own, writes the port, and serves what it logs', async () => {
      const portFile = join(dir, 'port')
      const log = join(dir, 'command-log')
      const running = await startFake('fake-github.ts', [
        '--event',
        eventFile(),
        '--state',
        'closed',
        '--log',
        log,
      ], portFile)
      try {
        expect(running.port).toBeGreaterThan(0)
        const response = await send(`http://127.0.0.1:${running.port}`, 'GET', PULL)
        expect(((await response.json()) as { state: string }).state).toBe('closed')
      } finally {
        await running.stop()
      }
      expect(readFileSync(log, 'utf8')).toContain(`"path":"${PULL}"`)
    })

    it('refuses to start with a missing option or a state that is neither open nor closed', () => {
      const event = eventFile()
      for (const args of [
        [],
        [
          '--event',
          event,
          '--state',
          'open',
          '--port-file',
          join(dir, 'port'),
        ],
        [
          '--event',
          event,
          '--state',
          'merged',
          '--port-file',
          join(dir, 'port'),
          '--log',
          join(dir, 'log'),
        ],
        [
          '--state',
          'open',
          '--port-file',
          join(dir, 'port'),
          '--log',
          join(dir, 'log'),
        ],
      ]) {
        const result = runScript('fake-github.ts', args)
        expect(result.status, args.join(' ')).toBe(2)
        expect(result.stderr).toContain('usage: bun tests/fake-github.ts')
      }
    })
  })
})
