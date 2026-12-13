import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { YAML } from 'bun'
import { BASE_SHA, HEAD_SHA, makeSandbox } from './fakes.ts'
import type { RunResult, Sandbox, SandboxOptions } from './fakes.ts'

const WORDS = {
  target: 'quorum-action does not run on pull_request_target, which gives a fork\'s code this repository\'s secrets.',
  event: (name: string, done = 'reviewed') => `quorum-action reviews pull requests; this run's event is ${name}, so nothing was ${done}.`,
  fork: 'quorum-action does not review a fork\'s pull request.',
  head: 'The review job must check out the base commit, github.event.pull_request.base.sha, and never the pull request\'s head.',
  noKey: 'No model key is set, so quorum did not review this pull request. Set the QUORUM_API_KEY secret, or keyless: true for a provider that needs none.',
  onNoKey: 'on-no-key takes skip or fail.',
  scanning: 'code-scanning takes auto, true or false.',
  timeout: 'timeout-minutes takes a whole number of minutes.',
  config: 'config must be a path relative to the repository\'s root, with no .. in it.',
  configChars: 'config takes letters, digits, dots, dashes, underscores and slashes only.',
  commits: 'BASE and HEAD must be the pull request\'s commits, each 40 to 64 hexadecimal digits.',
}

const KEY = 'sentinel-research-key'
const VOTER_KEY = 'sentinel-voter-key'
const sandboxes: Sandbox[] = []

function sandbox(options: SandboxOptions = {}): Sandbox {
  const made = makeSandbox(options)
  sandboxes.push(made)
  return made
}

afterEach(() => {
  for (const made of sandboxes.splice(0)) {
    made.cleanup()
  }
})

/** What GitHub gives `check-job.sh` for a pull request of this repository, a key set. */
const JOB_ENV = {
  GITHUB_EVENT_NAME: 'pull_request',
  GITHUB_REPOSITORY: 'example/project',
  HEAD_REPOSITORY: 'example/project',
  BASE_SHA,
  INPUT_API_KEY_SET: 'true',
  INPUT_PRESET: '',
  INPUT_KEYLESS: 'false',
  INPUT_ON_NO_KEY: 'skip',
  INPUT_CODE_SCANNING: 'auto',
  GH_TOKEN: undefined,
}

/** What the action's inputs and the event give `review.sh`: every input empty, the defaults of the others. */
const REVIEW_ENV = {
  INPUT_PRESET: '',
  INPUT_BASE_URL: '',
  INPUT_MODEL: '',
  INPUT_CONTEXT_TOKENS: '',
  INPUT_VOTER_PRESET: '',
  INPUT_VOTER_BASE_URL: '',
  INPUT_VOTER_MODEL: '',
  INPUT_VOTER_CONTEXT_TOKENS: '',
  INPUT_CONFIG: '',
  INPUT_PROFILES: '',
  INPUT_KEYLESS: 'false',
  INPUT_TIMEOUT_MINUTES: '45',
  BASE: BASE_SHA,
  HEAD: HEAD_SHA,
  QUORUM_RESEARCH_API_KEY: KEY,
  QUORUM_VOTER_API_KEY: '',
  GH_TOKEN: undefined,
}

type Env = Record<string, string | undefined>

function check(sb: Sandbox, mode: string, env: Env = {}): RunResult {
  return sb.run('check-job.sh', {
    ...JOB_ENV,
    ...env,
  }, [mode])
}

function review(sb: Sandbox, env: Env = {}): RunResult {
  return sb.run('review.sh', {
    ...REVIEW_ENV,
    ...env,
  })
}

function heading(mode: string): string {
  return `### quorum-action: ${mode}\n\n`
}

function expectSkip(sb: Sandbox, result: RunResult, words: string, mode = 'review'): void {
  expect(result.status).toBe(0)
  expect(result.stdout).toBe(`::notice::${words}\n`)
  expect(result.stderr).toBe('')
  expect(sb.githubOutput()).toBe(mode === 'review'
    ? 'skip=true\noutcome=skipped\n'
    : 'skip=true\n')
  expect(sb.stepSummary()).toBe(`${heading(mode)}${words}\n`)
}

function expectRefusal(sb: Sandbox, result: RunResult, words: string, mode = 'review'): void {
  expect(result.status).toBe(1)
  expect(result.stdout).toBe('')
  expect(result.stderr).toBe(`::error::${words}\n`)
  expect(sb.githubOutput()).toBe('')
  expect(sb.stepSummary()).toBe(`${heading(mode)}${words}\n`)
}

function expectPass(sb: Sandbox, result: RunResult, mode = 'review'): void {
  expect(result.status).toBe(0)
  expect(result.stdout).toBe('')
  expect(result.stderr).toBe('')
  expect(sb.githubOutput()).toBe('skip=false\n')
  expect(sb.stepSummary()).toBe(heading(mode))
}

describe('check-job.sh review: the event', () => {
  it('lets a pull request of this repository through, with the heading in the summary', () => {
    const sb = sandbox()
    const result = check(sb, 'review')
    expectPass(sb, result)
    expect(sb.calls('git')).toEqual([
      [
        '-C',
        sb.workspace,
        'rev-parse',
        'HEAD',
      ],
    ])
  })

  it('fails on pull_request_target, with its words', () => {
    const sb = sandbox()
    expectRefusal(sb, check(sb, 'review', { GITHUB_EVENT_NAME: 'pull_request_target' }), WORDS.target)
    expect(sb.calls('git')).toEqual([])
  })

  it.each([
    'push',
    'workflow_dispatch',
    'schedule',
    'issue_comment',
  ])('skips %s, with its name', (name) => {
    const sb = sandbox()
    expectSkip(sb, check(sb, 'review', { GITHUB_EVENT_NAME: name }), WORDS.event(name))
    expect(sb.calls('git')).toEqual([])
  })

  it.each([
    'Push!',
    'PUSH',
    'pull-request',
    'push request',
    '$(id)',
    'push\n::error::injected',
  ])('skips the event %j as one GitHub does not name, with no word of it', (name) => {
    const sb = sandbox()
    const result = check(sb, 'review', { GITHUB_EVENT_NAME: name })
    expectSkip(sb, result, WORDS.event('not one GitHub names'))
  })

  it('fails when the event is not set', () => {
    const sb = sandbox()
    const result = check(sb, 'review', { GITHUB_EVENT_NAME: '' })
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('::error::GITHUB_EVENT_NAME is not set: check-job.sh runs in a GitHub Actions step.\n')
    expect(sb.githubOutput()).toBe('')
  })
})

describe('check-job.sh review: the fork', () => {
  it.each([
    ['another repository', 'someone/project'],
    ['no repository, a deleted fork', ''],
    ['the same name in another case', 'Example/Project'],
  ])('skips a pull request from %s', (_name, repository) => {
    const sb = sandbox()
    const result = check(sb, 'review', { HEAD_REPOSITORY: repository })
    expectSkip(sb, result, WORDS.fork)
    expect(sb.calls('git')).toEqual([])
  })

  it('judges the event before the fork', () => {
    const sb = sandbox()
    expectSkip(sb, check(sb, 'review', { GITHUB_EVENT_NAME: 'push', HEAD_REPOSITORY: 'someone/project' }), WORDS.event('push'))
    const target = sandbox()
    expectRefusal(target, check(target, 'review', { GITHUB_EVENT_NAME: 'pull_request_target', HEAD_REPOSITORY: 'someone/project' }), WORDS.target)
  })
})

describe('check-job.sh review: the head', () => {
  it.each([
    ['the pull request\'s head', HEAD_SHA],
    ['nothing', ''],
    ['a git that fails', null],
  ])('fails when the workspace is %s', (_name, head) => {
    const sb = sandbox({ gitHead: head })
    expectRefusal(sb, check(sb, 'review'), WORDS.head)
  })

  it('fails when the event has no base commit, even for an empty head', () => {
    const sb = sandbox({ gitHead: '' })
    const result = check(sb, 'review', { BASE_SHA: '' })
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('::error::BASE_SHA is not set: check-job.sh runs in a GitHub Actions step.\n')
  })

  it('judges the fork before the head', () => {
    const sb = sandbox({ gitHead: HEAD_SHA })
    expectSkip(sb, check(sb, 'review', { HEAD_REPOSITORY: 'someone/project' }), WORDS.fork)
  })
})

describe('check-job.sh review: the key', () => {
  it.each([
    ['skip', 'skip'],
    ['fail', 'fail'],
  ])('with on-no-key %s and no key, no preset and no keyless: it %ss with its words', (_name, onNoKey) => {
    const sb = sandbox()
    const result = check(sb, 'review', { INPUT_API_KEY_SET: 'false', INPUT_ON_NO_KEY: onNoKey })
    if (onNoKey === 'skip') {
      expectSkip(sb, result, WORDS.noKey)
    } else {
      expectRefusal(sb, result, WORDS.noKey)
    }
  })

  it.each([
    'ollama',
    'lmstudio',
    'llamacpp',
    'vllm',
  ])('passes with no key for the local preset %s', (preset) => {
    const sb = sandbox()
    expectPass(sb, check(sb, 'review', { INPUT_API_KEY_SET: 'false', INPUT_PRESET: preset }))
  })

  it.each([
    'local',
    'openai',
    'Ollama',
    'ollama ',
    '',
  ])('does not take the preset %j for a local one', (preset) => {
    const sb = sandbox()
    expectSkip(sb, check(sb, 'review', { INPUT_API_KEY_SET: 'false', INPUT_PRESET: preset }), WORDS.noKey)
  })

  it('passes with no key when keyless is true', () => {
    const sb = sandbox()
    expectPass(sb, check(sb, 'review', { INPUT_API_KEY_SET: 'false', INPUT_KEYLESS: 'true' }))
  })

  it.each([
    'false',
    'True',
    'yes',
    '',
  ])('does not take keyless %j for true', (keyless) => {
    const sb = sandbox()
    expectSkip(sb, check(sb, 'review', { INPUT_API_KEY_SET: 'false', INPUT_KEYLESS: keyless }), WORDS.noKey)
  })

  it.each([
    'false',
    'True',
    '',
  ])('does not take the key as set when the flag says %j', (flag) => {
    const sb = sandbox()
    expectSkip(sb, check(sb, 'review', { INPUT_API_KEY_SET: flag }), WORDS.noKey)
  })

  it.each([
    'Skip',
    'warn',
    '',
    'skip\nfail',
  ])('refuses on-no-key %j, with its words, whether or not a key is set', (value) => {
    const sb = sandbox()
    expectRefusal(sb, check(sb, 'review', { INPUT_ON_NO_KEY: value }), WORDS.onNoKey)
    const keyless = sandbox()
    expectRefusal(keyless, check(keyless, 'review', { INPUT_API_KEY_SET: 'false', INPUT_ON_NO_KEY: value }), WORDS.onNoKey)
  })

  it('judges the head before the key', () => {
    const sb = sandbox({ gitHead: HEAD_SHA })
    expectRefusal(sb, check(sb, 'review', { INPUT_API_KEY_SET: 'false' }), WORDS.head)
  })

  it('is given whether the key is set and never the key', () => {
    const sb = sandbox()
    const result = check(sb, 'review', { QUORUM_RESEARCH_API_KEY: KEY, QUORUM_VOTER_API_KEY: VOTER_KEY, INPUT_API_KEY: KEY })
    expectPass(sb, result)
    for (const text of [
      result.stdout,
      result.stderr,
      sb.githubOutput(),
      sb.stepSummary(),
    ]) {
      expect(text).not.toContain('sentinel')
    }
  })
})

describe('check-job.sh: its argument', () => {
  it.each([
    [[]],
    [
      [''],
    ],
    [
      ['scan'],
    ],
    [
      ['review', 'post'],
    ],
    [
      ['Review'],
    ],
  ])('refuses the arguments %j', (args) => {
    const sb = sandbox()
    const result = sb.run('check-job.sh', JOB_ENV, args)
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('::error::check-job.sh takes review or post.\n')
    expect(sb.githubOutput()).toBe('')
    expect(sb.stepSummary()).toBe('')
  })

  it.each([
    'GITHUB_OUTPUT',
    'GITHUB_STEP_SUMMARY',
    'GITHUB_REPOSITORY',
    'GITHUB_WORKSPACE',
  ])('refuses to run without %s', (name) => {
    const sb = sandbox()
    const result = check(sb, 'review', { [name]: '' })
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`::error::${name} is not set: check-job.sh runs in a GitHub Actions step.\n`)
    expect(sb.githubOutput()).toBe('')
  })
})

describe('check-job.sh post', () => {
  it('lets a pull request of this repository through, with its heading, and never asks git or the key', () => {
    const sb = sandbox({ gitHead: HEAD_SHA })
    expectPass(sb, check(sb, 'post', { INPUT_API_KEY_SET: 'false', INPUT_ON_NO_KEY: '' }), 'post')
    expect(sb.calls('git')).toEqual([])
  })

  it('fails on pull_request_target, with the same words', () => {
    const sb = sandbox()
    expectRefusal(sb, check(sb, 'post', { GITHUB_EVENT_NAME: 'pull_request_target' }), WORDS.target, 'post')
  })

  it('skips another event, saying nothing was posted, and a bad name as one GitHub does not name', () => {
    const sb = sandbox()
    expectSkip(sb, check(sb, 'post', { GITHUB_EVENT_NAME: 'push' }), WORDS.event('push', 'posted'), 'post')
    const bad = sandbox()
    expectSkip(bad, check(bad, 'post', { GITHUB_EVENT_NAME: 'Push!' }), WORDS.event('not one GitHub names', 'posted'), 'post')
  })

  it('skips a fork', () => {
    const sb = sandbox()
    expectSkip(sb, check(sb, 'post', { HEAD_REPOSITORY: 'someone/project' }), WORDS.fork, 'post')
  })

  it.each([
    'auto',
    'true',
    'false',
  ])('takes code-scanning %s', (value) => {
    const sb = sandbox()
    expectPass(sb, check(sb, 'post', { INPUT_CODE_SCANNING: value }), 'post')
  })

  it.each([
    'True',
    'always',
    '',
    'auto\ntrue',
  ])('refuses code-scanning %j, with its words', (value) => {
    const sb = sandbox()
    expectRefusal(sb, check(sb, 'post', { INPUT_CODE_SCANNING: value }), WORDS.scanning, 'post')
  })

  it('judges the event and the fork before code-scanning', () => {
    const sb = sandbox()
    expectSkip(sb, check(sb, 'post', { GITHUB_EVENT_NAME: 'push', INPUT_CODE_SCANNING: 'x' }), WORDS.event('push', 'posted'), 'post')
  })
})

const MAPPING = [
  ['INPUT_PRESET', 'QUORUM_RESEARCH_PRESET', 'local'],
  ['INPUT_BASE_URL', 'QUORUM_RESEARCH_BASE_URL', 'https://example.com/v1'],
  ['INPUT_MODEL', 'QUORUM_RESEARCH_MODEL', 'test-model'],
  ['INPUT_CONTEXT_TOKENS', 'QUORUM_RESEARCH_CONTEXT_TOKENS', '131072'],
  ['INPUT_VOTER_PRESET', 'QUORUM_VOTER_PRESET', 'local'],
  ['INPUT_VOTER_BASE_URL', 'QUORUM_VOTER_BASE_URL', 'https://example.com/voter/v1'],
  ['INPUT_VOTER_MODEL', 'QUORUM_VOTER_MODEL', 'test-model'],
  ['INPUT_VOTER_CONTEXT_TOKENS', 'QUORUM_VOTER_CONTEXT_TOKENS', '65536'],
  ['INPUT_PROFILES', 'QUORUM_PROFILES', 'security,performance'],
] as const

const SET_BY_REVIEW = ['QUORUM_PROGRESS', 'QUORUM_REVIEW_TIMEOUT_MS']

function quorumVariables(sb: Sandbox): string[] {
  return Object.keys(sb.quorumCall()!.env).filter(name => name.startsWith('QUORUM_')).sort()
}

describe('review.sh: the input mapping', () => {
  it.each(MAPPING)('maps %s to %s, and to nothing else', (input, variable, value) => {
    const sb = sandbox()
    const result = review(sb, { [input]: value })
    expect(result.status).toBe(0)
    const call = sb.quorumCall()!
    expect(call.env[variable]).toBe(value)
    expect(quorumVariables(sb)).toEqual([variable, ...SET_BY_REVIEW, 'QUORUM_RESEARCH_API_KEY'].sort())
  })

  it('never sets a variable for an empty input', () => {
    const sb = sandbox()
    expect(review(sb, { QUORUM_RESEARCH_API_KEY: '' }).status).toBe(0)
    expect(quorumVariables(sb)).toEqual(SET_BY_REVIEW)
  })

  it('maps every input at once, each value as it came', () => {
    const sb = sandbox()
    const odd = 'test model "$HOME" `id` \\ *'
    const env = Object.fromEntries(MAPPING.map(([input]) => [input, odd]))
    expect(review(sb, env).status).toBe(0)
    const call = sb.quorumCall()!
    for (const [, variable] of MAPPING) {
      expect(call.env[variable]).toBe(odd)
    }
  })

  it('gives quorum the keys that are set, and none that is empty', () => {
    const both = sandbox()
    expect(review(both, { QUORUM_VOTER_API_KEY: VOTER_KEY }).status).toBe(0)
    expect(both.quorumCall()!.env.QUORUM_RESEARCH_API_KEY).toBe(KEY)
    expect(both.quorumCall()!.env.QUORUM_VOTER_API_KEY).toBe(VOTER_KEY)
    const none = sandbox()
    expect(review(none, { QUORUM_RESEARCH_API_KEY: '', QUORUM_VOTER_API_KEY: '' }).status).toBe(0)
    expect(Object.keys(none.quorumCall()!.env)).not.toContain('QUORUM_RESEARCH_API_KEY')
    expect(Object.keys(none.quorumCall()!.env)).not.toContain('QUORUM_VOTER_API_KEY')
  })

  it('prints no key, in the log or the summary', () => {
    const sb = sandbox()
    const result = review(sb, { QUORUM_VOTER_API_KEY: VOTER_KEY })
    expect(result.status).toBe(0)
    for (const text of [
      result.stdout,
      result.stderr,
      sb.githubOutput(),
      sb.stepSummary(),
    ]) {
      expect(text).not.toContain('sentinel')
    }
  })

  it('prints no setting, in the log or the summary, but the config path', () => {
    const sb = sandbox()
    const env = Object.fromEntries(MAPPING.map(([input, , value]) => [input, value]))
    const result = review(sb, { ...env, INPUT_CONFIG: 'ci/quorum.yaml' })
    expect(result.status).toBe(0)
    for (const text of [
      result.stdout,
      result.stderr,
      sb.githubOutput(),
      sb.stepSummary(),
    ]) {
      for (const [, , value] of MAPPING) {
        expect(text).not.toContain(value)
      }
      expect(text).not.toContain('example.com')
      expect(text).not.toContain('test-model')
    }
    expect(sb.stepSummary()).toContain('| Config file | ci/quorum.yaml |')
  })
})

describe('review.sh: the config', () => {
  it.each([
    ['quorum.yaml'],
    ['.github/quorum.config.yaml'],
    ['./quorum.yaml'],
    ['ci/a-b_c.d/quorum.yaml'],
  ])('makes %s absolute under the workspace', (path) => {
    const sb = sandbox()
    expect(review(sb, { INPUT_CONFIG: path }).status).toBe(0)
    expect(sb.quorumCall()!.env.QUORUM_CONFIG).toBe(`${sb.workspace}/${path}`)
    expect(sb.calls('quorum')[0]).not.toContain('--config')
  })

  it('sets no QUORUM_CONFIG for an empty config', () => {
    const sb = sandbox()
    expect(review(sb).status).toBe(0)
    expect(Object.keys(sb.quorumCall()!.env)).not.toContain('QUORUM_CONFIG')
  })

  it.each([
    '/etc/x',
    '/',
    'a/../b',
    '..',
    '../x',
    'a/..',
    'a/../../b',
    './../x',
  ])('refuses %j, with its words, and runs no quorum', (path) => {
    const sb = sandbox()
    const result = review(sb, { INPUT_CONFIG: path })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe(`::error::${WORDS.config}\n`)
    expect(sb.quorumCall()).toBeNull()
    expect(sb.stepSummary()).toBe('')
  })

  it.each([
    'my config.yaml',
    'a;b',
    '$(touch x)',
    'a:b',
    'quorum.yaml\n::error::injected',
    'é.yaml',
    'a\\b',
  ])('refuses the characters of %j, with its words, and runs no quorum', (path) => {
    const sb = sandbox()
    const result = review(sb, { INPUT_CONFIG: path })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe(`::error::${WORDS.configChars}\n`)
    expect(sb.quorumCall()).toBeNull()
  })

  it('allows dots inside a name, which are no .. segment', () => {
    const sb = sandbox()
    expect(review(sb, { INPUT_CONFIG: 'a..b/..c/d..yaml' }).status).toBe(0)
    expect(sb.quorumCall()!.env.QUORUM_CONFIG).toBe(`${sb.workspace}/a..b/..c/d..yaml`)
  })
})

describe('review.sh: the deadline', () => {
  it.each([
    ['45', '2100000'],
    ['12', '300000'],
    ['15', '300000'],
    ['14', '300000'],
    ['1', '300000'],
    ['20', '600000'],
    ['1450', '86400000'],
    ['1451', '86400000'],
    ['9999', '86400000'],
  ])('sets QUORUM_REVIEW_TIMEOUT_MS for %s minutes to %s', (minutes, milliseconds) => {
    const sb = sandbox()
    expect(review(sb, { INPUT_TIMEOUT_MINUTES: minutes }).status).toBe(0)
    expect(sb.quorumCall()!.env.QUORUM_REVIEW_TIMEOUT_MS).toBe(milliseconds)
  })

  it('sets QUORUM_PROGRESS to plain', () => {
    const sb = sandbox()
    expect(review(sb).status).toBe(0)
    expect(sb.quorumCall()!.env.QUORUM_PROGRESS).toBe('plain')
  })

  it.each([
    '',
    '0',
    '00',
    '045',
    '1.5',
    '10000',
    '-5',
    '+5',
    'x',
    '45m',
    ' 45',
    '45 ',
    '45\n',
    '4\n5',
  ])('refuses timeout-minutes %j, with its words, and runs no quorum', (minutes) => {
    const sb = sandbox()
    const result = review(sb, { INPUT_TIMEOUT_MINUTES: minutes })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe(`::error::${WORDS.timeout}\n`)
    expect(sb.quorumCall()).toBeNull()
    expect(sb.stepSummary()).toBe('')
  })

  it.each(['1', '9999'])('takes %s minutes', (minutes) => {
    const sb = sandbox()
    expect(review(sb, { INPUT_TIMEOUT_MINUTES: minutes }).status).toBe(0)
  })

  it.each([
    ['12', '5'],
    ['1', '5'],
    ['14', '5'],
  ])('warns for timeout-minutes %s, with its words', (minutes, deadline) => {
    const sb = sandbox()
    const result = review(sb, { INPUT_TIMEOUT_MINUTES: minutes })
    expect(result.status).toBe(0)
    expect(result.stdout.split('\n')).toContain(`::warning::timeout-minutes is ${minutes}: quorum's deadline is ${deadline} minutes, and the job may stop before the result is written; 15 or more leaves room for the post.`)
    expect(result.stdout.split('\n').filter(line => line.startsWith('::'))).toHaveLength(1)
    expect(result.stderr).toBe('')
  })

  it.each([
    '15',
    '16',
    '45',
    '1450',
    '1451',
    '9999',
  ])('does not warn for timeout-minutes %s', (minutes) => {
    const sb = sandbox()
    const result = review(sb, { INPUT_TIMEOUT_MINUTES: minutes })
    expect(result.status).toBe(0)
    expect(result.stdout).not.toContain('::')
    expect(result.stderr).toBe('')
  })
})

const ROWS = [
  'Provider',
  'Model, context size',
  'Voter',
  'Profiles',
  'Config file',
  'Key',
  'Review deadline',
]

function table(sb: Sandbox): Array<[string, string]> {
  const lines = sb.stepSummary().split('\n').filter(line => line.startsWith('| ')).slice(2)
  return lines.map((line) => {
    const cells = line.slice(2, -2).split(' | ')
    return [
      cells[0]!,
      cells.slice(1).join(' | '),
    ]
  })
}

function logged(result: RunResult): string[] {
  return result.stdout.split('\n').filter(line => line.startsWith('quorum-action: '))
}

describe('review.sh: the settings table', () => {
  it('writes the table to the summary and each row to the log, in the design\'s order, with no value', () => {
    const sb = sandbox()
    const result = review(sb, {
      INPUT_PRESET: 'local',
      INPUT_MODEL: 'test-model',
      INPUT_CONTEXT_TOKENS: '131072',
      INPUT_PROFILES: 'security',
      INPUT_CONFIG: 'quorum.yaml',
    })
    expect(result.status).toBe(0)
    expect(sb.stepSummary()).toBe([
      '',
      '| Setting | From |',
      '| --- | --- |',
      '| Provider | the preset input or the QUORUM_PRESET variable |',
      '| Model, context size | set |',
      '| Voter | the finder\'s provider |',
      '| Profiles | set |',
      '| Config file | quorum.yaml |',
      '| Key | set |',
      '| Review deadline | 35 minutes: the job\'s 45, less 10 |',
      '',
      '',
    ].join('\n'))
    expect(logged(result)).toEqual([
      'quorum-action: Provider: the preset input or the QUORUM_PRESET variable',
      'quorum-action: Model, context size: set',
      'quorum-action: Voter: the finder\'s provider',
      'quorum-action: Profiles: set',
      'quorum-action: Config file: quorum.yaml',
      'quorum-action: Key: set',
      'quorum-action: Review deadline: 35 minutes: the job\'s 45, less 10',
    ])
    expect(table(sb).map(([setting]) => setting)).toEqual(ROWS)
  })

  it.each([
    [
      'the preset',
      { INPUT_PRESET: 'local' },
      'the preset input or the QUORUM_PRESET variable',
    ],
    [
      'the base URL',
      { INPUT_BASE_URL: 'https://example.com/v1' },
      'the base-url input or the QUORUM_BASE_URL variable',
    ],
    [
      'the preset, before the base URL',
      { INPUT_PRESET: 'local', INPUT_BASE_URL: 'https://example.com/v1' },
      'the preset input or the QUORUM_PRESET variable',
    ],
    [
      'the config file',
      { INPUT_CONFIG: 'quorum.yaml' },
      'the config file',
    ],
    [
      'the base URL, before the config file',
      { INPUT_BASE_URL: 'https://example.com/v1', INPUT_CONFIG: 'quorum.yaml' },
      'the base-url input or the QUORUM_BASE_URL variable',
    ],
    ['nothing', {}, 'not set'],
  ])('reads the provider from %s', (_name, env, from) => {
    const sb = sandbox()
    const result = review(sb, env)
    expect(table(sb)[0]).toEqual(['Provider', from])
    expect(logged(result)[0]).toBe(`quorum-action: Provider: ${from}`)
  })

  it.each([
    [
      'the model and the context size',
      { INPUT_MODEL: 'test-model', INPUT_CONTEXT_TOKENS: '131072' },
      'set',
    ],
    [
      'the model alone',
      { INPUT_MODEL: 'test-model' },
      'the model alone',
    ],
    [
      'the context size alone',
      { INPUT_CONTEXT_TOKENS: '131072' },
      'the context size alone',
    ],
    ['neither', {}, 'not set'],
  ])('reads the model from %s', (_name, env, from) => {
    const sb = sandbox()
    review(sb, env)
    expect(table(sb)[1]).toEqual(['Model, context size', from])
  })

  it.each([
    ['nothing', {}, 'the finder\'s provider'],
    [
      'a preset',
      { INPUT_VOTER_PRESET: 'local' },
      'set',
    ],
    [
      'a base URL',
      { INPUT_VOTER_BASE_URL: 'https://example.com/v1' },
      'set',
    ],
    [
      'a model',
      { INPUT_VOTER_MODEL: 'test-model' },
      'set',
    ],
    [
      'a context size',
      { INPUT_VOTER_CONTEXT_TOKENS: '65536' },
      'set',
    ],
    [
      'a key',
      { QUORUM_VOTER_API_KEY: VOTER_KEY },
      'set',
    ],
  ])('reads the voter from %s', (_name, env, from) => {
    const sb = sandbox()
    review(sb, env)
    expect(table(sb)[2]).toEqual(['Voter', from])
  })

  it.each([
    [
      'named',
      { INPUT_PROFILES: 'security' },
      'set',
    ],
    ['not named', {}, 'quorum\'s default'],
  ])('reads the profiles, %s', (_name, env, from) => {
    const sb = sandbox()
    review(sb, env)
    expect(table(sb)[3]).toEqual(['Profiles', from])
  })

  it.each([
    ['none', '', 'none'],
    ['a path', 'ci/quorum.yaml', 'ci/quorum.yaml'],
  ])('reads the config file, %s', (_name, config, from) => {
    const sb = sandbox()
    review(sb, { INPUT_CONFIG: config })
    expect(table(sb)[4]).toEqual(['Config file', from])
  })

  it.each([
    [
      'a key',
      { QUORUM_RESEARCH_API_KEY: KEY },
      'set',
    ],
    [
      'a key and keyless',
      { QUORUM_RESEARCH_API_KEY: KEY, INPUT_KEYLESS: 'true' },
      'set',
    ],
    [
      'keyless',
      { QUORUM_RESEARCH_API_KEY: '', INPUT_KEYLESS: 'true' },
      'none, keyless',
    ],
    [
      'a local preset',
      { QUORUM_RESEARCH_API_KEY: '', INPUT_PRESET: 'ollama' },
      'none, a local preset',
    ],
    [
      'vllm',
      { QUORUM_RESEARCH_API_KEY: '', INPUT_PRESET: 'vllm' },
      'none, a local preset',
    ],
    [
      'keyless and a local preset',
      { QUORUM_RESEARCH_API_KEY: '', INPUT_PRESET: 'ollama', INPUT_KEYLESS: 'true' },
      'none, keyless',
    ],
    [
      'nothing',
      { QUORUM_RESEARCH_API_KEY: '' },
      'none',
    ],
  ])('reads the key from %s', (_name, env, from) => {
    const sb = sandbox()
    review(sb, env)
    expect(table(sb)[5]).toEqual(['Key', from])
  })

  it.each([
    ['45', '35 minutes: the job\'s 45, less 10'],
    ['15', '5 minutes: the job\'s 15, less 10'],
    ['16', '6 minutes: the job\'s 16, less 10'],
    ['12', '5 minutes: the job\'s 12, less 10, and 5 at least'],
    ['14', '5 minutes: the job\'s 14, less 10, and 5 at least'],
    ['1', '5 minutes: the job\'s 1, less 10, and 5 at least'],
    ['360', '350 minutes: the job\'s 360, less 10'],
    ['1450', '1440 minutes: the job\'s 1450, less 10'],
    ['1451', '1440 minutes: quorum\'s longest, under the job\'s 1451'],
    ['9999', '1440 minutes: quorum\'s longest, under the job\'s 9999'],
  ])('reads the review deadline for %s minutes', (minutes, from) => {
    const sb = sandbox()
    const result = review(sb, { INPUT_TIMEOUT_MINUTES: minutes })
    expect(table(sb)[6]).toEqual(['Review deadline', from])
    expect(logged(result)[6]).toBe(`quorum-action: Review deadline: ${from}`)
  })

  it('writes nothing to the summary when a check refuses', () => {
    const sb = sandbox()
    review(sb, { INPUT_CONFIG: '../x' })
    expect(sb.stepSummary()).toBe('')
  })
})

describe('review.sh: quorum', () => {
  it('is run with the design\'s command line, and nothing else', () => {
    const sb = sandbox()
    expect(review(sb).status).toBe(0)
    expect(sb.calls('quorum')).toEqual([
      [
        '--range',
        `${BASE_SHA}...${HEAD_SHA}`,
        '--view',
        'public',
        '-f',
        'brief',
        '--output',
        `json=${sb.resultDir}/quorum-result.json`,
        '--output',
        `brief=${sb.resultDir}/brief.txt`,
      ],
    ])
  })

  it('is exec\'d, so that it is the step\'s own process', () => {
    const sb = sandbox()
    const result = review(sb)
    expect(sb.quorumCall()!.pid).toBe(result.pid)
  })

  it.each([0, 1, 2, 3, 4, 130])('ends with quorum\'s exit code %i and its words', (code) => {
    const sb = sandbox({
      quorum: { exit: code, brief: `quorum: findings: 1 kept; exit ${code}` },
    })
    const result = review(sb)
    expect(result.status).toBe(code)
    expect(result.stdout).toContain(`quorum: findings: 1 kept; exit ${code}\n`)
  })

  it('writes the result and the brief line where the outcome step reads them', () => {
    const sb = sandbox()
    review(sb)
    expect(readFileSync(join(sb.resultDir, 'quorum-result.json'), 'utf8')).toBe('{"model":"test-model"}\n')
    expect(readFileSync(join(sb.resultDir, 'brief.txt'), 'utf8')).toBe('quorum: pass: nothing kept; exit 0\n')
  })

  it('removes the files of an earlier run first, so a run that writes none leaves none', () => {
    const sb = sandbox({
      quorum: { result: false, brief: null, exit: 3 },
    })
    mkdirSync(sb.resultDir, { recursive: true })
    writeFileSync(join(sb.resultDir, 'quorum-result.json'), '{"stale":true}\n')
    writeFileSync(join(sb.resultDir, 'brief.txt'), 'quorum: pass: stale; exit 0\n')
    expect(review(sb).status).toBe(3)
    expect(existsSync(join(sb.resultDir, 'quorum-result.json'))).toBe(false)
    expect(existsSync(join(sb.resultDir, 'brief.txt'))).toBe(false)
  })

  it.each([
    [
      'BASE',
      { BASE: '' },
    ],
    [
      'HEAD',
      { HEAD: '' },
    ],
  ])('fails when %s is not set', (name, env) => {
    const sb = sandbox()
    const result = review(sb, env)
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`::error::${name} is not set: review.sh runs in a GitHub Actions step.\n`)
    expect(sb.quorumCall()).toBeNull()
  })

  it.each([
    ['BASE', '--output=x'],
    ['BASE', 'main'],
    ['BASE', `${BASE_SHA.toUpperCase()}`],
    ['HEAD', `${HEAD_SHA}\n`],
    ['HEAD', `${HEAD_SHA}x`],
    ['HEAD', 'abc'],
  ])('refuses %s as %j, with its words, and runs no quorum', (name, value) => {
    const sb = sandbox()
    const result = review(sb, { [name]: value })
    expect(result.status).toBe(1)
    expect(result.stderr).toBe(`::error::${WORDS.commits}\n`)
    expect(sb.quorumCall()).toBeNull()
  })

  it('does not hand quorum the job\'s token', () => {
    const sb = sandbox()
    expect(review(sb).status).toBe(0)
    expect(Object.keys(sb.quorumCall()!.env)).not.toContain('GH_TOKEN')
  })
})

describe('outcome.sh', () => {
  function outcome(sb: Sandbox, brief: string | null, result = false): RunResult {
    mkdirSync(sb.resultDir, { recursive: true })
    if (brief !== null) {
      writeFileSync(join(sb.resultDir, 'brief.txt'), brief)
    }
    if (result) {
      writeFileSync(join(sb.resultDir, 'quorum-result.json'), '{}\n')
    }
    return sb.run('outcome.sh')
  }

  it.each([
    ['pass', 0, 'quorum: pass: nothing kept; exit 0'],
    ['findings', 1, 'quorum: findings: 1 kept (1 high), 1 unreviewed, 1 gap; exit 1'],
    ['incomplete', 4, 'quorum: incomplete: 2 gaps; exit 4'],
    ['interrupted', 130, 'quorum: interrupted: 1 part read; exit 130'],
  ])('reads %s from its line, with exit %i, and writes the line to the summary', (word, code, line) => {
    const sb = sandbox()
    const result = outcome(sb, `${line}\n`, true)
    expect(result.status).toBe(0)
    expect(sb.githubOutput()).toBe(`outcome=${word}\nexit-code=${code}\nresult=true\n`)
    expect(sb.stepSummary()).toBe(`${line}\n`)
  })

  it('reads a line with no newline at its end', () => {
    const sb = sandbox()
    expect(outcome(sb, 'quorum: pass: nothing kept; exit 0').status).toBe(0)
    expect(sb.githubOutput()).toBe('outcome=pass\nexit-code=0\nresult=false\n')
  })

  it.each([
    ['a trailing word', 'quorum: pass: nothing kept; exit 0 now\n'],
    ['a trailing space', 'quorum: pass: nothing kept; exit 0 \n'],
    ['a leading space', ' quorum: pass: nothing kept; exit 0\n'],
    ['an unknown status', 'quorum: great: nothing kept; exit 0\n'],
    ['the status error, which is no status of quorum\'s', 'quorum: error: nothing kept; exit 2\n'],
    ['the status skipped, which is no status of quorum\'s', 'quorum: skipped: nothing kept; exit 0\n'],
    ['a status of another case', 'quorum: Pass: nothing kept; exit 0\n'],
    ['no exit code', 'quorum: pass: nothing kept\n'],
    ['a signed exit code', 'quorum: pass: nothing kept; exit -1\n'],
    ['no colon after the status', 'quorum: pass nothing kept; exit 0\n'],
    ['another prefix', 'quarum: pass: nothing kept; exit 0\n'],
    ['two lines', 'quorum: pass: nothing kept; exit 0\nquorum: findings: 1 kept; exit 1\n'],
    ['a second line, blank', 'quorum: pass: nothing kept; exit 0\n\n'],
    ['a line broken in two', 'quorum: pass: nothing\nkept; exit 0\n'],
    ['a control character', `quorum: pass: nothing${String.fromCharCode(27)}[31m kept; exit 0\n`],
    ['a carriage return', 'quorum: pass: nothing kept; exit 0\r\n'],
    ['an empty file', ''],
    ['a blank line', '\n'],
  ])('is error for a line with %s, and writes nothing to the summary', (_name, content) => {
    const sb = sandbox()
    const result = outcome(sb, content)
    expect(result.status).toBe(0)
    expect(sb.githubOutput()).toBe('outcome=error\nexit-code=\nresult=false\n')
    expect(sb.stepSummary()).toBe('')
  })

  it('is error when quorum ended before a result, with no file', () => {
    const sb = sandbox()
    const result = outcome(sb, null)
    expect(result.status).toBe(0)
    expect(sb.githubOutput()).toBe('outcome=error\nexit-code=\nresult=false\n')
    expect(sb.stepSummary()).toBe('')
  })

  it('is error when the result directory is not even there', () => {
    const sb = sandbox()
    expect(sb.run('outcome.sh').status).toBe(0)
    expect(sb.githubOutput()).toBe('outcome=error\nexit-code=\nresult=false\n')
  })

  it.each([
    [true, 'true'],
    [false, 'false'],
  ])('sets result for a result file that is there: %s', (there, value) => {
    const sb = sandbox()
    outcome(sb, 'quorum: pass: nothing kept; exit 0\n', there)
    expect(sb.githubOutput()).toContain(`result=${value}\n`)
  })

  it('sets result for a result file, whatever the brief line says', () => {
    const sb = sandbox()
    outcome(sb, null, true)
    expect(sb.githubOutput()).toBe('outcome=error\nexit-code=\nresult=true\n')
  })

  it('runs only on a GitHub Actions step', () => {
    const sb = sandbox()
    const result = sb.run('outcome.sh', { RUNNER_TEMP: '' })
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('::error::RUNNER_TEMP is not set: outcome.sh runs in a GitHub Actions step.\n')
  })
})

describe('the steps in a row', () => {
  it('write one summary: the heading, the install line, the table and the brief line', () => {
    const sb = sandbox({
      quorum: { brief: 'quorum: findings: 1 kept (1 high); exit 1', exit: 1 },
    })
    expectPass(sb, check(sb, 'review'))
    expect(sb.run('install.sh').status).toBe(0)
    const run = review(sb, { INPUT_PRESET: 'local', INPUT_MODEL: 'test-model', INPUT_CONTEXT_TOKENS: '131072' })
    expect(run.status).toBe(1)
    expect(sb.run('outcome.sh').status).toBe(0)
    expect(sb.stepSummary()).toBe([
      '### quorum-action: review',
      '',
      'quorum 0.21.0, linux-x64, its SHA-256 the Action\'s pin',
      '',
      '| Setting | From |',
      '| --- | --- |',
      '| Provider | the preset input or the QUORUM_PRESET variable |',
      '| Model, context size | set |',
      '| Voter | the finder\'s provider |',
      '| Profiles | quorum\'s default |',
      '| Config file | none |',
      '| Key | set |',
      '| Review deadline | 35 minutes: the job\'s 45, less 10 |',
      '',
      'quorum: findings: 1 kept (1 high); exit 1',
      '',
    ].join('\n'))
    expect(sb.githubOutput()).toBe([
      'skip=false',
      'quorum-version=0.21.0',
      'target=linux-x64',
      'outcome=findings',
      'exit-code=1',
      'result=true',
      '',
    ].join('\n'))
  })
})

describe('review/action.yml', () => {
  const text = readFileSync(new URL('../review/action.yml', import.meta.url), 'utf8')
  const action = YAML.parse(text)
  const expression = (body: string): string => `\${{ ${body} }}`
  const steps: Array<Record<string, any>> = action.runs.steps
  const step = (id: string): Record<string, any> => steps.find(candidate => candidate.id === id)!
  const SCRIPT_CALL = /^"\$GITHUB_ACTION_PATH\/\.\.\/scripts\/(check-job|install|review|outcome)\.sh"( review)?$/

  it('is a composite action, named for what it does', () => {
    expect(action.name).toBe('quorum-action review')
    expect(action.runs.using).toBe('composite')
    expect(action.branding).toEqual({ icon: 'check-circle', color: 'purple' })
  })

  it('takes the design\'s inputs, kebab-case, with Decision 16\'s defaults', () => {
    const defaults = Object.fromEntries(Object.entries<Record<string, any>>(action.inputs).map(([name, input]) => [name, input.default]))
    expect(defaults).toEqual({
      'api-key': '',
      'voter-api-key': '',
      preset: '',
      'base-url': '',
      model: '',
      'context-tokens': '',
      'voter-preset': '',
      'voter-base-url': '',
      'voter-model': '',
      'voter-context-tokens': '',
      config: '',
      profiles: '',
      keyless: 'false',
      'on-no-key': 'skip',
      'timeout-minutes': '45',
      'quorum-version': '',
    })
    for (const input of Object.values<Record<string, any>>(action.inputs)) {
      expect(input.required).toBe(false)
      expect(typeof input.description).toBe('string')
    }
  })

  it('says in timeout-minutes\'s description what quorum\'s deadline is, the longest included', () => {
    const description: string = action.inputs['timeout-minutes'].description
    expect(description).toContain('10 minutes less')
    expect(description).toContain('5 at least')
    expect(description).toContain('1440 at most')
  })

  it('gives result-id, outcome, exit-code and quorum-version', () => {
    expect(Object.fromEntries(Object.entries<Record<string, any>>(action.outputs).map(([name, output]) => [name, output.value]))).toEqual({
      'result-id': expression('steps.upload.outputs.artifact-id'),
      outcome: expression('steps.outcome.outputs.outcome || steps.check.outputs.outcome'),
      'exit-code': expression('steps.outcome.outputs.exit-code'),
      'quorum-version': expression('steps.install.outputs.quorum-version'),
    })
  })

  it('has the five steps, in order', () => {
    expect(steps.map(candidate => candidate.id)).toEqual([
      'check',
      'install',
      'review',
      'outcome',
      'upload',
    ])
  })

  it('makes every run one call of a script, with no expression in it', () => {
    const runs = steps.filter(candidate => candidate.run !== undefined)
    expect(runs).toHaveLength(4)
    for (const candidate of runs) {
      expect(candidate.shell).toBe('bash')
      expect(candidate.run).toMatch(SCRIPT_CALL)
      expect(candidate.run).not.toContain('${{')
    }
    expect(steps.map(candidate => candidate.run)).toEqual([
      '"$GITHUB_ACTION_PATH/../scripts/check-job.sh" review',
      '"$GITHUB_ACTION_PATH/../scripts/install.sh"',
      '"$GITHUB_ACTION_PATH/../scripts/review.sh"',
      '"$GITHUB_ACTION_PATH/../scripts/outcome.sh"',
      undefined,
    ])
  })

  it('checks the job first, with the event, the repositories, the base and the inputs it judges', () => {
    expect(step('check').if).toBeUndefined()
    expect(step('check').env).toEqual({
      HEAD_REPOSITORY: expression('github.event.pull_request.head.repo.full_name'),
      BASE_SHA: expression('github.event.pull_request.base.sha'),
      INPUT_API_KEY_SET: expression('inputs.api-key != \'\''),
      INPUT_PRESET: expression('inputs.preset'),
      INPUT_KEYLESS: expression('inputs.keyless'),
      INPUT_ON_NO_KEY: expression('inputs.on-no-key'),
    })
  })

  it('installs and reviews only when the check did not skip (PFA-9)', () => {
    expect(step('install').if).toBe(expression('steps.check.outputs.skip != \'true\''))
    expect(step('review').if).toBe(expression('steps.check.outputs.skip != \'true\''))
  })

  it('gives the install step the version and the job\'s token, and no other step the token', () => {
    expect(step('install').env).toEqual({
      INPUT_QUORUM_VERSION: expression('inputs.quorum-version'),
      GH_TOKEN: expression('github.token'),
    })
    expect(text.match(/github\.token/g)).toHaveLength(1)
    expect(text).not.toContain('GITHUB_TOKEN')
  })

  it('gives the review step every input but the two keys by an INPUT_ variable, and the commits of the event', () => {
    const env = step('review').env
    expect(env).toEqual({
      INPUT_PRESET: expression('inputs.preset'),
      INPUT_BASE_URL: expression('inputs.base-url'),
      INPUT_MODEL: expression('inputs.model'),
      INPUT_CONTEXT_TOKENS: expression('inputs.context-tokens'),
      INPUT_VOTER_PRESET: expression('inputs.voter-preset'),
      INPUT_VOTER_BASE_URL: expression('inputs.voter-base-url'),
      INPUT_VOTER_MODEL: expression('inputs.voter-model'),
      INPUT_VOTER_CONTEXT_TOKENS: expression('inputs.voter-context-tokens'),
      INPUT_CONFIG: expression('inputs.config'),
      INPUT_PROFILES: expression('inputs.profiles'),
      INPUT_KEYLESS: expression('inputs.keyless'),
      INPUT_TIMEOUT_MINUTES: expression('inputs.timeout-minutes'),
      BASE: expression('github.event.pull_request.base.sha'),
      HEAD: expression('github.event.pull_request.head.sha'),
      QUORUM_RESEARCH_API_KEY: expression('inputs.api-key'),
      QUORUM_VOTER_API_KEY: expression('inputs.voter-api-key'),
    })
  })

  it('names the key in the review step alone, and tells the check only whether it is set', () => {
    const lines = text.split('\n').filter(line => line.includes('inputs.api-key'))
    expect(lines.map(line => line.trim())).toEqual([
      `INPUT_API_KEY_SET: ${expression('inputs.api-key != \'\'')}`,
      `QUORUM_RESEARCH_API_KEY: ${expression('inputs.api-key')}`,
    ])
    expect(text.split('\n').filter(line => line.includes('inputs.voter-api-key')).map(line => line.trim())).toEqual([
      `QUORUM_VOTER_API_KEY: ${expression('inputs.voter-api-key')}`,
    ])
    for (const id of ['install', 'outcome', 'upload']) {
      expect(JSON.stringify(step(id))).not.toContain('api-key')
    }
    const named = Object.entries<string>(step('check').env).filter(([, value]) => value.includes('api-key'))
    expect(named).toEqual([
      [
        'INPUT_API_KEY_SET',
        expression('inputs.api-key != \'\''),
      ],
    ])
  })

  it('reads the outcome whatever happened to the review, but not after a cancel or a skip', () => {
    expect(step('outcome').if).toBe(expression('!cancelled() && steps.check.outputs.skip != \'true\''))
    expect(step('outcome').env).toBeUndefined()
  })

  it('keeps the result when the outcome step found one, with Decision 16\'s artifact', () => {
    const upload = step('upload')
    expect(upload.if).toBe(expression('!cancelled() && steps.outcome.outputs.result == \'true\''))
    expect(upload.uses).toBe('actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9')
    expect(upload.with).toEqual({
      name: `quorum-result-${expression('github.run_attempt')}`,
      path: `${expression('runner.temp')}/quorum-action/quorum-result.json`,
      'retention-days': 1,
      'if-no-files-found': 'error',
    })
  })

  it('pins every third-party action by commit, with its tag in a comment', () => {
    const uses = text.split('\n').filter(line => /^\s*(?:-\s+)?uses:/.test(line))
    expect(uses).toHaveLength(1)
    expect(uses[0]!.trim()).toBe('uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2')
  })

  it('ends with the review step\'s conclusion: no step goes on after an error', () => {
    expect(text).not.toContain('continue-on-error')
    expect(JSON.stringify(steps)).not.toContain('continue-on-error')
  })
})

describe('the review scripts', () => {
  const SCRIPTS = ['check-job.sh', 'review.sh', 'outcome.sh']

  it.each(SCRIPTS)('%s starts with the strict mode and is read-only for the test', (name) => {
    const text = readFileSync(new URL(`../scripts/${name}`, import.meta.url), 'utf8')
    expect(text.startsWith('#!/usr/bin/env bash\n')).toBe(true)
    expect(text).toContain('\nset -euo pipefail\n')
  })

  it('ends review.sh with the exec of quorum', () => {
    const text = readFileSync(new URL('../scripts/review.sh', import.meta.url), 'utf8')
    expect(text.trimEnd()).toMatch(/\nexec quorum --range "\$BASE\.\.\.\$HEAD" --view public -f brief \\\n {2}--output json="\$result_dir\/quorum-result\.json" --output brief="\$result_dir\/brief\.txt"$/)
  })
})
