/* eslint-disable no-template-curly-in-string -- these strings are GitHub expressions, as the workflow writes them, not template literals */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'
import { isScalar, parse, parseDocument, visit } from 'yaml'

/** The reusable workflow, as the YAML parser reads it and as the file's text. */
const FILE = new URL('../.github/workflows/review.yml', import.meta.url)
const text = readFileSync(FILE, 'utf8')
const workflow = parse(text)
const document = parseDocument(text)

const review = workflow.jobs.review
const post = workflow.jobs.post
const inputs: Record<string, any> = workflow.on.workflow_call.inputs

function readAction(path: string): any {
  return parse(readFileSync(new URL(`../${path}/action.yml`, import.meta.url), 'utf8'))
}

function stepUsing(job: any, uses: string): any {
  return job.steps.find((step: any) => step.uses === uses)
}

/** Every `uses:` of a workflow file, with the comment that trails it. */
function usesOfTheFile(source = document): { value: string, comment?: string }[] {
  const found: { value: string, comment?: string }[] = []
  visit(source, {
    Pair(_key, pair) {
      if (isScalar(pair.key) && pair.key.value === 'uses' && isScalar(pair.value)) {
        found.push({
          value: String(pair.value.value),
          comment: pair.value.comment ?? undefined,
        })
      }
    },
  })
  return found
}

function mentionsOfSecrets(node: unknown): string[] {
  return JSON.stringify(node).match(/\bsecrets\b(?:\.[\w-]+)?/g) ?? []
}

function holdsAWritePermission(job: any): boolean {
  const permissions = job.permissions
  return permissions === 'write-all' || Object.values(permissions ?? {}).includes('write')
}

describe('the reusable workflow review.yml', () => {
  describe('its interface', () => {
    it('is named quorum and is called, never triggered', () => {
      expect(workflow.name).toBe('quorum')
      expect(Object.keys(workflow.on)).toEqual(['workflow_call'])
    })

    it('takes the design\'s inputs, in the design\'s order, with the design\'s types and defaults', () => {
      const shape = Object.fromEntries(Object.entries(inputs).map(([name, input]) => [
        name,
        [input.type, input.default],
      ]))
      expect(Object.keys(shape)).toEqual([
        'preset',
        'base-url',
        'model',
        'context-tokens',
        'voter-preset',
        'voter-base-url',
        'voter-model',
        'voter-context-tokens',
        'config',
        'profiles',
        'keyless',
        'on-no-key',
        'review-drafts',
        'comments',
        'comment-profiles',
        'comment-confidence',
        'max-comments',
        'code-scanning',
        'runs-on',
        'timeout-minutes',
        'quorum-version',
      ])
      expect(shape).toEqual({
        preset: ['string', ''],
        'base-url': ['string', ''],
        model: ['string', ''],
        'context-tokens': ['string', ''],
        'voter-preset': ['string', ''],
        'voter-base-url': ['string', ''],
        'voter-model': ['string', ''],
        'voter-context-tokens': ['string', ''],
        config: ['string', ''],
        profiles: ['string', ''],
        keyless: ['boolean', false],
        'on-no-key': ['string', 'skip'],
        'review-drafts': ['boolean', false],
        comments: ['string', 'both'],
        'comment-profiles': ['string', ''],
        'comment-confidence': ['string', ''],
        // 20, not the design's 25: quorum's check 4 passed at 20 and 25 and failed at 50 and 100 (PFA-8).
        'max-comments': ['number', 20],
        'code-scanning': ['string', 'auto'],
        'runs-on': ['string', '["ubuntu-latest"]'],
        'timeout-minutes': ['number', 45],
        'quorum-version': ['string', ''],
      })
    })

    it('describes every input in full, and says max-comments takes 1 to 25, 20 by default', () => {
      for (const [name, input] of Object.entries(inputs)) {
        expect(typeof input.description, `${name} has a description`).toBe('string')
        expect(input.description.length, `${name}'s description`).toBeGreaterThan(20)
      }
      expect(inputs['max-comments'].description).toContain('from 1 to 25, 20 by default')
    })

    it('takes the two keys as optional secrets, and nothing else', () => {
      expect(workflow.on.workflow_call.secrets).toEqual({
        'api-key': { required: false },
        'voter-api-key': { required: false },
      })
    })

    it('gives the review job\'s two outputs back, and they are the review action\'s', () => {
      const outputs = workflow.on.workflow_call.outputs
      expect(Object.keys(outputs)).toEqual(['result-id', 'outcome'])
      expect(outputs['result-id'].value).toBe('${{ jobs.review.outputs.result-id }}')
      expect(outputs.outcome.value).toBe('${{ jobs.review.outputs.outcome }}')
      expect(review.outputs).toEqual({
        'result-id': '${{ steps.review.outputs.result-id }}',
        outcome: '${{ steps.review.outputs.outcome }}',
      })
      const action = readAction('review')
      expect(Object.keys(action.outputs)).toEqual(expect.arrayContaining(['result-id', 'outcome']))
    })
  })

  describe('its permissions', () => {
    it('grants nothing at the top', () => {
      expect(workflow.permissions).toEqual({})
    })

    it('gives the review job contents: read, and nothing else', () => {
      expect(review.permissions).toEqual({ contents: 'read' })
    })

    it('gives the post job the four permissions the post action needs', () => {
      expect(post.permissions).toEqual({
        actions: 'read',
        contents: 'read',
        'pull-requests': 'write',
        'security-events': 'write',
      })
    })
  })

  describe('where the keys go', () => {
    it('names secrets.api-key and secrets.voter-api-key in the review job, and nowhere else', () => {
      const { on: _on, ...rest } = workflow
      expect(mentionsOfSecrets(rest).sort()).toEqual(['secrets.api-key', 'secrets.voter-api-key'])
      expect(mentionsOfSecrets(review).sort()).toEqual(['secrets.api-key', 'secrets.voter-api-key'])
    })

    it('hands them to the review step alone', () => {
      const reviewStep = stepUsing(review, '$/review')
      expect(reviewStep.with['api-key']).toBe('${{ secrets.api-key }}')
      expect(reviewStep.with['voter-api-key']).toBe('${{ secrets.voter-api-key }}')
      for (const step of review.steps.filter((step: any) => step !== reviewStep)) {
        expect(mentionsOfSecrets(step)).toEqual([])
      }
    })

    it('names no secret in the post job', () => {
      expect(mentionsOfSecrets(post)).toEqual([])
    })

    it('passes the post action no key, and no token of its own', () => {
      expect(JSON.stringify(post)).not.toMatch(/api-key|github-token|GITHUB_TOKEN/)
    })

    it('leaves no job holding both a secret and a write permission', () => {
      for (const [name, job] of Object.entries<any>(workflow.jobs)) {
        const holdsASecret = mentionsOfSecrets(job).length > 0
        expect(holdsASecret && holdsAWritePermission(job), `${name} holds a secret and a write permission`).toBe(false)
      }
      expect(holdsAWritePermission(post)).toBe(true)
      expect(mentionsOfSecrets(review).length).toBeGreaterThan(0)
    })
  })

  describe('its actions', () => {
    it('references each action by `$/`, or pinned by a 40-digit commit with a version comment', () => {
      const uses = usesOfTheFile()
      expect(uses.map(({ value }) => value)).toEqual([
        'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
        '$/review',
        '$/post',
      ])
      for (const { value, comment } of uses) {
        if (value.startsWith('$/')) {
          expect(value, 'the same-repository form').toMatch(/^\$\/[a-z]+$/)
          expect(existsSync(new URL(`../${value.slice(2)}/action.yml`, import.meta.url)), `${value} is a directory of this repository`).toBe(true)
        } else {
          expect(value, 'a pinned action').toMatch(/^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40}$/)
          expect(comment, `${value}'s version comment`).toMatch(/^ v\d+(?:\.\d+)*$/)
        }
      }
    })

    it('checks out the base, with its history, and keeps no credential', () => {
      const [checkout] = review.steps
      expect(checkout.uses).toBe('actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1')
      expect(checkout.with).toEqual({
        ref: '${{ github.event.pull_request.base.sha }}',
        'fetch-depth': 0,
        'persist-credentials': false,
      })
    })

    it('has no `run:`, so no script of its own and no expression inside a shell', () => {
      expect(text).not.toMatch(/^\s*(?:-\s+)?run:/m)
      for (const job of Object.values<any>(workflow.jobs)) {
        for (const step of job.steps) {
          expect(step.run).toBeUndefined()
        }
      }
    })

    it('passes the review action what the design names, each to the input of the same name', () => {
      const step = stepUsing(review, '$/review')
      expect(step.id).toBe('review')
      expect(step.with).toEqual({
        'api-key': '${{ secrets.api-key }}',
        'voter-api-key': '${{ secrets.voter-api-key }}',
        preset: '${{ inputs.preset || vars.QUORUM_PRESET }}',
        'base-url': '${{ inputs.base-url || vars.QUORUM_BASE_URL }}',
        model: '${{ inputs.model || vars.QUORUM_MODEL }}',
        'context-tokens': '${{ inputs.context-tokens || vars.QUORUM_CONTEXT_TOKENS }}',
        'voter-preset': '${{ inputs.voter-preset || vars.QUORUM_VOTER_PRESET }}',
        'voter-base-url': '${{ inputs.voter-base-url || vars.QUORUM_VOTER_BASE_URL }}',
        'voter-model': '${{ inputs.voter-model || vars.QUORUM_VOTER_MODEL }}',
        'voter-context-tokens': '${{ inputs.voter-context-tokens || vars.QUORUM_VOTER_CONTEXT_TOKENS }}',
        config: '${{ inputs.config }}',
        profiles: '${{ inputs.profiles || vars.QUORUM_PROFILES }}',
        keyless: '${{ inputs.keyless }}',
        'on-no-key': '${{ inputs.on-no-key }}',
        'timeout-minutes': '${{ inputs.timeout-minutes }}',
        'quorum-version': '${{ inputs.quorum-version }}',
      })
      expect(Object.keys(readAction('review').inputs)).toEqual(expect.arrayContaining(Object.keys(step.with)))
    })

    it('passes the post action what the design names, each to the input of the same name', () => {
      const step = stepUsing(post, '$/post')
      expect(step).toBeDefined()
      expect(step.with).toEqual({
        'result-id': '${{ needs.review.outputs.result-id }}',
        comments: '${{ inputs.comments }}',
        'comment-profiles': '${{ inputs.comment-profiles }}',
        'comment-confidence': '${{ inputs.comment-confidence }}',
        'max-comments': '${{ inputs.max-comments }}',
        'code-scanning': '${{ inputs.code-scanning }}',
        'quorum-version': '${{ inputs.quorum-version }}',
      })
      expect(Object.keys(readAction('post').inputs)).toEqual(expect.arrayContaining(Object.keys(step.with)))
    })

    it('defaults each input the way the action it is passed to does', () => {
      let compared = 0
      for (const path of ['review', 'post']) {
        const action = readAction(path)
        const step = stepUsing(workflow.jobs[path], `$/${path}`)
        for (const [name, value] of Object.entries<string>(step.with)) {
          const forwarded = value.match(/^\$\{\{ inputs\.([\w-]+)(?: \|\| vars\.\w+)? \}\}$/)
          if (forwarded) {
            expect(String(inputs[forwarded[1]].default), `${name}'s default`).toBe(String(action.inputs[name].default))
            compared += 1
          }
        }
      }
      // 14 inputs of the review step and 6 of the post step: the others are secrets or the review's output.
      expect(compared).toBe(20)
    })
  })

  describe('its jobs', () => {
    it('reviews only a pull request of this repository, a draft only when review-drafts says so', () => {
      expect(review.if).toBe(
        'github.event_name == \'pull_request\' '
        + '&& github.event.pull_request.head.repo.full_name == github.repository '
        + '&& (inputs.review-drafts || !github.event.pull_request.draft)',
      )
    })

    it('posts after the review, unless it was skipped or cancelled, or its outcome is skipped', () => {
      expect(post.needs).toBe('review')
      expect(post.if).toBe(
        '!cancelled() '
        + '&& needs.review.result != \'skipped\' '
        + '&& needs.review.result != \'cancelled\' '
        + '&& needs.review.outputs.outcome != \'skipped\'',
      )
    })

    it('runs on the runner the caller names, the review for its timeout and the post for 15 minutes', () => {
      expect(review['runs-on']).toBe('${{ fromJSON(inputs.runs-on) }}')
      expect(review['timeout-minutes']).toBe('${{ inputs.timeout-minutes }}')
      expect(post['runs-on']).toBe('${{ fromJSON(inputs.runs-on) }}')
      expect(post['timeout-minutes']).toBe(15)
    })

    it('cancels a superseded review, and queues the posts so that two never run at once', () => {
      expect(review.concurrency).toEqual({
        group: 'quorum-review-${{ github.workflow }}-${{ github.event.pull_request.number }}',
        'cancel-in-progress': true,
      })
      expect(post.concurrency).toEqual({
        group: 'quorum-post-${{ github.workflow }}-${{ github.event.pull_request.number }}',
        'cancel-in-progress': false,
      })
    })

    it('sets no concurrency of its own at the top, which would equal the caller\'s group and cancel itself', () => {
      expect(workflow.concurrency).toBeUndefined()
    })

    it('has the two jobs, review and post, and no others', () => {
      expect(Object.keys(workflow.jobs)).toEqual(['review', 'post'])
    })
  })
})

const SELF_REPOSITORY = ' zizmor: ignore[self-repository]'
const SETUP_BUN = 'oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6'
const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'
/** The jobs of tests.yml that run on a pull request of this repository alone (carry 4, which amends PFA-10). */
const OWN_PULL_REQUEST = 'github.event_name == \'pull_request\' && github.event.pull_request.head.repo.full_name == github.repository'

function readWorkflow(name: string): { text: string, workflow: any, document: ReturnType<typeof parseDocument> } {
  const text = readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8')
  return {
    text,
    workflow: parse(text),
    document: parseDocument(text),
  }
}

/** Every step of every job of a workflow, with the name of its job. */
function stepsOf(workflow: any): { job: string, step: any }[] {
  return Object.entries<any>(workflow.jobs).flatMap(([job, { steps = [] }]) => steps.map((step: any) => ({ job, step })))
}

function expectEveryUsesIsPinnedOrOwn(source: ReturnType<typeof parseDocument>, own: string[]): void {
  for (const { value, comment } of usesOfTheFile(source)) {
    if (value === '.' || value.startsWith('./')) {
      expect(own, `${value} is one of the local uses`).toContain(value)
      expect(comment, `${value} carries zizmor's ignore`).toBe(SELF_REPOSITORY)
    } else if (value.startsWith('this-is-tobi/github-workflows/')) {
      expect(value, 'the catalog by its major tag').toMatch(/^this-is-tobi\/github-workflows\/\.github\/workflows\/[\w-]+\.yml@v0$/)
    } else {
      expect(value, 'a pinned action').toMatch(/^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40}$/)
      expect(comment, `${value}'s version comment`).toMatch(/^ v\d+(?:\.\d+)*$/)
    }
  }
}

describe('the Action\'s own CI, ci.yml', () => {
  const { workflow: ci, document: source } = readWorkflow('ci.yml')

  it('runs on a pull request, opened, updated, reopened or ready, and by hand, with no permission at the top', () => {
    expect(ci.on.pull_request.types).toEqual([
      'opened',
      'synchronize',
      'reopened',
      'ready_for_review',
    ])
    expect(Object.keys(ci.on)).toEqual(['pull_request', 'workflow_dispatch'])
    expect(ci.permissions).toEqual({})
  })

  it('has the jobs of Decision 19, with the gate last', () => {
    expect(Object.keys(ci.jobs)).toEqual([
      'expose-vars',
      'lint-js',
      'lint-actions',
      'scan-zizmor',
      'lint-commits',
      'shellcheck',
      'unit',
      'quorum-pin',
      'tests',
      'all-jobs-passed',
    ])
  })

  it('skips a draft, as the docpress-action does, and every other job waits for that job', () => {
    expect(ci.jobs['expose-vars'].if).toBe('${{ !github.event.pull_request.draft }}')
    for (const [name, job] of Object.entries<any>(ci.jobs)) {
      if (name !== 'expose-vars') {
        expect(job.needs, name).toContain('expose-vars')
      }
    }
  })

  it('grants each job what the job or the workflow it calls needs, and writes nothing but the pull request\'s comments', () => {
    const reads: Record<string, Record<string, string> | undefined> = {
      'all-jobs-passed': undefined,
      'quorum-pin': { contents: 'read', attestations: 'read' },
      tests: { contents: 'read', 'pull-requests': 'write' },
    }
    for (const [name, job] of Object.entries<any>(ci.jobs)) {
      expect(job.permissions, name).toEqual(name in reads
        ? reads[name]
        : { contents: 'read' })
    }
  })

  it('checks each pinned binary against quorum\'s build attestation, with the job\'s token, and the gate waits for it', () => {
    const job = ci.jobs['quorum-pin']
    expect(job['runs-on']).toBe('ubuntu-latest')
    expect(job.needs).toEqual(['expose-vars'])
    expect(job.steps).toEqual([
      {
        name: 'Checks-out repository',
        uses: CHECKOUT,
        with: { 'persist-credentials': false },
      },
      {
        name: 'Check each pinned binary against quorum\'s build attestation',
        env: { GH_TOKEN: '${{ github.token }}' },
        run: 'scripts/pin.sh check',
      },
    ])
    expect(ci.jobs['all-jobs-passed'].needs).toContain('quorum-pin')
  })

  it('makes the gate wait for every other job, and run whatever they came to', () => {
    const gate = ci.jobs['all-jobs-passed']
    expect(gate.if).toBe('${{ always() }}')
    expect(gate.needs).toEqual(Object.keys(ci.jobs).filter(name => name !== 'all-jobs-passed'))
    expect(gate.uses).toBe('this-is-tobi/github-workflows/.github/workflows/check-jobs.yml@v0')
    expect(gate.with).toEqual({ NEEDS: '${{ toJson(needs) }}' })
  })

  it('runs the unit tests with the Bun of mise.toml, from a frozen lockfile', () => {
    const steps = ci.jobs.unit.steps
    expect(steps.find((step: any) => step.uses?.startsWith('oven-sh/setup-bun@'))).toMatchObject({
      uses: SETUP_BUN,
      with: { 'bun-version': '${{ needs.expose-vars.outputs.BUN_VERSION }}' },
    })
    expect(steps.map((step: any) => step.run).filter(Boolean)).toEqual(['bun install --frozen-lockfile', 'bun test'])
    expect(ci.jobs['expose-vars'].outputs.BUN_VERSION).toBe('${{ steps.versions.outputs.BUN_VERSION }}')
  })

  it('calls tests.yml by its local form, with the Bun version', () => {
    expect(ci.jobs.tests.uses).toBe('./.github/workflows/tests.yml')
    expect(ci.jobs.tests.with).toEqual({ 'bun-version': '${{ needs.expose-vars.outputs.BUN_VERSION }}' })
    expect(existsSync(new URL('../.github/workflows/tests.yml', import.meta.url))).toBe(true)
  })

  it('pins each action by a commit, calls the catalog by @v0, and marks its one local use', () => {
    expectEveryUsesIsPinnedOrOwn(source, ['./.github/workflows/tests.yml'])
    expect(usesOfTheFile(source).map(({ value }) => value)).toContain('./.github/workflows/tests.yml')
  })

  it('lets every checkout keep no credential', () => {
    for (const { job, step } of stepsOf(ci).filter(({ step }) => step.uses === CHECKOUT)) {
      expect(step.with['persist-credentials'], job).toBe(false)
    }
  })
})

describe('the Action\'s own tests, tests.yml', () => {
  const { text, workflow: tests, document: source } = readWorkflow('tests.yml')
  const own = [
    './',
    './post',
    './.action-under-test/review',
    './.action-under-test/post',
  ]
  const postSteps = stepsOf(tests).filter(({ step }) => step.uses === './post')
  const ownPullRequestJobs = [
    'review',
    'review-skips',
    'post',
    'post-refusals',
    'self-test',
  ]

  it('is called, with the Bun version, and grants nothing at the top', () => {
    expect(Object.keys(tests.on)).toEqual(['workflow_call'])
    expect(tests.on.workflow_call.inputs['bun-version']).toMatchObject({ type: 'string', required: true })
    expect(tests.permissions).toEqual({})
  })

  it('has the jobs of Decision 19, the self-test last, and no workflow-skip', () => {
    expect(Object.keys(tests.jobs)).toEqual([
      'setup',
      'setup-tampered',
      'setup-attested',
      'review',
      'review-skips',
      'post',
      'post-refusals',
      'self-test',
    ])
  })

  it('gives pull-requests: write to the self-test alone, which skips a fork, and no secret to any job', () => {
    const { workflow: ci } = readWorkflow('ci.yml')
    const union: Record<string, string> = {}
    for (const [name, job] of Object.entries<any>(tests.jobs)) {
      expect(job.permissions.contents, name).toBe('read')
      expect(holdsAWritePermission(job), name).toBe(name === 'self-test')
      expect(mentionsOfSecrets(job), name).toEqual([])
      for (const [permission, access] of Object.entries<string>(job.permissions)) {
        union[permission] = union[permission] === 'write'
          ? 'write'
          : access
      }
    }
    expect(tests.jobs['self-test'].permissions).toEqual({ contents: 'read', 'pull-requests': 'write' })
    expect(tests.jobs.post.permissions).toEqual({ contents: 'read' })
    expect(tests.jobs['self-test'].if).toContain('github.event.pull_request.head.repo.full_name == github.repository')
    // ci.yml's tests job grants the union of these blocks, and hands the called workflow no secret
    expect(union).toEqual({ contents: 'read', 'pull-requests': 'write' })
    expect(ci.jobs.tests.permissions).toEqual(union)
    expect(ci.jobs.tests.secrets).toBeUndefined()
    expect(mentionsOfSecrets(ci)).toEqual([])
  })

  it('gives every job a timeout, 10 minutes, and the self-test its 15 (a stalled download holds a runner until the default 360)', () => {
    for (const [name, job] of Object.entries<any>(tests.jobs)) {
      expect(job['timeout-minutes'], name).toBe(name === 'self-test'
        ? 15
        : 10)
    }
  })

  it('runs setup on the four runners, each with the target it installs', () => {
    expect(tests.jobs.setup.strategy.matrix.include).toEqual([
      { os: 'ubuntu-latest', target: 'linux-x64' },
      { os: 'ubuntu-24.04-arm', target: 'linux-arm64' },
      { os: 'macos-latest', target: 'darwin-arm64' },
      { os: 'macos-15-intel', target: 'darwin-x64' },
    ])
    expect(tests.jobs.setup.strategy['fail-fast']).toBe(false)
  })

  it('zeroes the linux-x64 digest of the pin, runs setup with continue-on-error, and fails unless that step failed', () => {
    const [, zero, install, judge] = tests.jobs['setup-tampered'].steps
    expect(zero.run).toContain('linux-x64')
    expect(install).toMatchObject({ id: 'tampered', uses: './', 'continue-on-error': true })
    expect(judge.env.OUTCOME).toBe('${{ steps.tampered.outcome }}')
    expect(judge.run).toContain('test "$OUTCOME" = failure')
  })

  it('checks 0.19.0 by its attestation, a release the pin never holds, with contents: read alone (check 6)', () => {
    const job = tests.jobs['setup-attested']
    expect(job.permissions).toEqual({ contents: 'read' })
    expect(stepUsing(job, './').with).toEqual({ 'quorum-version': '0.19.0' })
    expect(JSON.stringify(job)).toContain('its attestation verified')
    expect(readFileSync(new URL('../quorum.pin', import.meta.url), 'utf8')).not.toMatch(/ 0\.19\.0 /)
  })

  it('runs the five jobs that need a pull request on a pull request of this repository alone', () => {
    for (const name of ownPullRequestJobs) {
      expect(tests.jobs[name].if, name).toBe(`\${{ ${OWN_PULL_REQUEST} }}`)
    }
    for (const name of ['setup', 'setup-tampered', 'setup-attested']) {
      expect(tests.jobs[name].if, name).toBeUndefined()
    }
  })

  it('reviews the head from .action-under-test with the base at the root, against the fake provider, and keeps the result id', () => {
    const job = tests.jobs.review
    const [base, head] = job.steps
    expect(base.with).toEqual({ ref: '${{ github.event.pull_request.base.sha }}', 'fetch-depth': 0, 'persist-credentials': false })
    expect(head.with).toEqual({ ref: '${{ github.event.pull_request.head.sha }}', path: '.action-under-test', 'persist-credentials': false })
    expect(stepUsing(job, './.action-under-test/review').with).toEqual({
      'base-url': '${{ steps.provider.outputs.base-url }}',
      model: 'test-model',
      'context-tokens': '1000000',
      keyless: true,
    })
    expect(job.outputs).toEqual({ 'result-id': '${{ steps.review.outputs.result-id }}' })
    expect(JSON.stringify(job)).toContain('fake-provider.ts --port-file')
  })

  it('judges each skip and refusal of the review by its own step, none of them given a key', () => {
    const job = tests.jobs['review-skips']
    const reviews = job.steps.filter((step: any) => step.uses === './.action-under-test/review')
    expect(reviews.map((step: any) => step.id)).toEqual(['no-key', 'on-no-key-fail', 'head-checked-out'])
    expect(reviews.map((step: any) => step['continue-on-error'])).toEqual([true, true, true])
    expect(reviews.map((step: any) => step.with)).toEqual([
      undefined,
      { 'on-no-key': 'fail' },
      undefined,
    ])
    expect(JSON.stringify(job)).not.toMatch(/api-key|keyless|secrets/)
    const judge = job.steps.at(-1)
    expect(judge.env).toEqual({
      NO_KEY_OUTCOME: '${{ steps.no-key.outputs.outcome }}',
      ON_NO_KEY_FAIL: '${{ steps.on-no-key-fail.outcome }}',
      HEAD_CHECKED_OUT: '${{ steps.head-checked-out.outcome }}',
    })
    expect(judge.run).toContain('"$NO_KEY_OUTCOME" skipped')
    expect(judge.run).toContain('quorum-action/bin/quorum')
  })

  it('passes code-scanning: "false" in every use of the post action, which holds no security-events: write (PFA-2)', () => {
    expect(postSteps.map(({ job }) => job)).toEqual([
      'post',
      'post',
      'post-refusals',
      'post-refusals',
    ])
    for (const { job, step } of postSteps) {
      expect(step.with['code-scanning'], job).toBe('false')
      expect(step.with['github-token'], job).toBe('test-token')
      expect(step.with['api-url'], job).toMatch(/^\$\{\{ steps\.\w+\.outputs\.api-url \}\}$/)
    }
  })

  it('posts the review\'s result twice, and reads the requests of each post back', () => {
    const job = tests.jobs.post
    expect(job.needs).toBe('review')
    expect(postSteps.filter(({ job }) => job === 'post').map(({ step }) => step.with['result-id'])).toEqual([
      '${{ needs.review.outputs.result-id }}',
      '${{ needs.review.outputs.result-id }}',
    ])
    const [first, second] = job.steps.filter((step: any) => step.run?.includes('expect-requests.ts'))
    expect(first.run).toContain('"POST $issue/comments"')
    expect(first.run).not.toContain('PATCH')
    expect(second.run).toContain('"PATCH /repos/$REPOSITORY/issues/comments/*"')
    expect(`${first.run}${second.run}`).not.toContain('reviews')
  })

  it('puts the model key on the refusing step alone, and keeps the closed pull request\'s post a step of its own', () => {
    const job = tests.jobs['post-refusals']
    expect(job.env).toBeUndefined()
    const keyed = stepsOf(tests).filter(({ step }) => step.env?.OPENAI_API_KEY !== undefined)
    expect(keyed.map(({ job, step }) => [job, step.id])).toEqual([
      ['post-refusals', 'refused'],
    ])
    expect(keyed[0]!.step).toMatchObject({
      uses: './post',
      'continue-on-error': true,
      env: { OPENAI_API_KEY: 'test-key' },
    })
    const [refusing, closed] = postSteps.filter(({ job }) => job === 'post-refusals').map(({ step }) => step)
    expect(closed.env).toBeUndefined()
    expect(closed['continue-on-error']).toBeUndefined()
    expect(refusing.with['api-url']).not.toBe(closed.with['api-url'])
    expect(JSON.stringify(job.steps)).toContain('quorum post holds no model key')
    expect(JSON.stringify(job.steps)).toContain('--state closed')
  })

  it('posts the review of the head twice on the pull request itself, with the job\'s own token, and checks each post after it', () => {
    const job = tests.jobs['self-test']
    const check = {
      GH_TOKEN: '${{ github.token }}',
      REPOSITORY: '${{ github.repository }}',
      PULL: '${{ github.event.pull_request.number }}',
      HEAD: '${{ github.event.pull_request.head.sha }}',
      RUNNER_TEMP: '${{ runner.temp }}',
    }
    expect(job.needs).toBe('review')
    expect(job['runs-on']).toBe('ubuntu-latest')
    expect(job['timeout-minutes']).toBe(15)
    expect(job.concurrency).toEqual({
      group: 'self-test-${{ github.event.pull_request.number }}',
      'cancel-in-progress': false,
    })
    expect(job.steps).toHaveLength(5)
    const [checkout, first, checkFirst, second, checkSecond] = job.steps
    expect(checkout.uses).toBe(CHECKOUT)
    expect(checkout.with).toEqual({ ref: '${{ github.event.pull_request.head.sha }}', path: '.action-under-test', 'persist-credentials': false })
    // The post action's other inputs keep their defaults: the job's token, github-actions[bot] and GitHub's API
    for (const post of [first, second]) {
      expect(post.uses).toBe('./.action-under-test/post')
      expect(post.with).toEqual({ 'result-id': '${{ needs.review.outputs.result-id }}', 'code-scanning': 'false' })
    }
    expect(checkFirst).toMatchObject({ env: check, run: '.action-under-test/tests/self-test.sh first' })
    expect(checkSecond).toMatchObject({ env: check, run: '.action-under-test/tests/self-test.sh again' })
    const script = new URL('./self-test.sh', import.meta.url)
    expect(existsSync(script)).toBe(true)
    expect(statSync(script).mode & 0o111).not.toBe(0)
  })

  it('names no secret and no expression inside a script', () => {
    expect(mentionsOfSecrets(tests)).toEqual([])
    for (const { job, step } of stepsOf(tests)) {
      expect(step.run ?? '', job).not.toContain('${{')
    }
    expect(text).not.toContain('secrets.')
  })

  it('pins each action by a commit, and marks each local use, the four paths it runs', () => {
    expectEveryUsesIsPinnedOrOwn(source, own)
    for (const value of usesOfTheFile(source).map(({ value }) => value).filter(value => value.startsWith('./'))) {
      expect(own).toContain(value)
    }
    expect(existsSync(new URL('../review/action.yml', import.meta.url))).toBe(true)
    expect(existsSync(new URL('../post/action.yml', import.meta.url))).toBe(true)
  })

  it('keeps no credential in any checkout, and installs Bun with the version it is given', () => {
    for (const { job, step } of stepsOf(tests).filter(({ step }) => step.uses === CHECKOUT)) {
      expect(step.with['persist-credentials'], job).toBe(false)
    }
    const bun = stepsOf(tests).filter(({ step }) => step.uses === SETUP_BUN)
    expect(bun.map(({ job }) => job)).toEqual(['review', 'post', 'post-refusals'])
    for (const { step } of bun) {
      expect(step.with).toEqual({ 'bun-version': '${{ inputs.bun-version }}' })
    }
  })
})

describe('the pin workflow, pin-quorum.yml', () => {
  const { workflow: pinQuorum, document: source } = readWorkflow('pin-quorum.yml')
  const { workflow: ci } = readWorkflow('ci.yml')
  const job = pinQuorum.jobs.pin
  const [checkout, base, write, commit, token, push] = job.steps
  const ON_CHANGE = 'steps.commit.outputs.changed == \'true\''

  /** The commands of a script, one for each line: no comment and no blank line. */
  function commandsOf(step: any): string[] {
    return step.run.split('\n').map((line: string) => line.trim()).filter((line: string) => line !== '' && !line.startsWith('#'))
  }

  it('runs on a pull request against main that changes quorum.pin alone, and grants nothing at the top', () => {
    expect(pinQuorum.on).toEqual({
      pull_request: {
        branches: ['main'],
        paths: ['quorum.pin'],
      },
    })
    expect(pinQuorum.permissions).toEqual({})
  })

  it('has the one job, and gives each pull request a group of its own, which cancels the run it supersedes', () => {
    expect(Object.keys(pinQuorum.jobs)).toEqual(['pin'])
    expect(pinQuorum.concurrency).toEqual({
      group: 'pin-quorum-${{ github.event.pull_request.number }}',
      'cancel-in-progress': true,
    })
  })

  it('runs for a branch of Renovate in this repository alone: its author, its head repository and its head ref, all three', () => {
    expect(job.if).toBe(
      'github.event.pull_request.user.login == \'renovate[bot]\' '
      + '&& github.event.pull_request.head.repo.full_name == github.repository '
      + '&& startsWith(github.event.pull_request.head.ref, \'renovate/\')',
    )
    expect(job['runs-on']).toBe('ubuntu-latest')
    expect(job['timeout-minutes']).toBe(10)
  })

  it('reads the contents and the attestations, as quorum-pin does, and holds no write permission', () => {
    expect(job.permissions).toEqual({ contents: 'read', attestations: 'read' })
    expect(job.permissions).toEqual(ci.jobs['quorum-pin'].permissions)
    expect(holdsAWritePermission(job)).toBe(false)
  })

  it('has the six steps, in the order of the push: check out the head, check out the base, write, commit, token, push', () => {
    expect(job.steps).toHaveLength(6)
    expect(job.steps.map((step: any) => step.id)).toEqual([
      undefined,
      undefined,
      'pin',
      'commit',
      'app-token',
      undefined,
    ])
  })

  it('checks out the head of the pull request, and keeps no credential', () => {
    expect(checkout).toEqual({
      name: 'Checks-out repository',
      uses: CHECKOUT,
      with: {
        ref: '${{ github.event.pull_request.head.sha }}',
        'persist-credentials': false,
      },
    })
    for (const { step } of stepsOf(pinQuorum).filter(({ step }) => step.uses === CHECKOUT)) {
      expect(step.with['persist-credentials']).toBe(false)
    }
  })

  it('checks out the base of the pull request after the head, into a path of its own, and keeps no credential', () => {
    expect(base).toEqual({
      name: 'Checks-out the base, whose scripts run',
      uses: CHECKOUT,
      with: {
        ref: '${{ github.event.pull_request.base.sha }}',
        path: '.pin-base',
        'persist-credentials': false,
      },
    })
    expect(job.steps.indexOf(base)).toBeGreaterThan(job.steps.indexOf(checkout))
  })

  it('writes the digests of the version the head\'s pin holds, which the base\'s read_pin reads, with the base\'s pin.sh and the job\'s token', () => {
    expect(write.env).toEqual({ GH_TOKEN: '${{ github.token }}' })
    expect(commandsOf(write)).toEqual([
      'set -euo pipefail',
      '. .pin-base/scripts/pin-lib.sh',
      'read_pin quorum.pin',
      '.pin-base/scripts/pin.sh write "$PIN_VERSION"',
      'mv -f .pin-base/quorum.pin quorum.pin',
      'echo "version=$PIN_VERSION" >> "$GITHUB_OUTPUT"',
    ])
    expect(existsSync(new URL('../scripts/pin-lib.sh', import.meta.url))).toBe(true)
    expect(existsSync(new URL('../scripts/pin.sh', import.meta.url))).toBe(true)
  })

  it('runs no script of the pull request\'s head: each script it names is the base\'s, and no step is a local action', () => {
    const named = stepsOf(pinQuorum).flatMap(({ step }) => step.run?.match(/[\w./-]*\bscripts\/[\w.-]+/g) ?? [])
    expect(named).toEqual([
      '.pin-base/scripts/pin-lib.sh',
      '.pin-base/scripts/pin.sh',
    ])
    for (const { step } of stepsOf(pinQuorum)) {
      expect(step.uses ?? '', 'a local action').not.toMatch(/^\.\.?(?:\/|$)/)
    }
    // the commit and the push run git alone, and every other command of the write step is one of the base's or a builtin
    expect(commandsOf(commit).filter(command => !/^(?:set |if |fi$|exit |echo |git )/.test(command))).toEqual([])
    expect(commandsOf(push)).toEqual([push.run])
    expect(push.run).toMatch(/^git /)
  })

  it('commits quorum.pin alone, stops when it has nothing to write, and commits as github-actions[bot], with no hook of the checkout', () => {
    expect(commit.env).toEqual({ PIN_VERSION: '${{ steps.pin.outputs.version }}' })
    expect(commandsOf(commit)).toEqual([
      'set -euo pipefail',
      'git add -- quorum.pin',
      'if git diff --cached --quiet; then',
      'echo "Nothing to write: quorum.pin holds the digests of quorum ${PIN_VERSION}"',
      'echo "changed=false" >> "$GITHUB_OUTPUT"',
      'exit 0',
      'fi',
      'git config user.name "github-actions[bot]"',
      'git config user.email "41898282+github-actions[bot]@users.noreply.github.com"',
      'git -c core.hooksPath=/dev/null commit --message "chore: pin quorum ${PIN_VERSION}\'s binaries by their digests"',
      'echo "changed=true" >> "$GITHUB_OUTPUT"',
    ])
  })

  it('mints the token of the App once there is a commit to push, pinned, for the contents alone', () => {
    expect(token.if).toBe(ON_CHANGE)
    expect(token.uses).toBe('actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc')
    expect(token.with).toEqual({
      'client-id': '${{ secrets.APP_CLIENT_ID }}',
      'private-key': '${{ secrets.APP_PRIVATE_KEY }}',
      'permission-contents': 'write',
    })
    expect(Object.keys(token.with).filter(name => name.startsWith('permission-'))).toEqual(['permission-contents'])
  })

  it('pushes the commit to the head ref with the token, both taken from env, with no hook of the checkout, only when there is one', () => {
    expect(push.if).toBe(ON_CHANGE)
    expect(push.env).toEqual({
      APP_TOKEN: '${{ steps.app-token.outputs.token }}',
      HEAD_REF: '${{ github.event.pull_request.head.ref }}',
    })
    expect(push.run).toBe('git -c core.hooksPath=/dev/null push "https://x-access-token:${APP_TOKEN}@github.com/${GITHUB_REPOSITORY}.git" "HEAD:refs/heads/${HEAD_REF}"')
  })

  it('names the secrets of the App on the token step alone, and no expression inside a script', () => {
    expect(mentionsOfSecrets(pinQuorum)).toEqual(['secrets.APP_CLIENT_ID', 'secrets.APP_PRIVATE_KEY'])
    expect(mentionsOfSecrets(token)).toEqual(['secrets.APP_CLIENT_ID', 'secrets.APP_PRIVATE_KEY'])
    for (const { step } of stepsOf(pinQuorum)) {
      expect(step.run ?? '').not.toContain('${{')
    }
  })

  it('pins each action by a commit, with its version', () => {
    expectEveryUsesIsPinnedOrOwn(source, [])
    expect(usesOfTheFile(source)).toEqual([
      { value: CHECKOUT, comment: ' v7.0.1' },
      { value: CHECKOUT, comment: ' v7.0.1' },
      { value: 'actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc', comment: ' v3.4.0' },
    ])
  })
})
