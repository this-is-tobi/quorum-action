import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { fixtureDigest, makeSandbox, pinLines, pinText, TARGETS } from './fakes.ts'
import type { RunResult, Sandbox, SandboxOptions, Target } from './fakes.ts'

const DECOY = '1'.repeat(64)
const DIGEST = fixtureDigest()
const RELEASE = 'https://github.com/this-is-tobi/quorum/releases/download'
const SHA_WORDS = '::error::The SHA-256 of the quorum binary could not be computed: install sha256sum or shasum.'

const WORDS = {
  version: '::error::quorum-version must be three numbers separated by dots, such as 0.21.0.',
  pin: '::error::quorum.pin is not one quorum-action writes.',
  digest: (target: string) => `::error::The quorum binary's SHA-256 is not the one quorum.pin holds for ${target}: nothing was installed.`,
  attestation: (version: string, target: string) => `::error::The quorum ${version} binary for ${target} has no build attestation of this-is-tobi/quorum's cd.yml: nothing was installed.`,
  download: (version: string, target: string) => `::error::The quorum ${version} binary for ${target} could not be downloaded: nothing was installed.`,
  curl: 'curl: (22) The requested URL returned error: 404',
  noGh: '::error::pin.sh needs the GitHub CLI to verify a build attestation: install gh.',
  usage: '::error::usage: pin.sh write <version>, or pin.sh check',
}

/** A binary of its own for each target, so that a digest taken from the wrong file shows. */
const BINARIES = Object.fromEntries(TARGETS.map(target => [target, `#!/bin/sh\nprintf 'quorum from %s\\n' '${target}'\n`])) as Record<Target, string>
const DIGESTS = Object.fromEntries(TARGETS.map(target => [
  target,
  createHash('sha256').update(BINARIES[target]).digest('hex'),
])) as Record<Target, string>

const sandboxes: Sandbox[] = []

function sandbox(options: SandboxOptions = {}): Sandbox {
  const made = makeSandbox(options)
  mkdirSync(tmpOf(made))
  sandboxes.push(made)
  return made
}

/** Where pin.sh makes its temporary directory, so that what it leaves behind shows. */
function tmpOf(sb: Sandbox): string {
  return join(sb.runnerTemp, 'tmp')
}

function pin(sb: Sandbox, args: string[]): RunResult {
  return sb.run('pin.sh', {
    TMPDIR: tmpOf(sb),
  }, args)
}

function pinPath(sb: Sandbox): string {
  return join(sb.root, 'quorum.pin')
}

/** Decision 20's format, written out here and not by the harness's `pinText`. */
function pinFile(digestOf: (target: Target) => string, version = '0.21.0'): string {
  return [
    '# quorum.pin: the quorum release this commit of quorum-action runs, and the SHA-256 of each binary.',
    '# renovate: datasource=github-release-attachments depName=this-is-tobi/quorum',
    ...TARGETS.map(target => `${target} ${version} ${digestOf(target)}`),
    '',
  ].join('\n')
}

function checked(target: string, version = '0.21.0'): string {
  return `quorum.pin: ${target} ${version}, its SHA-256 and attestation checked`
}

function attestationCall(target: string): unknown[] {
  return [
    'attestation',
    'verify',
    expect.stringMatching(new RegExp(`/quorum-${target}$`)),
    '--repo',
    'this-is-tobi/quorum',
    '--signer-workflow',
    'this-is-tobi/quorum/.github/workflows/cd.yml',
    '--source-ref',
    'refs/heads/main',
    '--deny-self-hosted-runners',
  ]
}

function stderrLines(result: RunResult): string[] {
  return result.stderr.trim().split('\n')
}

/** Nothing of a run is left but the pin and the scripts: no temporary file in the root, nothing in the temporary directory. */
function expectNothingLeft(sb: Sandbox): void {
  expect(readdirSync(tmpOf(sb))).toEqual([])
  expect(readdirSync(sb.root).sort()).toEqual(existsSync(pinPath(sb))
    ? ['quorum.pin', 'scripts']
    : ['scripts'])
}

function expectRefusedBeforeAnyDownload(sb: Sandbox, result: RunResult, words: string): void {
  expect(result.status).toBe(1)
  expect(result.stdout).toBe('')
  expect(stderrLines(result)).toEqual([words])
  expect(sb.calls('curl')).toEqual([])
  expect(sb.calls('gh')).toEqual([])
  expectNothingLeft(sb)
}

afterEach(() => {
  for (const made of sandboxes.splice(0)) {
    made.cleanup()
  }
})

describe('pin.sh: its arguments', () => {
  it.each([
    ['no command', []],
    [
      'an unknown command',
      ['bogus'],
    ],
    [
      'write with no version',
      ['write'],
    ],
    [
      'write with two versions',
      ['write', '0.22.0', '0.23.0'],
    ],
    [
      'check with an argument',
      ['check', '0.21.0'],
    ],
  ])('refuses %s with its usage, before any download', (_name, args) => {
    const sb = sandbox()
    expectRefusedBeforeAnyDownload(sb, pin(sb, args), WORDS.usage)
    expect(readFileSync(pinPath(sb), 'utf8')).toBe(pinText(pinLines(DIGEST)))
  })

  it.each([
    [
      'write',
      ['write', '0.22.0'],
    ],
    [
      'check',
      ['check'],
    ],
  ])('refuses %s, before any download, when gh is not there', (_name, args) => {
    const sb = sandbox({ gh: false })
    expectRefusedBeforeAnyDownload(sb, pin(sb, args), WORDS.noGh)
  })
})

describe('pin.sh write', () => {
  const old = pinText(pinLines(DECOY, '0.20.0'))

  it('writes the format of Decision 20 over the old pin, with the version it is given', () => {
    const sb = sandbox({ pin: old })
    const result = pin(sb, ['write', '0.22.0'])
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(readFileSync(pinPath(sb), 'utf8')).toBe(pinFile(() => DIGEST, '0.22.0'))
    expect(statSync(pinPath(sb)).mode & 0o777).toBe(0o644)
    expectNothingLeft(sb)
  })

  it('takes the digest of each target\'s own binary, in the pin\'s order', () => {
    const sb = sandbox({ pin: old, binaries: BINARIES })
    expect(pin(sb, ['write', '0.22.0']).status).toBe(0)
    expect(readFileSync(pinPath(sb), 'utf8')).toBe(pinFile(target => DIGESTS[target], '0.22.0'))
  })

  it('downloads and verifies each target\'s binary of that version, in the temporary directory', () => {
    const sb = sandbox({ pin: old })
    expect(pin(sb, ['write', '0.22.0']).status).toBe(0)
    const downloads = sb.calls('curl')
    expect(downloads.map(call => call.at(-1))).toEqual(TARGETS.map(target => `${RELEASE}/v0.22.0/quorum-${target}`))
    for (const call of downloads) {
      expect(call.slice(0, 6)).toEqual([
        '--proto',
        '=https',
        '--tlsv1.2',
        '-fsSL',
        '--retry',
        '3',
      ])
      expect(call[7]!.startsWith(tmpOf(sb))).toBe(true)
    }
    expect(sb.calls('gh')).toEqual(TARGETS.map(attestationCall))
    expect(sb.calls('sha256sum')).toHaveLength(4)
  })

  it('prints neither gh\'s words nor the token', () => {
    const sb = sandbox({ pin: old })
    const result = pin(sb, ['write', '0.22.0'])
    expect(result.stdout + result.stderr).not.toContain('sentinel-gh-output')
    expect(result.stdout + result.stderr).not.toContain('test-token')
  })

  it.each([
    ['no pin', null],
    ['a pin that is not one', 'not a pin\n'],
  ])('writes it where there is %s: it never reads the old pin', (_name, content) => {
    const sb = sandbox({ pin: content })
    expect(pin(sb, ['write', '0.21.0']).status).toBe(0)
    expect(readFileSync(pinPath(sb), 'utf8')).toBe(pinFile(() => DIGEST))
    expectNothingLeft(sb)
  })

  it('writes a pin that check accepts', () => {
    const sb = sandbox({ pin: old })
    expect(pin(sb, ['write', '0.21.0']).status).toBe(0)
    const result = pin(sb, ['check'])
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(`${TARGETS.map(target => checked(target)).join('\n')}\n`)
  })

  it.each([
    '0.21',
    'v0.22.0',
    '',
    '0.22.0; rm -rf',
    '0.22.0\n0.23.0',
  ])('refuses the version %j with its words, before any download, and leaves the old pin', (version) => {
    const sb = sandbox({ pin: old })
    expectRefusedBeforeAnyDownload(sb, pin(sb, ['write', version]), WORDS.version)
    expect(readFileSync(pinPath(sb), 'utf8')).toBe(old)
  })

  it('leaves the old pin byte for byte when the attestation of a later target is refused', () => {
    const sb = sandbox({
      pin: old,
      gh: { exit: 1, target: 'darwin-x64' },
    })
    const result = pin(sb, ['write', '0.22.0'])
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(stderrLines(result)).toEqual([
      WORDS.attestation('0.22.0', 'darwin-x64'),
    ])
    expect(sb.calls('curl')).toHaveLength(3)
    expect(readFileSync(pinPath(sb), 'utf8')).toBe(old)
    expectNothingLeft(sb)
  })

  it('leaves the old pin byte for byte when a digest cannot be computed', () => {
    const sb = sandbox({ pin: old, digestTools: [] })
    const result = pin(sb, ['write', '0.22.0'])
    expect(result.status).toBe(1)
    expect(stderrLines(result)).toEqual([SHA_WORDS])
    expect(readFileSync(pinPath(sb), 'utf8')).toBe(old)
    expectNothingLeft(sb)
  })

  it('leaves the old pin byte for byte when a download fails', () => {
    const sb = sandbox({ pin: old, curlExit: 22 })
    const result = pin(sb, ['write', '0.22.0'])
    expect(result.status).toBe(1)
    expect(stderrLines(result)).toEqual([
      WORDS.curl,
      WORDS.download('0.22.0', 'linux-x64'),
    ])
    expect(readFileSync(pinPath(sb), 'utf8')).toBe(old)
    expectNothingLeft(sb)
  })
})

describe('pin.sh check', () => {
  it('passes and prints one line for each target, in the pin\'s order', () => {
    const sb = sandbox()
    const result = pin(sb, ['check'])
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(`${TARGETS.map(target => checked(target)).join('\n')}\n`)
    expectNothingLeft(sb)
  })

  it('leaves quorum.pin as it was', () => {
    const sb = sandbox()
    expect(pin(sb, ['check']).status).toBe(0)
    expect(readFileSync(pinPath(sb), 'utf8')).toBe(pinText(pinLines(DIGEST)))
  })

  it('downloads each pinned target\'s binary of the pin\'s version, and verifies it as Decision 15 says', () => {
    const sb = sandbox({
      binaryVersion: '0.22.1',
      pin: pinText(pinLines(fixtureDigest('0.22.1'), '0.22.1')),
    })
    const result = pin(sb, ['check'])
    expect(result.status).toBe(0)
    expect(result.stdout.trim().split('\n')).toEqual(TARGETS.map(target => checked(target, '0.22.1')))
    const downloads = sb.calls('curl')
    expect(downloads.map(call => call.at(-1))).toEqual(TARGETS.map(target => `${RELEASE}/v0.22.1/quorum-${target}`))
    expect(downloads.every(call => call[7]!.startsWith(tmpOf(sb)))).toBe(true)
    expect(sb.calls('gh')).toEqual(TARGETS.map(attestationCall))
    expect(sb.calls('sha256sum')).toHaveLength(4)
  })

  it('compares each target\'s binary with that target\'s digest', () => {
    const sb = sandbox({
      binaries: BINARIES,
      pin: pinFile(target => DIGESTS[target]),
    })
    expect(pin(sb, ['check']).status).toBe(0)
  })

  it('prints neither gh\'s words nor the token', () => {
    const sb = sandbox()
    const result = pin(sb, ['check'])
    expect(result.stdout + result.stderr).not.toContain('sentinel-gh-output')
    expect(result.stdout + result.stderr).not.toContain('test-token')
  })

  it('stops at the first digest that differs, with Decision 15\'s words and exit 1', () => {
    const lines = pinLines(DIGEST)
    const sb = sandbox({
      pin: pinText([
        lines[0]!,
        lines[1]!,
        `darwin-x64 0.21.0 ${DECOY}`,
        lines[3]!,
      ]),
    })
    const result = pin(sb, ['check'])
    expect(result.status).toBe(1)
    expect(result.stdout).toBe(`${checked('linux-x64')}\n${checked('linux-arm64')}\n`)
    expect(stderrLines(result)).toEqual([
      WORDS.digest('darwin-x64'),
    ])
    expect(sb.calls('curl')).toHaveLength(3)
    expectNothingLeft(sb)
  })

  it('checks the digest before the attestation', () => {
    const sb = sandbox({
      pin: pinText(pinLines(DECOY)),
      gh: { exit: 1 },
    })
    const result = pin(sb, ['check'])
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(stderrLines(result)).toEqual([
      WORDS.digest('linux-x64'),
    ])
    expect(sb.calls('gh')).toEqual([])
  })

  it('stops at the first attestation that is refused, with Decision 15\'s words and exit 1', () => {
    const sb = sandbox({
      gh: { exit: 1, target: 'linux-arm64' },
    })
    const result = pin(sb, ['check'])
    expect(result.status).toBe(1)
    expect(result.stdout).toBe(`${checked('linux-x64')}\n`)
    expect(stderrLines(result)).toEqual([
      WORDS.attestation('0.21.0', 'linux-arm64'),
    ])
    expect(result.stdout + result.stderr).not.toContain('sentinel-gh-output')
    expect(sb.calls('curl')).toHaveLength(2)
    expect(sb.calls('gh')).toHaveLength(2)
    expectNothingLeft(sb)
  })

  it('fails with its words when a download fails', () => {
    const sb = sandbox({ curlExit: 22 })
    const result = pin(sb, ['check'])
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(stderrLines(result)).toEqual([
      WORDS.curl,
      WORDS.download('0.21.0', 'linux-x64'),
    ])
    expectNothingLeft(sb)
  })

  it('fails with the words of the digest when none can be computed', () => {
    const sb = sandbox({ digestTools: [] })
    const result = pin(sb, ['check'])
    expect(result.status).toBe(1)
    expect(stderrLines(result)).toEqual([SHA_WORDS])
    expectNothingLeft(sb)
  })

  it.each([
    [
      'a target missing',
      (lines: string[]) => lines.slice(0, 3),
    ],
    [
      'two versions',
      (lines: string[]) => [
        ...lines.slice(0, 3),
        `darwin-arm64 0.21.1 ${DIGEST}`,
      ],
    ],
    [
      'a line of something else',
      (lines: string[]) => [...lines, 'windows-x64 0.21.0 nothing'],
    ],
    [
      'an upper-case digest',
      (lines: string[]) => [
        ...lines.slice(0, 3),
        `darwin-arm64 0.21.0 ${DIGEST.toUpperCase()}`,
      ],
    ],
  ])('refuses a pin with %s, with the pin\'s words, before any download', (_name, change) => {
    const sb = sandbox({
      pin: pinText(change(pinLines(DIGEST))),
    })
    expectRefusedBeforeAnyDownload(sb, pin(sb, ['check']), WORDS.pin)
  })

  it.each([
    ['no file', null],
    ['an empty file', ''],
  ])('refuses a pin that is %s, with the pin\'s words, before any download', (_name, content) => {
    const sb = sandbox({ pin: content })
    expectRefusedBeforeAnyDownload(sb, pin(sb, ['check']), WORDS.pin)
  })

  it('never sources the pin', () => {
    const sb = sandbox()
    const sentinel = join(sb.runnerTemp, 'sourced')
    writeFileSync(pinPath(sb), pinText([
      ...pinLines(DIGEST),
      `$(touch ${sentinel})`,
    ]))
    expectRefusedBeforeAnyDownload(sb, pin(sb, ['check']), WORDS.pin)
    expect(existsSync(sentinel)).toBe(false)
  })
})

describe('renovate.json', () => {
  const renovate = JSON.parse(readFileSync(new URL('../renovate.json', import.meta.url), 'utf8'))

  it('reads the target and the version of each line of quorum.pin, as pin.sh writes it, and not its digest, which pin-quorum.yml writes', () => {
    const [manager, ...others] = renovate.customManagers
    expect(others).toEqual([])
    expect(manager.managerFilePatterns).toEqual(['/^quorum\\.pin$/'])
    const [pattern, ...patterns] = manager.matchStrings
    expect(patterns).toEqual([])
    for (const text of [
      readFileSync(new URL('../quorum.pin', import.meta.url), 'utf8'),
      pinFile(() => DIGEST),
    ]) {
      const lines = [
        ...text.matchAll(new RegExp(pattern, 'g')),
      ].map(match => ({ ...match.groups }))
      expect(lines).toEqual(TARGETS.map(target => ({
        target,
        currentValue: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      })))
    }
  })

  it('ignores the commits of github-actions[bot], the email pin-quorum.yml commits with, so that Renovate keeps rebasing its branch', () => {
    const workflow = readFileSync(new URL('../.github/workflows/pin-quorum.yml', import.meta.url), 'utf8')
    const [, email] = workflow.match(/git config user\.email "([^"]+)"/) ?? []
    expect(email).toBe('41898282+github-actions[bot]@users.noreply.github.com')
    expect(renovate.gitIgnoredAuthors).toEqual([email])
  })

  it('takes a bump of review.yml as fix: the rule for the caller\'s files comes after the chore rule of this repository\'s workflows', () => {
    const rules: any[] = renovate.packageRules
    const chore = rules.findIndex(rule => rule.semanticCommitType === 'chore' && rule.matchFileNames.includes('.github/workflows/**'))
    const fix = rules.findIndex(rule => rule.semanticCommitType === 'fix' && rule.matchManagers.includes('github-actions'))
    expect(chore).toBeGreaterThan(-1)
    expect(fix).toBeGreaterThan(chore)
    expect(rules[fix].matchFileNames).toEqual([
      'action.yml',
      'review/action.yml',
      'post/action.yml',
      '.github/workflows/review.yml',
    ])
  })
})
