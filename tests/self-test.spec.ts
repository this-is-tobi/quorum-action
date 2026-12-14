import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'bun:test'
import { HEAD_SHA, which } from './fakes.ts'
import type { RunResult } from './fakes.ts'

const SCRIPT = fileURLToPath(new URL('./self-test.sh', import.meta.url))
const REPOSITORY = 'this-is-tobi/quorum-action'
const PULL = '4'
const BOT = 'github-actions[bot]'
const SHORT = HEAD_SHA.slice(0, 7)
const MARKER = '<!-- quorum:summary:v1 -->'

const PULL_PATH = `repos/${REPOSITORY}/pulls/${PULL}`
const COMMENTS_PATH = `repos/${REPOSITORY}/issues/${PULL}/comments`
const REVIEWS_PATH = `repos/${REPOSITORY}/pulls/${PULL}/reviews`

const WORDS = {
  count: (n: number) => `self-test: ${n} summary comments of ${BOT} on this pull request, where 1 is expected\n`,
  head: `self-test: the summary comment does not name ${SHORT}\n`,
  review: `self-test: ${BOT} posted a review on a pull request with no finding\n`,
  replaced: 'self-test: the second post replaced the summary comment instead of editing it\n',
  notUpdated: 'self-test: the second post did not say the summary updated\n',
  moved: `self-test: the pull request has moved past ${SHORT}, so this run checks nothing\n`,
}

/** The last `posted on` line of a first post, then of a second, in `quorum post`'s words and its order of the four counts. */
const COUNTS = '0 line comments in a review, 0 already posted, 0 on its file, 0 in the summary alone'
const POSTED = `posted on ${SHORT}: the summary posted, ${COUNTS}`
const UPDATED = `posted on ${SHORT}: the summary updated, ${COUNTS}`

interface Comment { id: number, user: { login: string }, body: string }
interface Review { id: number, user: { login: string }, state: string }

interface Fixture {
  /** The head the fake API gives the pull request; the run's own by default. */
  head?: string
  comments: Comment[]
  reviews: Review[]
}

/** The status block of the summary, in the words and the order of the counts that quorum writes. */
function statusBlock(short = SHORT, counts = '0 line comments in a review, 0 already posted on this pull request, 0 on its file, 0 in this summary alone'): string {
  return `Posted for \`${short}\`: ${counts}.`
}

function summaryBody(status = statusBlock()): string {
  return `${MARKER}\n### quorum review\n\n**exit 0, pass:** nothing kept\n\n---\n<sub>${status}</sub>`
}

function summary(id: number, body = summaryBody(), login = BOT): Comment {
  return {
    id,
    user: { login },
    body,
  }
}

/** Comments that are no summary of the bot: a person's, a finding's, and a quote of the marker that is not on the first line. */
const COMMENTS: Comment[] = [
  {
    id: 101,
    user: { login: 'tobi' },
    body: 'The README reads well.',
  },
  {
    id: 102,
    user: { login: BOT },
    body: '<!-- quorum:finding:v1 0123abcd -->\nA finding.',
  },
  {
    id: 103,
    user: { login: BOT },
    body: `As the bot wrote:\n${MARKER}`,
  },
]

/** Reviews of other logins, which no count of the bot's reviews takes. */
const REVIEWS: Review[] = [
  {
    id: 201,
    user: { login: 'tobi' },
    state: 'APPROVED',
  },
  {
    id: 202,
    user: { login: 'copilot-pull-request-reviewer[bot]' },
    state: 'COMMENTED',
  },
  {
    id: 203,
    user: { login: 'tobi' },
    state: 'COMMENTED',
  },
]

/** A list in pages of two, and never in fewer than two: a count of each page, and not of the list, fails a test. */
function paged<T>(items: T[]): T[][] {
  const pages: T[][] = []
  for (let from = 0; from < items.length; from += 2) {
    pages.push(items.slice(from, from + 2))
  }
  if (pages.length < 2) {
    throw new Error('a fixture list must fill two pages at least')
  }
  return pages
}

/**
 * A gh that answers `gh api <path> [--paginate] [--jq <filter>]` from the fixture file, as gh does: one page unless
 * `--paginate` asks for all of them, and the filter run on each page alone, so that `--jq length` prints one number for each page.
 * It answers 502 on the path that FAKE_FAIL names.
 */
const FAKE_GH = String.raw`#!/bin/sh
{ printf 'gh'; for arg in "$@"; do printf '\t%s' "$arg"; done; printf '\n'; } >> "$FAKE_EVENTS"
[ -n "$GH_TOKEN" ] || { echo 'gh: To use GitHub CLI in automation, set the GH_TOKEN environment variable.' >&2; exit 4; }
[ "$1" = api ] || { echo 'fake gh: only api is answered' >&2; exit 2; }
path=$2
shift 2
[ "$path" != "$FAKE_FAIL" ] || { echo 'gh: Bad Gateway (HTTP 502)' >&2; exit 1; }
paginate=false
filter=.
while [ "$#" -gt 0 ]; do
  case "$1" in
    --paginate) paginate=true ;;
    --jq) filter=$2; shift ;;
    *) echo "fake gh: unknown flag $1" >&2; exit 2 ;;
  esac
  shift
done
pages() {
  last=$(jq ".$1 | length" "$FAKE_FIXTURE")
  [ "$paginate" = true ] || last=$((last > 0 ? 1 : 0))
  page=0
  while [ "$page" -lt "$last" ]; do
    jq -c ".$1[$page]" "$FAKE_FIXTURE" | jq -r "$filter"
    page=$((page + 1))
  done
}
case "$path" in
  ${PULL_PATH}) jq -c .pull "$FAKE_FIXTURE" | jq -r "$filter" ;;
  ${COMMENTS_PATH}) pages comments ;;
  ${REVIEWS_PATH}) pages reviews ;;
  repos/${REPOSITORY}/issues/comments/*)
    jq -c --arg path "$path" '.comments[][] | select((.id | tostring) == ($path | split("/") | last))' "$FAKE_FIXTURE" | jq -r "$filter" ;;
  *) echo "gh: Not Found (HTTP 404): $path" >&2; exit 1 ;;
esac
`

/** A sleep that waits for nothing and records its argument, in the log of the gh calls. */
const FAKE_SLEEP = `#!/bin/sh
printf 'sleep\\t%s\\n' "$*" >> "$FAKE_EVENTS"
`

/** The tools the script uses that the sandbox leaves real; gh and sleep are fakes. */
const REAL_TOOLS = [
  'jq',
  'wc',
  'tr',
  'grep',
  'tail',
]

interface Sandbox {
  runnerTemp: string
  /** Replaces what the fake API serves. */
  serve: (fixture: Fixture) => void
  /** Writes `$RUNNER_TEMP/quorum-action/post.log`. */
  postLog: (lines: string[]) => void
  run: (mode: string[], env?: Record<string, string | undefined>) => RunResult
  /** Each call of gh and of sleep, in order: the tool's name, then its arguments. */
  events: () => string[][]
  /** The gh calls alone. */
  ghCalls: () => string[][]
  /** The id the script recorded, or `null`. */
  recorded: () => string | null
}

const sandboxes: string[] = []

function sandbox(): Sandbox {
  const dir = mkdtempSync(join(tmpdir(), 'quorum-action-self-test-'))
  sandboxes.push(dir)
  const bin = join(dir, 'bin')
  const runnerTemp = join(dir, 'runner-temp')
  const fixture = join(dir, 'fixture.json')
  const events = join(dir, 'events')
  mkdirSync(bin)
  mkdirSync(join(runnerTemp, 'quorum-action'), { recursive: true })
  writeFileSync(events, '')
  writeFileSync(join(bin, 'gh'), FAKE_GH, { mode: 0o755 })
  writeFileSync(join(bin, 'sleep'), FAKE_SLEEP, { mode: 0o755 })
  for (const tool of REAL_TOOLS) {
    symlinkSync(which(tool), join(bin, tool))
  }
  const env = {
    PATH: bin,
    GH_TOKEN: 'test-token',
    REPOSITORY,
    PULL,
    HEAD: HEAD_SHA,
    RUNNER_TEMP: runnerTemp,
    FAKE_FIXTURE: fixture,
    FAKE_EVENTS: events,
  }
  const read = (): string[][] => readFileSync(events, 'utf8').split('\n').filter(Boolean).map(line => line.split('\t'))
  return {
    runnerTemp,
    serve(served) {
      writeFileSync(fixture, JSON.stringify({
        pull: {
          head: { sha: served.head ?? HEAD_SHA },
        },
        comments: paged(served.comments),
        reviews: paged(served.reviews),
      }))
    },
    postLog(lines) {
      writeFileSync(join(runnerTemp, 'quorum-action', 'post.log'), `${lines.join('\n')}\n`)
    },
    run(mode, extra = {}) {
      const result = spawnSync(which('bash'), [SCRIPT, ...mode], {
        env: Object.fromEntries(Object.entries({
          ...env,
          ...extra,
        }).filter(([, value]) => value !== undefined)) as Record<string, string>,
        encoding: 'utf8',
      })
      return {
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        pid: result.pid,
      }
    },
    events: read,
    ghCalls: () => read().filter(([tool]) => tool === 'gh'),
    recorded() {
      const file = join(runnerTemp, 'self-test.id')
      return existsSync(file)
        ? readFileSync(file, 'utf8')
        : null
    },
  }
}

afterEach(() => {
  for (const dir of sandboxes.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function expectSilentSuccess(result: RunResult): void {
  expect(result).toMatchObject({ status: 0, stdout: '', stderr: '' })
}

function expectFailure(result: RunResult, words: string): void {
  expect(result).toMatchObject({ status: 1, stdout: '', stderr: words })
}

/** A sandbox that served a summary, then ran `first` on it, as the job does after the first post. */
function afterFirst(id = 7): Sandbox {
  const sb = sandbox()
  sb.serve({
    comments: [
      ...COMMENTS,
      summary(id),
    ],
    reviews: REVIEWS,
  })
  expectSilentSuccess(sb.run(['first']))
  return sb
}

describe('self-test.sh first', () => {
  it('passes on one summary of the bot that names the head, with no review of the bot, and records its id', () => {
    const sb = sandbox()
    sb.serve({
      comments: [
        ...COMMENTS,
        summary(7),
      ],
      reviews: REVIEWS,
    })
    expectSilentSuccess(sb.run(['first']))
    expect(sb.recorded()).toBe('7\n')
  })

  it('reads the head first, every list in all its pages with the token, the summary by its id, and waits 1 s between calls', () => {
    const sb = sandbox()
    sb.serve({
      comments: [
        ...COMMENTS,
        summary(7),
      ],
      reviews: REVIEWS,
    })
    expectSilentSuccess(sb.run(['first']))
    const calls = sb.ghCalls()
    expect(calls.map(([, , path]) => path)).toEqual([
      PULL_PATH,
      COMMENTS_PATH,
      `repos/${REPOSITORY}/issues/comments/7`,
      REVIEWS_PATH,
    ])
    expect(calls[1]).toContain('--paginate')
    expect(calls[3]).toContain('--paginate')
    const events = sb.events().map(([tool, ...rest]) => (tool === 'sleep'
      ? `sleep ${rest.join(' ')}`
      : 'gh'))
    expect(events).toEqual([
      'sleep 1',
      'gh',
      'sleep 1',
      'gh',
      'sleep 1',
      'gh',
      'sleep 1',
      'gh',
    ])
  })

  it.each([
    'first',
    'again',
  ])('passes with its line, and reads no comment and records nothing, when the pull request has moved past the head (%s)', (mode) => {
    const sb = sandbox()
    sb.serve({
      head: 'a'.repeat(40),
      comments: [
        ...COMMENTS,
        summary(7),
      ],
      reviews: REVIEWS,
    })
    const result = sb.run([mode])
    expect(result).toMatchObject({ status: 0, stdout: WORDS.moved, stderr: '' })
    expect(sb.ghCalls().map(([, , path]) => path)).toEqual([PULL_PATH])
    expect(sb.recorded()).toBeNull()
  })

  it('fails on no summary, however the other comments page', () => {
    const sb = sandbox()
    sb.serve({ comments: COMMENTS, reviews: REVIEWS })
    expectFailure(sb.run(['first']), WORDS.count(0))
    expect(sb.recorded()).toBeNull()
  })

  it('fails on two summaries, whichever pages they are on', () => {
    const sb = sandbox()
    sb.serve({
      comments: [
        summary(7),
        ...COMMENTS,
        summary(8),
      ],
      reviews: REVIEWS,
    })
    expectFailure(sb.run(['first']), WORDS.count(2))
  })

  it('does not count the summary of another login, and finds the bot\'s beside it', () => {
    const sb = sandbox()
    sb.serve({
      comments: [
        ...COMMENTS,
        summary(6, summaryBody(), 'mallory'),
        summary(7),
      ],
      reviews: REVIEWS,
    })
    expectSilentSuccess(sb.run(['first']))
    expect(sb.recorded()).toBe('7\n')
  })

  it('fails on a summary of another login alone', () => {
    const sb = sandbox()
    sb.serve({
      comments: [
        ...COMMENTS,
        summary(6, summaryBody(), 'mallory'),
      ],
      reviews: REVIEWS,
    })
    expectFailure(sb.run(['first']), WORDS.count(0))
  })

  it('fails on a summary that names another head', () => {
    const sb = sandbox()
    sb.serve({
      comments: [
        ...COMMENTS,
        summary(7, summaryBody(statusBlock('abcdef0'))),
      ],
      reviews: REVIEWS,
    })
    expectFailure(sb.run(['first']), WORDS.head)
    expect(sb.recorded()).toBeNull()
  })

  it('fails on a status block that counts in another order than the one quorum writes', () => {
    const sb = sandbox()
    const counts = '0 already posted on this pull request, 0 line comments in a review, 0 on its file, 0 in this summary alone'
    sb.serve({
      comments: [
        ...COMMENTS,
        summary(7, summaryBody(statusBlock(SHORT, counts))),
      ],
      reviews: REVIEWS,
    })
    expectFailure(sb.run(['first']), WORDS.head)
  })

  it('fails on a review of the bot, whichever page it is on', () => {
    const sb = sandbox()
    sb.serve({
      comments: [
        ...COMMENTS,
        summary(7),
      ],
      reviews: [
        ...REVIEWS,
        {
          id: 204,
          user: { login: BOT },
          state: 'COMMENTED',
        },
      ],
    })
    expectFailure(sb.run(['first']), WORDS.review)
    expect(sb.recorded()).toBeNull()
  })
})

describe('self-test.sh again', () => {
  it('passes on the same summary, edited in place, when the last `posted on` line says the summary updated', () => {
    const sb = afterFirst()
    sb.postLog([
      'installed quorum',
      POSTED,
      'a line between',
      UPDATED,
      '0 other summary comment of github-actions[bot] left as they are',
    ])
    expectSilentSuccess(sb.run(['again']))
  })

  it('fails on a summary of another id, which the second post made instead of editing', () => {
    const sb = afterFirst(7)
    sb.serve({
      comments: [
        ...COMMENTS,
        summary(9),
      ],
      reviews: REVIEWS,
    })
    sb.postLog([POSTED, UPDATED])
    expectFailure(sb.run(['again']), WORDS.replaced)
  })

  it('fails on a count that is not one, as the first does', () => {
    const sb = afterFirst()
    sb.serve({
      comments: [
        summary(7),
        ...COMMENTS,
        summary(9),
      ],
      reviews: REVIEWS,
    })
    sb.postLog([POSTED, UPDATED])
    expectFailure(sb.run(['again']), WORDS.count(2))
  })

  it.each([
    [
      'the summary posted',
      [UPDATED, POSTED],
    ],
    [
      'no `posted on` line at all',
      ['installed quorum'],
    ],
    [
      'the update of another commit',
      [
        POSTED,
        UPDATED.replace(SHORT, 'abcdef0'),
      ],
    ],
    [
      'a line comment counted',
      [
        POSTED,
        UPDATED.replace('0 line comments', '1 line comment'),
      ],
    ],
    [
      'the counts in another order',
      [POSTED, `posted on ${SHORT}: the summary updated, 0 already posted, 0 line comments in a review, 0 on its file, 0 in the summary alone`],
    ],
  ])('fails when the last `posted on` line of the log has %s', (_name, lines) => {
    const sb = afterFirst()
    sb.postLog(lines)
    expectFailure(sb.run(['again']), WORDS.notUpdated)
  })

  it('fails on a post log that does not exist', () => {
    const sb = afterFirst()
    expectFailure(sb.run(['again']), WORDS.notUpdated)
  })
})

describe('self-test.sh: a call of the API that fails', () => {
  const BAD_GATEWAY = 'gh: Bad Gateway (HTTP 502)\n'

  /** A failed call ends the run with its status and its words alone: nothing is read as an empty list, and nothing passes. */
  function expectEndedByTheCall(result: RunResult): void {
    expect(result).toMatchObject({ status: 1, stdout: '', stderr: BAD_GATEWAY })
  }

  it.each([
    [
      'the pull request',
      PULL_PATH,
    ],
    [
      'the comments',
      COMMENTS_PATH,
    ],
    [
      'the summary comment',
      `repos/${REPOSITORY}/issues/comments/7`,
    ],
    [
      'the reviews',
      REVIEWS_PATH,
    ],
  ])('ends first, with no id recorded, when gh fails on %s', (_name, path) => {
    const sb = sandbox()
    sb.serve({
      comments: [
        ...COMMENTS,
        summary(7),
      ],
      reviews: REVIEWS,
    })
    expectEndedByTheCall(sb.run(['first'], { FAKE_FAIL: path }))
    expect(sb.recorded()).toBeNull()
  })

  it.each([
    [
      'the pull request',
      PULL_PATH,
    ],
    [
      'the comments',
      COMMENTS_PATH,
    ],
  ])('ends again when gh fails on %s', (_name, path) => {
    const sb = afterFirst()
    sb.postLog([POSTED, UPDATED])
    expectEndedByTheCall(sb.run(['again'], { FAKE_FAIL: path }))
  })

  it('ends again, with the shell\'s words, when no id was recorded, and never says the summary was replaced', () => {
    const sb = sandbox()
    sb.serve({
      comments: [
        ...COMMENTS,
        summary(7),
      ],
      reviews: REVIEWS,
    })
    sb.postLog([POSTED, UPDATED])
    const result = sb.run(['again'])
    expect(result.status).not.toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('self-test.id')
    expect(result.stderr).not.toContain('self-test:')
  })
})

describe('self-test.sh: its arguments and its environment', () => {
  it.each([
    [[]],
    [
      ['second'],
    ],
    [
      ['first', 'again'],
    ],
  ])('takes first or again, and nothing else (%j)', (mode) => {
    const sb = sandbox()
    expectFailure(sb.run(mode), 'self-test: usage: self-test.sh first|again\n')
    expect(sb.ghCalls()).toEqual([])
  })

  it.each([
    'GH_TOKEN',
    'REPOSITORY',
    'PULL',
    'HEAD',
    'RUNNER_TEMP',
  ])('names %s when it is not set, before any call', (name) => {
    const sb = sandbox()
    expectFailure(sb.run(['first'], { [name]: undefined }), `self-test: ${name} is not set: self-test.sh runs in a GitHub Actions step.\n`)
    expect(sb.ghCalls()).toEqual([])
  })
})
