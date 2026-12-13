/* eslint-disable no-template-curly-in-string -- these strings are GitHub expressions, as the workflows write them, not template literals */
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'
import { parse } from 'yaml'

/**
 * The README says what the actions and the reusable workflow take and give, so the tests read their names, defaults and
 * permissions from the files themselves and hold the README to them. Nothing here lists a name of its own.
 */
const ROOT = new URL('../', import.meta.url)

/** A file of the repository as text, or an empty text when it is not there, so that a missing file fails each test that needs it. */
function readText(path: string): string {
  const url = new URL(path, ROOT)
  return existsSync(url)
    ? readFileSync(url, 'utf8')
    : ''
}

const readme = readText('README.md')
const security = readText('SECURITY.md')
const workflowText = readText('.github/workflows/review.yml')
const workflow = parse(workflowText)
const call = workflow.on.workflow_call
const actions: Record<string, any> = {
  setup: parse(readText('action.yml')),
  review: parse(readText('review/action.yml')),
  post: parse(readText('post/action.yml')),
}

// -- Markdown, read as the README is: headings, tables and fenced blocks ------------------------------------------------

const FENCE = /^\s*(?:```|~~~)/

/** The lines of a markdown text, each with whether it is inside a code fence, the fence's own lines included. */
function linesOf(markdown: string): { text: string, fenced: boolean }[] {
  let open = false
  return markdown.split('\n').map((text) => {
    const edge = FENCE.test(text)
    const fenced = open || edge
    if (edge) open = !open
    return { text, fenced }
  })
}

/** What a heading of this level and title holds, down to the next heading of its level or a higher one. */
function sectionOf(markdown: string, level: number, title: string): string {
  const lines = linesOf(markdown)
  const start = lines.findIndex(({ text, fenced }) => !fenced && text === `${'#'.repeat(level)} ${title}`)
  if (start === -1) return ''
  const rest = lines.slice(start + 1)
  const next = rest.findIndex(({ text, fenced }) => !fenced && /^#{1,6} /.test(text) && text.indexOf(' ') <= level)
  const own = next === -1
    ? rest
    : rest.slice(0, next)
  return own.map(({ text }) => text).join('\n')
}

interface Table { header: string[], rows: string[][] }

function cellsOf(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
}

/** Every table of a markdown text: a run of lines that start with a pipe, the header first and the separator second. */
function tablesOf(markdown: string): Table[] {
  const tables: Table[] = []
  let run: string[] = []
  const close = (): void => {
    if (run.length >= 2) {
      tables.push({
        header: cellsOf(run[0]!),
        rows: run.slice(2).map(cellsOf),
      })
    }
    run = []
  }
  for (const { text, fenced } of linesOf(markdown)) {
    if (!fenced && text.startsWith('|')) run.push(text)
    else close()
  }
  close()
  return tables
}

/** A cell that is one code span, such as `name`, read as the name it holds. */
function nameOf(cell: string): string {
  return /^`([^`]+)`$/.exec(cell)?.[1] ?? cell
}

/** The YAML blocks of the README, as text. */
function yamlBlocks(): string[] {
  const blocks = readme.matchAll(/^```ya?ml\n([\s\S]*?)^```/gm)
  return Array.from(blocks, ([, block]) => block!)
}

/** A value made on first use, so that a test fails alone when what it reads is missing, and not the whole file with it. */
function lazy<T>(make: () => T): () => T {
  let made: { value: T } | undefined
  return () => {
    made ??= {
      value: make(),
    }
    return made.value
  }
}

function blockWith(needle: string): string {
  const block = yamlBlocks().find(text => text.includes(needle))
  expect(block, `a YAML block with ${needle}`).toBeDefined()
  return block!
}

// -- The tables ---------------------------------------------------------------------------------------------------------

/** How a default is written in a table: a dash for none, else a code span. */
function defaultCell(value: unknown): string {
  return value === undefined || value === ''
    ? '-'
    : `\`${String(value)}\``
}

/**
 * The table of this section headed `header` holds one row for each name of `source`, in the file's order, and each row's default
 * is the file's. A source with no names has no such table.
 */
function expectTable(section: string, header: string, names: string[], defaults?: Record<string, unknown>): void {
  const table = tablesOf(section).find(({ header: [first] }) => first === header)
  if (names.length === 0) {
    expect(table, `a table headed ${header}, where the file has none`).toBeUndefined()
    return
  }
  expect(table, `a table headed ${header}`).toBeDefined()
  expect(table!.rows.map(([cell]) => nameOf(cell!))).toEqual(names)
  for (const [name, expected] of Object.entries(defaults ?? {})) {
    const column = table!.header.indexOf('Default')
    expect(column, 'a Default column').toBeGreaterThan(0)
    const row = table!.rows.find(([cell]) => nameOf(cell!) === name)!
    expect(row[column], `${name}'s default`).toBe(defaultCell(expected))
  }
}

function defaultsOf(inputs: Record<string, any>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(inputs).map(([name, input]) => [name, input.default]))
}

describe('the README\'s tables', () => {
  describe('"Settings", for the reusable workflow', () => {
    const settings = sectionOf(readme, 2, 'Settings')

    it('lists every input of the workflow with its default', () => {
      expectTable(settings, 'Input', Object.keys(call.inputs), defaultsOf(call.inputs))
    })

    it('lists every output of the workflow', () => {
      expectTable(settings, 'Output', Object.keys(call.outputs))
    })

    it('lists every secret of the workflow', () => {
      expectTable(settings, 'Secret', Object.keys(call.secrets))
    })

    it('lists every variable the workflow reads, in the order it reads them', () => {
      const read = Array.from(workflowText.matchAll(/\bvars\.([A-Z0-9_]+)/g), ([, name]) => name!)
      const variables = Array.from(new Set(read))
      expect(variables.length).toBeGreaterThan(0)
      expectTable(settings, 'Variable', variables)
    })
  })

  describe('"The actions"', () => {
    const section = sectionOf(readme, 2, 'The actions')

    for (const name of ['setup', 'review', 'post']) {
      describe(`${name}`, () => {
        const own = sectionOf(section, 3, `\`${name}\``)

        it('lists every input with its default', () => {
          expectTable(own, 'Input', Object.keys(actions[name].inputs), defaultsOf(actions[name].inputs))
        })

        it('lists every output, or has no table of them when it gives none', () => {
          expectTable(own, 'Output', Object.keys(actions[name].outputs ?? {}))
        })
      })
    }
  })

  it('"Permissions" lists, for each job of the workflow, exactly the permissions the job holds', () => {
    const table = tablesOf(sectionOf(readme, 2, 'Permissions')).find(({ header: [first] }) => first === 'Job')
    expect(table, 'a table headed Job').toBeDefined()
    for (const job of ['review', 'post']) {
      const row = table!.rows.find(([cell]) => nameOf(cell!) === job)
      expect(row, `a row for the ${job} job`).toBeDefined()
      const held = [
        ...row![1]!.matchAll(/`([\w-]+: \w+)`/g),
      ].map(([, pair]) => pair)
      expect(held.sort()).toEqual(Object.entries<string>(workflow.jobs[job].permissions).map(([key, value]) => `${key}: ${value}`).sort())
    }
  })
})

// -- The workflows the README shows -------------------------------------------------------------------------------------

describe('the README\'s form 1, the reusable workflow', () => {
  const form = lazy(() => {
    const block = blockWith('review.yml@')
    return {
      block,
      caller: parse(block),
    }
  })

  it('calls review.yml by a commit and a version comment, and never writes a commit it cannot know', () => {
    const { block, caller } = form()
    expect(caller.jobs.quorum.uses).toBe('this-is-tobi/quorum-action/.github/workflows/review.yml@<commit>')
    expect(block).toMatch(/review\.yml@<commit> # v0\.1\.0$/m)
    expect(readme).not.toMatch(/quorum-action[\w./-]*@[0-9a-f]{40}/)
  })

  it('shows the command that prints the commit of the version, and `@v0` as the short form', () => {
    expect(readme).toContain('git ls-remote --tags https://github.com/this-is-tobi/quorum-action v0.1.0')
    expect(readme).toMatch(/quorum-action\/\.github\/workflows\/review\.yml@v0\b(?!\.)/)
  })

  it('grants the union of the permissions of the workflow\'s two jobs, and the top none', () => {
    const { caller } = form()
    expect(caller.permissions).toEqual({})
    expect(caller.jobs.quorum.permissions).toEqual({
      ...workflow.jobs.review.permissions,
      ...workflow.jobs.post.permissions,
    })
  })

  it('passes the key as a secret the workflow takes, and runs on pull requests', () => {
    const { caller } = form()
    expect(Object.keys(caller.jobs.quorum.secrets).length).toBeGreaterThan(0)
    for (const secret of Object.keys(caller.jobs.quorum.secrets)) {
      expect(Object.keys(call.secrets)).toContain(secret)
    }
    expect(caller.on.pull_request.types).toEqual([
      'opened',
      'synchronize',
      'reopened',
      'ready_for_review',
    ])
  })

  it('cancels a superseded run, as the workflow\'s own concurrency expects', () => {
    expect(form().caller.concurrency['cancel-in-progress']).toBe(true)
  })
})

describe('the README\'s form 2, the actions', () => {
  const form = lazy(() => {
    const block = blockWith('quorum-action/review@')
    const caller = parse(block)
    return {
      block,
      caller,
      reviewStep: caller.jobs.review.steps.find((step: any) => step.uses?.startsWith('this-is-tobi/quorum-action/review@')),
      postStep: caller.jobs.post.steps.find((step: any) => step.uses?.startsWith('this-is-tobi/quorum-action/post@')),
    }
  })
  const checkout = workflow.jobs.review.steps[0]

  it('calls each action by a commit and a version comment', () => {
    const { block, reviewStep, postStep } = form()
    expect(reviewStep.uses).toBe('this-is-tobi/quorum-action/review@<commit>')
    expect(postStep.uses).toBe('this-is-tobi/quorum-action/post@<commit>')
    expect(block).toMatch(/quorum-action\/review@<commit> # v0\.1\.0$/m)
    expect(block).toMatch(/quorum-action\/post@<commit> # v0\.1\.0$/m)
  })

  it('gives each job the permissions the workflow gives it', () => {
    const { caller } = form()
    expect(caller.permissions).toEqual({})
    expect(caller.jobs.review.permissions).toEqual(workflow.jobs.review.permissions)
    expect(caller.jobs.post.permissions).toEqual(workflow.jobs.post.permissions)
  })

  it('checks out the base as the workflow does, by the same pinned action', () => {
    const own = form().caller.jobs.review.steps.find((step: any) => step.uses?.startsWith('actions/checkout@'))
    expect(own.uses).toBe(checkout.uses)
    expect(own.with).toEqual(checkout.with)
  })

  it('passes only inputs the actions take, and hands the result over by the review step\'s output', () => {
    const { caller, reviewStep, postStep } = form()
    for (const [step, name] of [
      [reviewStep, 'review'],
      [postStep, 'post'],
    ] as const) {
      for (const input of Object.keys(step.with)) {
        expect(Object.keys(actions[name].inputs), `${name}'s input ${input}`).toContain(input)
      }
    }
    expect(reviewStep.id).toBe('review')
    expect(caller.jobs.review.outputs['result-id']).toBe('${{ steps.review.outputs.result-id }}')
    expect(Object.keys(actions.review.outputs)).toContain('result-id')
    expect(postStep.with['result-id']).toBe('${{ needs.review.outputs.result-id }}')
    expect(caller.jobs.post.needs).toBe('review')
  })

  it('skips a fork\'s pull request, as the review action and the workflow do', () => {
    expect(form().caller.jobs.review.if).toContain('github.event.pull_request.head.repo.full_name == github.repository')
  })
})

// -- The words the README quotes ----------------------------------------------------------------------------------------

describe('the lines the README quotes as the Action\'s own', () => {
  const files = [
    'scripts/check-job.sh',
    'scripts/install.sh',
    'scripts/pin-lib.sh',
    'scripts/review.sh',
    'scripts/post.sh',
    'scripts/summary.sh',
    'scripts/outcome.sh',
    'action.yml',
    'review/action.yml',
    'post/action.yml',
    '.github/workflows/review.yml',
  ].map(readText).join('\n')
  // post.sh writes its one number from its constant, as `$MAX_COMMENTS`
  const sources = files.replaceAll('$MAX_COMMENTS', /readonly MAX_COMMENTS=(\d+)/.exec(files)?.[1] ?? '$MAX_COMMENTS')

  const own = tablesOf(sectionOf(sectionOf(readme, 2, 'Troubleshooting'), 3, 'The Action\'s lines'))

  it('has tables of them, each row a line and what to do about it', () => {
    expect(own.length).toBeGreaterThan(0)
    for (const { header, rows } of own) {
      expect(header.slice(0, 2)).toEqual(['Line', 'What to do'])
      expect(rows.length).toBeGreaterThan(0)
    }
  })

  it('writes each line as a script or a YAML file of the Action writes it, but for the values in <angle brackets>', () => {
    expect(own.length).toBeGreaterThan(0)
    for (const { rows } of own) {
      for (const [cell] of rows) {
        const spans = [
          ...cell!.matchAll(/`([^`]+)`/g),
        ].map(([, span]) => span!)
        expect(spans.length, `a code span in ${cell}`).toBeGreaterThan(0)
        for (const fragment of spans.flatMap(span => span.split(/<[^>]+>/)).map(part => part.trim()).filter(Boolean)) {
          expect(sources.includes(fragment), `"${fragment}" is in no file of the Action`).toBe(true)
        }
      }
    }
  })
})

describe('what the README says of the cap', () => {
  it('names the largest max-comments post.sh takes, and the default the workflow and the action give', () => {
    const largest = /readonly MAX_COMMENTS=(\d+)/.exec(readText('scripts/post.sh'))?.[1]
    expect(largest).toBeDefined()
    expect(readme).toContain(`1 to ${largest}`)
    expect(String(call.inputs['max-comments'].default)).toBe(String(actions.post.inputs['max-comments'].default))
    expect(readme).toContain(`${call.inputs['max-comments'].default} by default`)
  })
})

describe('what the README\'s Limits and summaries say of the code', () => {
  const limits = sectionOf(readme, 2, 'Limits')
  const upload = actions.review.runs.steps.find((step: any) => step.id === 'upload')

  it('says the result lives one day, as the review action keeps it, so that a re-run after a day reviews again', () => {
    expect(upload.with['retention-days']).toBe(1)
    expect(upload.with.name).toBe('quorum-result-${{ github.run_attempt }}')
    expect(readme.match(/The review's result lives one day: within a day, re-run the failed jobs; after that, re-run all jobs, which reviews again\./g)).toHaveLength(2)
    expect(readme).toContain('within a day of the review')
  })

  it('says form 1 skips a draft, a fork and any other event at the job\'s `if`, with no notice, and that a missing key alone writes one', () => {
    const condition = workflow.jobs.review.if
    expect(condition).toContain('github.event_name == \'pull_request\'')
    expect(condition).toContain('github.event.pull_request.head.repo.full_name == github.repository')
    expect(condition).toContain('!github.event.pull_request.draft')
    expect(workflow.jobs.post.if).toContain('needs.review.result != \'skipped\'')
    expect(limits).toContain('(`pull_request_target` included) skip both jobs at their `if`, before any step, so they show as skipped with no notice')
    expect(limits).toContain('Only the skip for a missing key')
  })

  it('says form 2\'s actions skip another event and a fork with a notice, and fail on pull_request_target', () => {
    const checks = readText('scripts/check-job.sh')
    expect(checks).toMatch(/if \[ "\$GITHUB_EVENT_NAME" = pull_request_target \]; then\n {2}fail /)
    expect(checks).toMatch(/\$GITHUB_EVENT_NAME" != pull_request \]; then[\s\S]*?\n {2}skip "quorum-action reviews pull requests/)
    expect(checks).toMatch(/"\$\{HEAD_REPOSITORY:-\}" != "\$GITHUB_REPOSITORY" \]; then\n {2}skip "\$WORDS_FORK"/)
    expect(limits).toContain('the actions skip another event and a fork with a notice, and fail on `pull_request_target`')
  })

  it('says Renovate proposes a quorum release with no minimum age, at any time', () => {
    const renovate = JSON.parse(readText('renovate.json'))
    const rule = renovate.packageRules.find((entry: any) => entry.matchDepNames?.includes('this-is-tobi/quorum'))
    expect(rule.minimumReleaseAge).toBeNull()
    expect(rule.schedule).toEqual(['at any time'])
    expect(limits).toContain('Renovate proposes each quorum release at once, with no minimum age')
  })

  it('says the review job\'s summary shows two values, the config file\'s path and the review deadline, which review.sh writes', () => {
    const script = readText('scripts/review.sh')
    expect(script).toContain('config_from=$config')
    expect(script).toContain('printf \'| Config file | %s |\\n\' "$config_from"')
    expect(script).toContain('printf \'| Review deadline | %s |\\n\\n\' "$deadline_from"')
    expect(readme.match(/the config file's path and the review deadline/g)).toHaveLength(2)
  })
})

// -- What a public repository's README and policy hold ------------------------------------------------------------------

describe('the README and the security policy', () => {
  const EMAIL = /[\w.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/i

  it('hold no email address', () => {
    expect(readme).not.toMatch(EMAIL)
    expect(security).not.toMatch(EMAIL)
  })

  it('link to files of the repository that are there', () => {
    for (const [, target] of readme.matchAll(/\]\((?!https?:|#)([^)#]+)(?:#[^)]*)?\)/g)) {
      expect(existsSync(new URL(target!, ROOT)), `${target} is a file of the repository`).toBe(true)
    }
  })

  it('name only actions and workflows of this repository that are there', () => {
    const references = [
      ...readme.matchAll(/this-is-tobi\/quorum-action\/([\w./-]+)@/g),
    ].map(([, path]) => path!)
    expect(references.length).toBeGreaterThan(0)
    for (const path of references) {
      const file = path.endsWith('.yml')
        ? path
        : `${path}/action.yml`
      expect(existsSync(new URL(file, ROOT)), `${path} is ${file}`).toBe(true)
    }
  })

  it('name only `bun run` scripts of package.json', () => {
    const scripts = JSON.parse(readText('package.json')).scripts
    const named = [
      ...readme.matchAll(/bun run ([\w:-]+)/g),
    ].map(([, script]) => script!)
    expect(named.length).toBeGreaterThan(0)
    for (const script of named) {
      expect(Object.keys(scripts), `bun run ${script}`).toContain(script)
    }
  })

  it('send a vulnerability report to the repository\'s private advisories, and the README sends the reader to the policy', () => {
    expect(security).toContain('https://github.com/this-is-tobi/quorum-action/security/advisories/new')
    expect(readme).toContain('(./SECURITY.md)')
  })

  it('say what the policy covers and what it leaves to others', () => {
    expect(security).toMatch(/^## Reporting a vulnerability$/m)
    expect(security).toMatch(/^## Supported versions$/m)
    expect(security).toMatch(/^## Scope$/m)
    expect(security).toContain('quorum.pin')
    expect(security).toMatch(/Out of scope:.*quorum itself/)
  })
})
