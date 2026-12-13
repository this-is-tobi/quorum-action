import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { YAML } from 'bun'
import { makeSandbox } from './fakes.ts'
import type { RunResult, Sandbox, SandboxOptions } from './fakes.ts'

const WORDS = {
  maxComments: 'max-comments takes a whole number from 1 to 25.',
  backtick: 'The post\'s lines held a backtick, so they are in the step\'s log and not in this summary.',
  notice: 'The SARIF was not uploaded: code scanning on a private repository needs GitHub Code Security. Set code-scanning: true if it has it.',
  summaryArgument: 'summary.sh takes no argument, or notice.',
  codeScanning: 'code-scanning takes auto, true or false.',
}

const TOKEN = 'sentinel-write-token'
const FENCE = '````'
const sandboxes: Sandbox[] = []

/** A sandbox whose quorum prints no brief line, as `quorum post` prints none. */
function sandbox(options: SandboxOptions = {}): Sandbox {
  const made = makeSandbox({
    ...options,
    quorum: { brief: null, ...options.quorum },
  })
  sandboxes.push(made)
  return made
}

afterEach(() => {
  for (const made of sandboxes.splice(0)) {
    made.cleanup()
  }
})

type Env = Record<string, string | undefined>

/** What the action's inputs and the job give `post.sh`: the defaults of the action, with a result. */
const POST_ENV = {
  INPUT_RESULT_ID: '123456',
  INPUT_COMMENTS: 'both',
  INPUT_COMMENT_PROFILES: '',
  INPUT_COMMENT_CONFIDENCE: '',
  INPUT_MAX_COMMENTS: '20',
  INPUT_AUTHOR: 'github-actions[bot]',
  GITHUB_TOKEN: TOKEN,
  QUORUM_GITHUB_API_URL: 'https://api.github.com',
  GH_TOKEN: undefined,
}

function post(sb: Sandbox, env: Env = {}): RunResult {
  return sb.run('post.sh', {
    ...POST_ENV,
    ...env,
  })
}

function summary(sb: Sandbox, env: Env = {}, args: string[] = []): RunResult {
  return sb.run('summary.sh', env, args)
}

const resultFile = (sb: Sandbox): string => join(sb.resultDir, 'quorum-result.json')
const markdownFile = (sb: Sandbox): string => join(sb.resultDir, 'quorum-summary.md')
const sarifFile = (sb: Sandbox): string => join(sb.resultDir, 'quorum.sarif')
const logFile = (sb: Sandbox): string => join(sb.resultDir, 'post.log')

/** The arguments of quorum's one call, after `post`, up to the result or `--no-result`. */
function flags(sb: Sandbox): string[] {
  const calls = sb.calls('quorum')
  expect(calls).toHaveLength(1)
  const [name, ...rest] = calls[0]!
  expect(name).toBe('post')
  const end = rest.findIndex(arg => arg === resultFile(sb) || arg === '--no-result')
  return rest.slice(0, end)
}

describe('post.sh: the flags', () => {
  it('runs quorum post on the result, with the action\'s defaults as flags, and the reports it writes under the result\'s directory', () => {
    const sb = sandbox()
    const result = post(sb)
    expect(result.status).toBe(0)
    expect(sb.calls('quorum')).toEqual([
      [
        'post',
        '--comments=both',
        '--max-comments=20',
        '--author=github-actions[bot]',
        resultFile(sb),
        '--output',
        `markdown=${markdownFile(sb)}`,
        '--output',
        `sarif=${sarifFile(sb)}`,
      ],
    ])
  })

  it('posts with --no-result and no report when there is no result id', () => {
    const sb = sandbox()
    const result = post(sb, { INPUT_RESULT_ID: '' })
    expect(result.status).toBe(0)
    expect(sb.calls('quorum')).toEqual([
      [
        'post',
        '--comments=both',
        '--max-comments=20',
        '--author=github-actions[bot]',
        '--no-result',
      ],
    ])
  })

  it('never hands quorum the result id, which names an artifact and no file', () => {
    const sb = sandbox()
    expect(post(sb, { INPUT_RESULT_ID: '98765' }).status).toBe(0)
    expect(sb.calls('quorum')).toHaveLength(1)
    expect(sb.calls('quorum').flat().some(arg => arg.includes('98765'))).toBe(false)
  })

  it.each([
    [
      'security, style',
      ['--comment-profile=security', '--comment-profile=style'],
    ],
    [
      'security,style',
      ['--comment-profile=security', '--comment-profile=style'],
    ],
    [
      ' security ,, style ,',
      ['--comment-profile=security', '--comment-profile=style'],
    ],
    [
      'security',
      ['--comment-profile=security'],
    ],
    [',', []],
    ['  ', []],
    ['', []],
  ])('gives the comment-profiles %j as one repeated flag per value', (value, expected) => {
    const sb = sandbox()
    expect(post(sb, { INPUT_COMMENT_PROFILES: value }).status).toBe(0)
    expect(flags(sb)).toEqual([
      '--comments=both',
      ...expected,
      '--max-comments=20',
      '--author=github-actions[bot]',
    ])
  })

  it.each([
    [
      'high, medium',
      ['--comment-confidence=high', '--comment-confidence=medium'],
    ],
    [
      'high',
      ['--comment-confidence=high'],
    ],
    ['', []],
  ])('gives the comment-confidence %j as one repeated flag per value', (value, expected) => {
    const sb = sandbox()
    expect(post(sb, { INPUT_COMMENT_CONFIDENCE: value }).status).toBe(0)
    expect(flags(sb)).toEqual([
      '--comments=both',
      ...expected,
      '--max-comments=20',
      '--author=github-actions[bot]',
    ])
  })

  it('puts profiles before confidences, in the order of the inputs', () => {
    const sb = sandbox()
    post(sb, { INPUT_COMMENT_PROFILES: 'b,a', INPUT_COMMENT_CONFIDENCE: 'low,high' })
    expect(flags(sb)).toEqual([
      '--comments=both',
      '--comment-profile=b',
      '--comment-profile=a',
      '--comment-confidence=low',
      '--comment-confidence=high',
      '--max-comments=20',
      '--author=github-actions[bot]',
    ])
  })

  it.each([
    [
      '--comments',
      'INPUT_COMMENTS',
      '--output=sarif=x',
      '--comments=--output=sarif=x',
    ],
    [
      '--comment-profile',
      'INPUT_COMMENT_PROFILES',
      '--no-result',
      '--comment-profile=--no-result',
    ],
    [
      '--comment-confidence',
      'INPUT_COMMENT_CONFIDENCE',
      '--dry-run',
      '--comment-confidence=--dry-run',
    ],
    [
      '--author',
      'INPUT_AUTHOR',
      '--no-result',
      '--author=--no-result',
    ],
  ])('keeps a value for %s that looks like a flag the value of its flag, for quorum to refuse', (_flag, variable, value, expected) => {
    const sb = sandbox()
    post(sb, { [variable]: value })
    expect(sb.calls('quorum')[0]).toContain(expected)
    expect(sb.calls('quorum')[0]).not.toContain(value)
  })

  it('leaves comments and author out when their inputs are empty, for quorum\'s defaults', () => {
    const sb = sandbox()
    post(sb, { INPUT_COMMENTS: '', INPUT_AUTHOR: '' })
    expect(flags(sb)).toEqual(['--max-comments=20'])
  })

  it.each(['both', 'summary', 'lines'])('gives comments %s as it is', (value) => {
    const sb = sandbox()
    post(sb, { INPUT_COMMENTS: value })
    expect(flags(sb)).toContain(`--comments=${value}`)
  })

  it('gives an App\'s login as the author', () => {
    const sb = sandbox()
    post(sb, { INPUT_AUTHOR: 'quorum-review[bot]' })
    expect(flags(sb)).toContain('--author=quorum-review[bot]')
  })
})

describe('post.sh: max-comments', () => {
  it.each([
    '1',
    '9',
    '10',
    '15',
    '20',
    '25',
  ])('passes max-comments %s on', (value) => {
    const sb = sandbox()
    const result = post(sb, { INPUT_MAX_COMMENTS: value })
    expect(result.status).toBe(0)
    expect(flags(sb)).toContain(`--max-comments=${value}`)
  })

  it.each([
    '26',
    '30',
    '50',
    '100',
    '0',
    '00',
    '020',
    '-1',
    '+5',
    '1.5',
    '1e1',
    'abc',
    '20 comments',
    ' 20',
    '20 ',
    '20\n',
    '20\n21',
    '',
    '--max-comments=1',
  ])('refuses max-comments %j, with its words, and runs no quorum', (value) => {
    const sb = sandbox()
    const result = post(sb, { INPUT_MAX_COMMENTS: value })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe(`::error::${WORDS.maxComments}\n`)
    expect(sb.quorumCall()).toBeNull()
    expect(sb.githubOutput()).toBe('')
  })

  it('refuses max-comments when the input is not set at all', () => {
    const sb = sandbox()
    const result = post(sb, { INPUT_MAX_COMMENTS: undefined })
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`::error::${WORDS.maxComments}\n`)
    expect(sb.quorumCall()).toBeNull()
  })
})

describe('post.sh: what it runs', () => {
  it('gives quorum the token and the API URL by its environment, and no argument holds either', () => {
    const sb = sandbox()
    post(sb, { QUORUM_GITHUB_API_URL: 'http://127.0.0.1:4010' })
    const call = sb.quorumCall()!
    expect(call.env.GITHUB_TOKEN).toBe(TOKEN)
    expect(call.env.QUORUM_GITHUB_API_URL).toBe('http://127.0.0.1:4010')
    expect(sb.calls('quorum').flat().join('\n')).not.toContain(TOKEN)
    expect(sb.calls('quorum').flat().join('\n')).not.toContain('4010')
  })

  it('does not hand quorum the job\'s own GH_TOKEN, which only the install step has', () => {
    const sb = sandbox()
    post(sb, { GH_TOKEN: undefined })
    expect(Object.keys(sb.quorumCall()!.env)).not.toContain('GH_TOKEN')
  })

  it.each([0, 2, 3, 130])('ends with quorum\'s exit code %i, through the tee', (code) => {
    const sb = sandbox({
      quorum: {
        exit: code,
        lines: ['posted on fedcba0: the summary updated'],
      },
    })
    const result = post(sb)
    expect(result.status).toBe(code)
    expect(readFileSync(logFile(sb), 'utf8')).toBe('posted on fedcba0: the summary updated\n')
  })

  it('is not quorum itself: it stays the step\'s process, so that it can write what quorum left', () => {
    const sb = sandbox()
    const result = post(sb)
    expect(sb.quorumCall()!.pid).not.toBe(result.pid)
  })

  it('shows quorum\'s lines, of both streams, in the step\'s log, and keeps them in post.log', () => {
    const sb = sandbox({
      quorum: {
        stdout: ['a line of stdout'],
        lines: ['posted on fedcba0: 1 on its file', 'a second line'],
      },
    })
    const result = post(sb)
    const lines = 'a line of stdout\nposted on fedcba0: 1 on its file\na second line\n'
    expect(result.stdout).toBe(lines)
    expect(result.stderr).toBe('')
    expect(readFileSync(logFile(sb), 'utf8')).toBe(lines)
  })

  it('appends to post.log: a second post of the job adds its lines to the first\'s', () => {
    const sb = sandbox({
      quorum: {
        lines: ['posted on fedcba0: the summary created'],
      },
    })
    post(sb)
    post(sb)
    expect(readFileSync(logFile(sb), 'utf8')).toBe('posted on fedcba0: the summary created\nposted on fedcba0: the summary created\n')
  })

  it('writes post.log for a refusal too, where the lines are the refusal\'s', () => {
    const sb = sandbox({
      quorum: {
        exit: 2,
        markdown: null,
        sarif: null,
        lines: ['quorum post holds no model key: move it to the review job.'],
      },
    })
    const result = post(sb)
    expect(result.status).toBe(2)
    expect(readFileSync(logFile(sb), 'utf8')).toBe('quorum post holds no model key: move it to the review job.\n')
  })

  it('creates the result directory itself', () => {
    const sb = sandbox()
    expect(existsSync(sb.resultDir)).toBe(false)
    expect(post(sb).status).toBe(0)
    expect(existsSync(sb.resultDir)).toBe(true)
  })

  it.each([
    'RUNNER_TEMP',
    'GITHUB_OUTPUT',
  ])('refuses to run without %s', (name) => {
    const sb = sandbox()
    const result = post(sb, { [name]: '' })
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`::error::${name} is not set: post.sh runs in a GitHub Actions step.\n`)
    expect(sb.quorumCall()).toBeNull()
  })
})

describe('post.sh: the sarif output', () => {
  it('says true when quorum wrote a SARIF', () => {
    const sb = sandbox()
    post(sb)
    expect(sb.githubOutput()).toBe('sarif=true\n')
    expect(readFileSync(sarifFile(sb), 'utf8')).toBe('{"version":"2.1.0"}\n')
    expect(readFileSync(markdownFile(sb), 'utf8')).toBe('# the summary\n')
  })

  it('says false when quorum wrote none', () => {
    const sb = sandbox({
      quorum: { sarif: null },
    })
    post(sb)
    expect(sb.githubOutput()).toBe('sarif=false\n')
  })

  it('says false for --no-result, which writes no report', () => {
    const sb = sandbox()
    post(sb, { INPUT_RESULT_ID: '' })
    expect(sb.githubOutput()).toBe('sarif=false\n')
  })

  it('removes the reports of an earlier post first, so a post that writes none leaves none', () => {
    const sb = sandbox({
      quorum: { sarif: null, markdown: null },
    })
    mkdirSync(sb.resultDir, { recursive: true })
    writeFileSync(sarifFile(sb), '{"stale":true}\n')
    writeFileSync(markdownFile(sb), 'stale\n')
    post(sb)
    expect(existsSync(sarifFile(sb))).toBe(false)
    expect(existsSync(markdownFile(sb))).toBe(false)
    expect(sb.githubOutput()).toBe('sarif=false\n')
  })

  it('keeps the downloaded result, which it does not remove', () => {
    const sb = sandbox()
    mkdirSync(sb.resultDir, { recursive: true })
    writeFileSync(resultFile(sb), '{"downloaded":true}\n')
    expect(post(sb).status).toBe(0)
    expect(readFileSync(resultFile(sb), 'utf8')).toBe('{"downloaded":true}\n')
  })

  it('says what it wrote even when quorum failed, and still ends with its exit code', () => {
    const sb = sandbox({
      quorum: { exit: 3 },
    })
    expect(post(sb).status).toBe(3)
    expect(sb.githubOutput()).toBe('sarif=true\n')
  })
})

describe('summary.sh', () => {
  /** What the post step left: its lines, the Markdown report and the SARIF, each when given. */
  function left(sb: Sandbox, files: { log?: string, markdown?: string }): void {
    mkdirSync(sb.resultDir, { recursive: true })
    if (files.log !== undefined) {
      writeFileSync(logFile(sb), files.log)
    }
    if (files.markdown !== undefined) {
      writeFileSync(markdownFile(sb), files.markdown)
    }
  }

  const LINE = 'posted on fedcba0: the summary updated, 3 line comments in a review, 1 on its file, 2 already posted, 1 in the summary alone'

  it('appends the lines in a four-backtick text fence, then the Markdown report', () => {
    const sb = sandbox()
    left(sb, { log: `${LINE}\nsecond line\n`, markdown: '<!-- quorum:summary:v1 -->\n## quorum\n\nA finding.\n' })
    const result = summary(sb)
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe('')
    expect(sb.stepSummary()).toBe([
      '',
      `${FENCE}text`,
      LINE,
      'second line',
      FENCE,
      '',
      '<!-- quorum:summary:v1 -->',
      '## quorum',
      '',
      'A finding.',
      '',
    ].join('\n'))
  })

  it('appends the lines alone when there is no Markdown report, a refusal\'s for one', () => {
    const sb = sandbox()
    left(sb, { log: 'quorum post holds no model key: move it to the review job.\n' })
    expect(summary(sb).status).toBe(0)
    expect(sb.stepSummary()).toBe(`\n${FENCE}text\nquorum post holds no model key: move it to the review job.\n${FENCE}\n`)
  })

  it('appends the Markdown report alone when there are no lines', () => {
    const sb = sandbox()
    left(sb, { markdown: '## quorum\n' })
    expect(summary(sb).status).toBe(0)
    expect(sb.stepSummary()).toBe('\n## quorum\n')
  })

  it('ends each part with a line feed, though its file has none', () => {
    const sb = sandbox()
    left(sb, { log: LINE, markdown: '## quorum' })
    summary(sb)
    expect(sb.stepSummary()).toBe(`\n${FENCE}text\n${LINE}\n${FENCE}\n\n## quorum\n`)
  })

  it.each([
    ['no file', {}],
    [
      'empty files',
      { log: '', markdown: '' },
    ],
  ])('writes nothing for %s', (_name, files) => {
    const sb = sandbox()
    left(sb, files)
    expect(summary(sb).status).toBe(0)
    expect(sb.stepSummary()).toBe('')
  })

  it('writes nothing, and fails nothing, when the result directory is not even there', () => {
    const sb = sandbox()
    const result = summary(sb)
    expect(result.status).toBe(0)
    expect(sb.stepSummary()).toBe('')
  })

  it('does not fence lines that hold a backtick: they stay in the step\'s log, and the fence cannot be closed from inside', () => {
    const sb = sandbox()
    left(sb, { log: `${LINE}\n${FENCE}\n# a heading\n`, markdown: '## quorum\n' })
    expect(summary(sb).status).toBe(0)
    expect(sb.stepSummary()).toBe(`\n${WORDS.backtick}\n\n## quorum\n`)
    expect(sb.stepSummary()).not.toContain('a heading')
  })

  it('does not fence lines that hold one backtick', () => {
    const sb = sandbox()
    left(sb, { log: 'a `code` span\n' })
    summary(sb)
    expect(sb.stepSummary()).toBe(`\n${WORDS.backtick}\n`)
  })

  it('appends the notice for a private repository, in the summary and as a notice', () => {
    const sb = sandbox()
    const result = summary(sb, {}, ['notice'])
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(`::notice::${WORDS.notice}\n`)
    expect(result.stderr).toBe('')
    expect(sb.stepSummary()).toBe(`\n${WORDS.notice}\n`)
  })

  it('needs no result directory for the notice', () => {
    const sb = sandbox()
    expect(summary(sb, { RUNNER_TEMP: '' }, ['notice']).status).toBe(0)
  })

  it.each([
    ['nothing', 'RUNNER_TEMP', []],
    ['nothing', 'GITHUB_STEP_SUMMARY', []],
    [
      'the notice',
      'GITHUB_STEP_SUMMARY',
      ['notice'],
    ],
  ])('refuses to run for %s without %s', (_what, name, args) => {
    const sb = sandbox()
    const result = summary(sb, { [name]: '' }, args)
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`::error::${name} is not set: summary.sh runs in a GitHub Actions step.\n`)
    expect(sb.stepSummary()).toBe('')
  })

  it.each([
    [
      ['Notice'],
    ],
    [
      ['notices'],
    ],
    [
      [''],
    ],
    [
      ['notice', 'notice'],
    ],
    [
      ['--help'],
    ],
  ])('refuses the arguments %j', (args) => {
    const sb = sandbox()
    const result = summary(sb, {}, args)
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`::error::${WORDS.summaryArgument}\n`)
    expect(sb.stepSummary()).toBe('')
  })
})

describe('the post job\'s check of code-scanning', () => {
  /** What GitHub gives `check-job.sh post` for a pull request of this repository. */
  const JOB_ENV = {
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_REPOSITORY: 'example/project',
    HEAD_REPOSITORY: 'example/project',
    GH_TOKEN: undefined,
  }

  it.each([
    'auto',
    'true',
    'false',
  ])('lets code-scanning %s through, for the steps after it', (value) => {
    const sb = sandbox()
    const result = sb.run('check-job.sh', { ...JOB_ENV, INPUT_CODE_SCANNING: value }, ['post'])
    expect(result.status).toBe(0)
    expect(sb.githubOutput()).toBe('skip=false\n')
    expect(sb.stepSummary()).toBe('### quorum-action: post\n\n')
  })

  it.each([
    'True',
    'always',
    'yes',
    '',
  ])('refuses code-scanning %j, with its words, before anything is installed or posted', (value) => {
    const sb = sandbox()
    const result = sb.run('check-job.sh', { ...JOB_ENV, INPUT_CODE_SCANNING: value }, ['post'])
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`::error::${WORDS.codeScanning}\n`)
    expect(sb.githubOutput()).toBe('')
    expect(sb.stepSummary()).toBe(`### quorum-action: post\n\n${WORDS.codeScanning}\n`)
    expect(sb.quorumCall()).toBeNull()
  })

  it('says that nothing was posted, not that nothing was reviewed, for another event', () => {
    const sb = sandbox()
    const result = sb.run('check-job.sh', { ...JOB_ENV, GITHUB_EVENT_NAME: 'push', INPUT_CODE_SCANNING: 'auto' }, ['post'])
    expect(result.status).toBe(0)
    expect(sb.githubOutput()).toBe('skip=true\n')
    expect(result.stdout).toBe('::notice::quorum-action reviews pull requests; this run\'s event is push, so nothing was posted.\n')
  })
})

describe('the token', () => {
  /** Every file the scripts of the job wrote, and what they printed: the job's summary, its outputs, its PATH, the result directory. */
  function everything(sb: Sandbox, results: RunResult[]): string[] {
    const files = readdirSync(sb.runnerTemp, { recursive: true, encoding: 'utf8' })
      .map(name => join(sb.runnerTemp, name))
      .filter(path => statSync(path).isFile())
    return [
      sb.githubOutput(),
      sb.stepSummary(),
      sb.githubPath(),
      ...files.map(path => readFileSync(path, 'utf8')),
      ...results.flatMap(result => [result.stdout, result.stderr]),
    ]
  }

  it.each([
    [
      'posts',
      { exit: 0 },
      'the summary updated',
    ],
    [
      'is refused',
      { exit: 2 },
      'the result is of another commit than this pull request\'s head',
    ],
    [
      'is refused by GitHub',
      { exit: 3 },
      'http 403',
    ],
  ])('is in no file of the job and no output of its scripts, when the post %s', (_what, quorum, line) => {
    const sb = sandbox({
      quorum: {
        ...quorum,
        lines: [line],
      },
    })
    const results = [
      sb.run('check-job.sh', {
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_REPOSITORY: 'example/project',
        HEAD_REPOSITORY: 'example/project',
        INPUT_CODE_SCANNING: 'auto',
        GITHUB_TOKEN: TOKEN,
      }, ['post']),
      sb.run('install.sh', { GITHUB_TOKEN: TOKEN }),
      post(sb),
      summary(sb, { GITHUB_TOKEN: TOKEN }),
      summary(sb, { GITHUB_TOKEN: TOKEN }, ['notice']),
    ]
    expect(results[2]!.status).toBe(quorum.exit)
    expect(sb.quorumCall()!.env.GITHUB_TOKEN).toBe(TOKEN)
    expect(readFileSync(logFile(sb), 'utf8')).toBe(`${line}\n`)
    for (const text of everything(sb, results)) {
      expect(text).not.toContain(TOKEN)
      expect(text).not.toContain('sentinel-write')
    }
  })

  it('is in no file when the post has no result either', () => {
    const sb = sandbox()
    const results = [
      post(sb, { INPUT_RESULT_ID: '' }),
      summary(sb, { GITHUB_TOKEN: TOKEN }),
    ]
    expect(results.map(result => result.status)).toEqual([0, 0])
    expect(sb.quorumCall()!.env.GITHUB_TOKEN).toBe(TOKEN)
    for (const text of everything(sb, results)) {
      expect(text).not.toContain(TOKEN)
    }
  })
})

describe('the steps in a row', () => {
  it('write one summary: the heading, the install line, the lines and the Markdown, and the notice for a private repository', () => {
    const sb = sandbox({
      quorum: {
        lines: ['posted on fedcba0: the summary updated, 0 line comments in a review, 0 on its file, 0 already posted, 0 in the summary alone'],
        markdown: '## quorum\n\nNothing was kept.\n',
      },
    })
    const env = {
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_REPOSITORY: 'example/project',
      HEAD_REPOSITORY: 'example/project',
      INPUT_CODE_SCANNING: 'auto',
      GH_TOKEN: undefined,
    }
    expect(sb.run('check-job.sh', env, ['post']).status).toBe(0)
    expect(sb.run('install.sh').status).toBe(0)
    expect(post(sb).status).toBe(0)
    expect(summary(sb).status).toBe(0)
    expect(summary(sb, {}, ['notice']).status).toBe(0)
    expect(sb.stepSummary()).toBe([
      '### quorum-action: post',
      '',
      'quorum 0.21.0, linux-x64, its SHA-256 the Action\'s pin',
      '',
      `${FENCE}text`,
      'posted on fedcba0: the summary updated, 0 line comments in a review, 0 on its file, 0 already posted, 0 in the summary alone',
      FENCE,
      '',
      '## quorum',
      '',
      'Nothing was kept.',
      '',
      WORDS.notice,
      '',
    ].join('\n'))
    expect(sb.githubOutput()).toBe([
      'skip=false',
      'quorum-version=0.21.0',
      'target=linux-x64',
      'sarif=true',
      '',
    ].join('\n'))
  })
})

describe('post/action.yml', () => {
  const text = readFileSync(new URL('../post/action.yml', import.meta.url), 'utf8')
  const action = YAML.parse(text)
  const expression = (body: string): string => `\${{ ${body} }}`
  const steps: Array<Record<string, any>> = action.runs.steps
  const step = (id: string): Record<string, any> => steps.find(candidate => candidate.id === id)!
  const SCRIPT_CALL = /^"\$GITHUB_ACTION_PATH\/\.\.\/scripts\/(check-job|install|post|summary)\.sh"( post| notice)?$/
  const SKIPPED = 'steps.check.outputs.skip != \'true\''
  const SARIF = 'steps.post.outputs.sarif == \'true\''
  const PUBLIC = 'github.event.repository.private == false'
  const PRIVATE = 'github.event.repository.private == true'

  it('is a composite action, named for what it does', () => {
    expect(action.name).toBe('quorum-action post')
    expect(action.runs.using).toBe('composite')
    expect(action.branding).toEqual({ icon: 'check-circle', color: 'purple' })
  })

  it('takes the design\'s inputs, kebab-case, with Decision 17\'s defaults and the cap of check 4: 20 comments', () => {
    const defaults = Object.fromEntries(Object.entries<Record<string, any>>(action.inputs).map(([name, input]) => [name, input.default]))
    expect(defaults).toEqual({
      'result-id': '',
      comments: 'both',
      'comment-profiles': '',
      'comment-confidence': '',
      'max-comments': '20',
      'code-scanning': 'auto',
      'github-token': expression('github.token'),
      author: 'github-actions[bot]',
      'api-url': expression('github.api_url'),
      'quorum-version': '',
    })
    for (const input of Object.values<Record<string, any>>(action.inputs)) {
      expect(input.required).toBe(false)
      expect(typeof input.description).toBe('string')
    }
  })

  it('says in max-comments\'s description what the cap is, and the default', () => {
    const description: string = action.inputs['max-comments'].description
    expect(description).toContain('1 to 25')
    expect(description).toContain('20 by default')
  })

  it('gives no output: what the post says is in its summary', () => {
    expect(action.outputs).toBeUndefined()
  })

  it('has the seven steps, in order', () => {
    expect(steps.map(candidate => candidate.id)).toEqual([
      'check',
      'download',
      'install',
      'post',
      'summary',
      'upload',
      'notice',
    ])
  })

  it('makes every run one call of a script, with no expression in it', () => {
    const runs = steps.filter(candidate => candidate.run !== undefined)
    expect(runs).toHaveLength(5)
    for (const candidate of runs) {
      expect(candidate.shell).toBe('bash')
      expect(candidate.run).toMatch(SCRIPT_CALL)
      expect(candidate.run).not.toContain('${{')
    }
    expect(steps.map(candidate => candidate.run)).toEqual([
      '"$GITHUB_ACTION_PATH/../scripts/check-job.sh" post',
      undefined,
      '"$GITHUB_ACTION_PATH/../scripts/install.sh"',
      '"$GITHUB_ACTION_PATH/../scripts/post.sh"',
      '"$GITHUB_ACTION_PATH/../scripts/summary.sh"',
      undefined,
      '"$GITHUB_ACTION_PATH/../scripts/summary.sh" notice',
    ])
  })

  it('checks the job first, with the event, the repositories and code-scanning it judges', () => {
    expect(step('check').if).toBeUndefined()
    expect(step('check').env).toEqual({
      HEAD_REPOSITORY: expression('github.event.pull_request.head.repo.full_name'),
      INPUT_CODE_SCANNING: expression('inputs.code-scanning'),
    })
  })

  it('downloads the result by its id, when there is one and the check did not skip, with a digest that must match', () => {
    const download = step('download')
    expect(download.if).toBe(expression(`${SKIPPED} && inputs.result-id != ''`))
    expect(download.uses).toBe('actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333')
    expect(download.with).toEqual({
      'artifact-ids': expression('inputs.result-id'),
      path: `${expression('runner.temp')}/quorum-action`,
      'digest-mismatch': 'error',
    })
  })

  it('installs and posts only when the check did not skip', () => {
    expect(step('install').if).toBe(expression(SKIPPED))
    expect(step('post').if).toBe(expression(SKIPPED))
  })

  it('gives the install step the version and the job\'s token, as the review\'s', () => {
    expect(step('install').env).toEqual({
      INPUT_QUORUM_VERSION: expression('inputs.quorum-version'),
      GH_TOKEN: expression('github.token'),
    })
  })

  it('gives the post step its inputs by INPUT_ variables, the token and the API URL by their own', () => {
    expect(step('post').env).toEqual({
      INPUT_RESULT_ID: expression('inputs.result-id'),
      INPUT_COMMENTS: expression('inputs.comments'),
      INPUT_COMMENT_PROFILES: expression('inputs.comment-profiles'),
      INPUT_COMMENT_CONFIDENCE: expression('inputs.comment-confidence'),
      INPUT_MAX_COMMENTS: expression('inputs.max-comments'),
      INPUT_AUTHOR: expression('inputs.author'),
      GITHUB_TOKEN: expression('inputs.github-token'),
      QUORUM_GITHUB_API_URL: expression('inputs.api-url'),
    })
  })

  it('names the write token in the post step alone, and holds no model key', () => {
    const lines = text.split('\n').filter(line => line.includes('inputs.github-token'))
    expect(lines.map(line => line.trim())).toEqual([`GITHUB_TOKEN: ${expression('inputs.github-token')}`])
    for (const id of [
      'check',
      'download',
      'install',
      'summary',
      'upload',
      'notice',
    ]) {
      expect(JSON.stringify(step(id))).not.toContain('github-token')
      expect(JSON.stringify(step(id))).not.toContain('GITHUB_TOKEN')
    }
    expect(text.match(/GITHUB_TOKEN/g)).toHaveLength(1)
    expect(text.toLowerCase()).not.toContain('api-key')
    expect(text).not.toContain('QUORUM_RESEARCH')
    expect(text).not.toContain('QUORUM_VOTER')
  })

  it('shows the post\'s lines whatever happened to it, but not after a cancel or a skip', () => {
    expect(step('summary').if).toBe(expression(`!cancelled() && ${SKIPPED}`))
    expect(step('summary').env).toBeUndefined()
  })

  it('uploads the SARIF when one was written and code-scanning is true, or auto on a public repository', () => {
    const upload = step('upload')
    expect(upload.if).toBe(expression(`${SARIF} && (inputs.code-scanning == 'true' || (inputs.code-scanning == 'auto' && ${PUBLIC}))`))
    expect(upload.uses).toBe('github/codeql-action/upload-sarif@819595899d1cfe1cc8699600736abce75d59edb3')
    expect(upload.with).toEqual({
      sarif_file: `${expression('runner.temp')}/quorum-action/quorum.sarif`,
      category: 'quorum',
      ref: `refs/pull/${expression('github.event.pull_request.number')}/head`,
      sha: expression('github.event.pull_request.head.sha'),
    })
  })

  it('gives a notice when code-scanning is auto on a private repository, with a SARIF that was not uploaded', () => {
    expect(step('notice').if).toBe(expression(`${SARIF} && inputs.code-scanning == 'auto' && ${PRIVATE}`))
    expect(step('notice').env).toBeUndefined()
  })

  it('pins every third-party action by commit, with its tag in a comment', () => {
    const uses = text.split('\n').filter(line => /^\s*(?:-\s+)?uses:/.test(line)).map(line => line.trim())
    expect(uses).toEqual([
      'uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2',
      'uses: github/codeql-action/upload-sarif@819595899d1cfe1cc8699600736abce75d59edb3 # v4.39.6',
    ])
  })

  it('ends with the post step\'s conclusion: no step goes on after an error', () => {
    expect(text).not.toContain('continue-on-error')
    expect(JSON.stringify(steps)).not.toContain('continue-on-error')
  })
})

describe('the post scripts', () => {
  const SCRIPTS = ['post.sh', 'summary.sh']

  it.each(SCRIPTS)('%s starts with the strict mode', (name) => {
    const text = readFileSync(new URL(`../scripts/${name}`, import.meta.url), 'utf8')
    expect(text.startsWith('#!/usr/bin/env bash\n')).toBe(true)
    expect(text).toContain('\nset -euo pipefail\n')
  })

  it('runs quorum as post.sh\'s child, through tee, with no exec: a cancelled post is killed and a re-run finishes it', () => {
    const text = readFileSync(new URL('../scripts/post.sh', import.meta.url), 'utf8')
    const code = text.split('\n').filter(line => !line.startsWith('#')).join('\n')
    expect(code).not.toMatch(/\bexec\b/)
    expect(code).toMatch(/\bquorum "\$\{args\[@\]\}" 2>&1 \| tee -a "\$result_dir\/post\.log"/)
  })
})
