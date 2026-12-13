/**
 * A GitHub API for the Action's own CI: `bun tests/fake-github.ts --event <path> --state open|closed --port-file <path>
 * --log <path>` listens on 127.0.0.1, on a port the system picks, and writes that port to the port file once it listens. It
 * serves the routes `quorum post` calls (the plan's Decision 10) for the one pull request the event file names, which has one
 * file and no comment at first, and answers 404 to any other route:
 *
 * - `GET /repos/{repo}/pulls/{n}`, `/issues/{n}/comments`, `/pulls/{n}/comments` and `/pulls/{n}/files`, which are read;
 * - `POST /repos/{repo}/pulls/{n}/reviews`, `POST /repos/{repo}/pulls/{n}/comments`, `POST /repos/{repo}/issues/{n}/comments`
 *   and `PATCH /repos/{repo}/issues/comments/{id}`, which write: what they create is kept, and the reads give it back, as
 *   GitHub does, so that a second post finds the first one's summary comment and updates it.
 *
 * Every request must carry `authorization: Bearer test-token`, else it is answered 401. Each request is appended to the log
 * as one JSON line: its method, its path and query, whether its token was the right one, its body when it has one, and the
 * status it was answered; `tests/expect-requests.ts` reads the log back. The log is written before the reply is sent.
 */
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

export const TOKEN = 'test-token'
/** The login the fake says wrote everything it kept: the one `quorum post` posts as by default. */
export const AUTHOR = 'github-actions[bot]'

const USAGE_TEXT = 'usage: bun tests/fake-github.ts --event <path> --state open|closed --port-file <path> --log <path>'
const FILE = {
  filename: 'README.md',
  status: 'modified',
  patch: '@@ -1 +1 @@\n-before\n+after',
}

export interface FakeGithubOptions {
  /** The `pull_request` event file of the run, whose pull request the fake serves. */
  event: string
  state: 'open' | 'closed'
  /** The file each request is appended to. */
  log: string
}

export interface LoggedRequest {
  method: string
  path: string
  query: string
  authorized: boolean
  body?: unknown
  status: number
}

interface Comment {
  id: number
  user: { login: string }
  body: string
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

function notFound(): Response {
  return json({ message: 'Not Found' }, 404)
}

/** The three fields of the event the routes are built from. */
function readEvent(path: string): { repository: string, number: number, head: string } {
  const { pull_request: pull } = JSON.parse(readFileSync(path, 'utf8')) as { pull_request?: { number?: unknown, head?: { sha?: unknown }, base?: { repo?: { full_name?: unknown } } } }
  const repository = pull?.base?.repo?.full_name
  const head = pull?.head?.sha
  if (typeof repository !== 'string' || typeof head !== 'string' || typeof pull?.number !== 'number') {
    throw new TypeError('the event file holds no pull request with a number, a head commit and a base repository')
  }
  return { repository, number: pull.number, head }
}

/** The server, on 127.0.0.1 and a port the system picks. */
export function serve(options: FakeGithubOptions): ReturnType<typeof Bun.serve> {
  const { repository, number, head } = readEvent(options.event)
  // The log exists, empty, from the start, so that a run that sends nothing leaves an empty one to read.
  writeFileSync(options.log, '')
  const pullPath = `/repos/${repository}/pulls/${number}`
  const issuesPath = `/repos/${repository}/issues/${number}`
  const commentPath = `/repos/${repository}/issues/comments/`
  const issueComments: Comment[] = []
  const reviewComments: Comment[] = []
  let lastId = 1000
  const created = (list: Comment[], body: unknown): Comment => {
    const text = (body as { body?: unknown } | null)?.body
    const comment = {
      id: ++lastId,
      user: { login: AUTHOR },
      body: typeof text === 'string'
        ? text
        : '',
    }
    list.push(comment)
    return comment
  }

  function route(method: string, path: string, body: unknown): Response {
    if (method === 'GET') {
      if (path === pullPath) {
        return json({
          number,
          state: options.state,
          head: { sha: head },
        })
      }
      if (path === `${issuesPath}/comments`) return json(issueComments)
      if (path === `${pullPath}/comments`) return json(reviewComments)
      if (path === `${pullPath}/files`) return json([FILE])
      return notFound()
    }
    if (method === 'POST') {
      if (path === `${issuesPath}/comments`) return json(created(issueComments, body), 201)
      if (path === `${pullPath}/comments`) return json(created(reviewComments, body), 201)
      if (path === `${pullPath}/reviews`) {
        const sent = (body as { comments?: unknown } | null)?.comments
        const comments = Array.isArray(sent)
          ? sent
          : []
        for (const comment of comments) created(reviewComments, comment)
        return json({
          id: ++lastId,
          user: { login: AUTHOR },
        })
      }
      return notFound()
    }
    if (method === 'PATCH') {
      const id = path.startsWith(commentPath)
        ? path.slice(commentPath.length)
        : undefined
      const comment = issueComments.find(candidate => String(candidate.id) === id)
      const text = (body as { body?: unknown } | null)?.body
      if (comment === undefined || typeof text !== 'string') return notFound()
      comment.body = text
      return json(comment)
    }
    return notFound()
  }

  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const authorized = request.headers.get('authorization') === `Bearer ${TOKEN}`
      const text = await request.text()
      let body: unknown
      try {
        body = text === ''
          ? undefined
          : JSON.parse(text)
      } catch {
        body = text
      }
      const response = authorized
        ? route(request.method, url.pathname, body)
        : json({ message: 'Bad credentials' }, 401)
      const entry: LoggedRequest = {
        method: request.method,
        path: url.pathname,
        query: url.search.replace(/^\?/, ''),
        authorized,
        ...body === undefined
          ? {}
          : { body },
        status: response.status,
      }
      appendFileSync(options.log, `${JSON.stringify(entry)}\n`)
      return response
    },
  })
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      event: { type: 'string' },
      state: { type: 'string' },
      'port-file': { type: 'string' },
      log: { type: 'string' },
    },
    strict: true,
  })
  const { event, state, log, 'port-file': portFile } = values
  if (event === undefined || log === undefined || portFile === undefined || (state !== 'open' && state !== 'closed')) {
    process.stderr.write(`${USAGE_TEXT}\n`)
    process.exit(2)
  }
  const server = serve({ event, state, log })
  // Renamed into place, so that a reader that polls for the file never sees half a port.
  writeFileSync(`${portFile}.tmp`, `${server.port}\n`)
  renameSync(`${portFile}.tmp`, portFile)
}
