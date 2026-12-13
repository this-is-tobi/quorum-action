/* eslint-disable no-template-curly-in-string -- these strings are GitHub expressions, as the workflow writes them, not template literals */
import { existsSync, readFileSync } from 'node:fs'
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

/** Every `uses:` of the file, with the comment that trails it. */
function usesOfTheFile(): { value: string, comment?: string }[] {
  const found: { value: string, comment?: string }[] = []
  visit(document, {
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
