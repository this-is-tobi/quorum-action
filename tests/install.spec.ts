import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { YAML } from 'bun'
import { fixtureDigest, makeSandbox, pinLines, pinText, TARGETS } from './fakes.ts'
import type { Sandbox, SandboxOptions } from './fakes.ts'

const DECOY = '1'.repeat(64)
const DIGEST = fixtureDigest()
const RELEASE = 'https://github.com/this-is-tobi/quorum/releases/download'

const WORDS = {
  runner: '::error::quorum-action runs on Linux and macOS runners, x64 or arm64.',
  version: '::error::quorum-version must be three numbers separated by dots, such as 0.21.0.',
  pin: '::error::quorum.pin is not one quorum-action writes.',
  digest: (target: string) => `::error::The quorum binary's SHA-256 is not the one quorum.pin holds for ${target}: nothing was installed.`,
  noGh: '::error::quorum-action needs the GitHub CLI to verify a quorum release it does not pin: install gh, or leave quorum-version empty.',
  attestation: (version: string, target: string) => `::error::The quorum ${version} binary for ${target} has no build attestation of this-is-tobi/quorum's cd.yml: nothing was installed.`,
}

const sandboxes: Sandbox[] = []

function sandbox(options: SandboxOptions = {}): Sandbox {
  const made = makeSandbox(options)
  sandboxes.push(made)
  return made
}

function expectNothingInstalled(sb: Sandbox): void {
  expect(existsSync(join(sb.installDir, 'quorum'))).toBe(false)
  expect(sb.githubPath()).toBe('')
  expect(sb.githubOutput()).toBe('')
  expect(sb.stepSummary()).toBe('')
}

function expectRefusedBeforeAnyDownload(sb: Sandbox, words: string): void {
  const result = sb.run()
  expect(result.status).toBe(1)
  expect(result.stdout).toBe('')
  expect(result.stderr.trim().split('\n')).toEqual([words])
  expect(sb.calls('curl')).toEqual([])
  expect(sb.calls('gh')).toEqual([])
  expectNothingInstalled(sb)
}

afterEach(() => {
  for (const made of sandboxes.splice(0)) {
    made.cleanup()
  }
})

describe('install.sh: the runner', () => {
  it.each([
    ['Linux', 'X64', 'linux-x64'],
    ['Linux', 'ARM64', 'linux-arm64'],
    ['macOS', 'X64', 'darwin-x64'],
    ['macOS', 'ARM64', 'darwin-arm64'],
  ])('installs the pinned release on %s %s as %s, with that target\'s digest', (os, arch, target) => {
    const digestOf = (name: string): string => name === target
      ? DIGEST
      : DECOY
    const lines = TARGETS.map(name => `${name} 0.21.0 ${digestOf(name)}`)
    const run = sandbox({
      env: { RUNNER_OS: os, RUNNER_ARCH: arch },
      pin: pinText(lines),
    })
    const result = run.run()
    expect(result.status).toBe(0)
    expect(run.githubOutput()).toBe(`quorum-version=0.21.0\ntarget=${target}\n`)
    expect(run.githubPath()).toBe(`${run.installDir}\n`)
    expect(run.calls('curl')[0]!.at(-1)).toBe(`${RELEASE}/v0.21.0/quorum-${target}`)
    expect(statSync(join(run.installDir, 'quorum')).mode & 0o777).toBe(0o755)
  })

  it.each([
    ['Windows', 'X64'],
    ['Linux', 'ARM'],
    ['macOS', 'X86'],
    ['', ''],
  ])('refuses %j %j with its words, before any download', (os, arch) => {
    expectRefusedBeforeAnyDownload(sandbox({
      env: { RUNNER_OS: os, RUNNER_ARCH: arch },
    }), WORDS.runner)
  })
})

describe('install.sh: the version', () => {
  it.each([
    ['0.21', '0.21.0', WORDS.version],
    ['v0.21.0', '0.21.0', WORDS.version],
    ['0.21.0; rm -rf', '0.21.0', WORDS.version],
    ['0.21.0\n0.22.0', '0.21.0', WORDS.version],
    ['', '0.21', WORDS.pin],
  ])('refuses the version %j before any download', (input, pinVersion, words) => {
    const sb = sandbox({
      gh: false,
      env: { INPUT_QUORUM_VERSION: input },
      pin: pinText(pinLines(DIGEST, pinVersion)),
    })
    expectRefusedBeforeAnyDownload(sb, words)
  })

  it('takes the version of the pin when quorum-version is empty', () => {
    const sb = sandbox({
      binaryVersion: '0.22.1',
      pin: pinText(pinLines(fixtureDigest('0.22.1'), '0.22.1')),
    })
    expect(sb.run().status).toBe(0)
    expect(sb.githubOutput()).toContain('quorum-version=0.22.1\n')
    expect(sb.calls('curl')[0]!.at(-1)).toBe(`${RELEASE}/v0.22.1/quorum-linux-x64`)
  })
})

describe('install.sh: the pin', () => {
  it('is parsed with its comments and blank lines skipped', () => {
    const lines = pinLines(DIGEST)
    const sb = sandbox({
      pin: pinText([
        lines[0]!,
        '',
        '# a comment',
        ...lines.slice(1),
        '',
      ]),
    })
    expect(sb.run().status).toBe(0)
    expect(sb.githubOutput()).toBe('quorum-version=0.21.0\ntarget=linux-x64\n')
  })

  it.each([
    [
      'a target twice',
      (lines: string[], digest: string) => [...lines, `linux-x64 0.21.0 ${digest}`],
    ],
    [
      'two versions',
      (lines: string[], digest: string) => [
        ...lines.slice(0, 3),
        `darwin-arm64 0.21.1 ${digest}`,
      ],
    ],
    [
      'an extra line',
      (lines: string[], digest: string) => [...lines, `windows-x64 0.21.0 ${digest}`],
    ],
    [
      'an upper-case digest',
      (lines: string[], digest: string) => [
        ...lines.slice(0, 3),
        `darwin-arm64 0.21.0 ${digest.toUpperCase()}`,
      ],
    ],
    [
      'a target missing',
      (lines: string[]) => lines.slice(0, 3),
    ],
    [
      'a target twice, and another missing',
      (lines: string[]) => [
        lines[0]!,
        lines[0]!,
        lines[2]!,
        lines[3]!,
      ],
    ],
    [
      'a short digest',
      (lines: string[], digest: string) => [
        ...lines.slice(0, 3),
        `darwin-arm64 0.21.0 ${digest.slice(1)}`,
      ],
    ],
    [
      'a v before the version',
      (lines: string[], digest: string) => [
        ...lines.slice(0, 3),
        `darwin-arm64 v0.21.0 ${digest}`,
      ],
    ],
    [
      'a space after the digest',
      (lines: string[], digest: string) => [
        ...lines.slice(0, 3),
        `darwin-arm64 0.21.0 ${digest} `,
      ],
    ],
  ])('refuses a pin with %s', (_name, change) => {
    const sb = sandbox({
      pin: pinText(change(pinLines(DIGEST), DIGEST)),
    })
    expectRefusedBeforeAnyDownload(sb, WORDS.pin)
  })

  it.each([
    ['no file', null],
    ['an empty file', ''],
  ])('refuses a pin that is %s', (_name, pin) => {
    expectRefusedBeforeAnyDownload(sandbox({ pin }), WORDS.pin)
  })

  it('is never sourced', () => {
    const sb = sandbox()
    const sentinel = join(sb.runnerTemp, 'sourced')
    writeFileSync(join(sb.root, 'quorum.pin'), pinText([
      ...pinLines(DIGEST),
      `$(touch ${sentinel})`,
    ]))
    expectRefusedBeforeAnyDownload(sb, WORDS.pin)
    expect(existsSync(sentinel)).toBe(false)
  })
})

describe('install.sh: the SHA-256', () => {
  it('refuses a digest that differs, with nothing on the PATH', () => {
    const sb = sandbox({
      pin: pinText(pinLines(DECOY)),
    })
    const result = sb.run()
    expect(result.status).toBe(1)
    expect(result.stderr.trim().split('\n')).toEqual([
      WORDS.digest('linux-x64'),
    ])
    expectNothingInstalled(sb)
    expect(readdirSync(join(sb.runnerTemp, 'quorum-action'))).toEqual([])
  })

  it('uses sha256sum when it is there', () => {
    const sb = sandbox({
      digestTools: ['sha256sum', 'shasum'],
    })
    expect(sb.run().status).toBe(0)
    expect(sb.calls('sha256sum')).toHaveLength(1)
    expect(sb.calls('shasum')).toEqual([])
  })

  it('uses shasum -a 256 when sha256sum is not there', () => {
    const sb = sandbox({
      digestTools: ['shasum'],
    })
    expect(sb.run().status).toBe(0)
    const [call] = sb.calls('shasum')
    expect(call!.slice(0, 2)).toEqual(['-a', '256'])
    expect(call).toHaveLength(3)
  })

  it('refuses with neither tool, with nothing installed', () => {
    const sb = sandbox({ digestTools: [] })
    const result = sb.run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('The SHA-256 of the quorum binary could not be computed: install sha256sum or shasum.')
    expectNothingInstalled(sb)
  })

  it('does not call gh for the pin\'s own version, named or not', () => {
    for (const input of ['', '0.21.0']) {
      const sb = sandbox({
        gh: false,
        env: { INPUT_QUORUM_VERSION: input },
      })
      expect(sb.run().status).toBe(0)
      expect(sb.calls('gh')).toEqual([])
    }
  })
})

describe('install.sh: a version the pin does not hold', () => {
  const options: SandboxOptions = {
    binaryVersion: '0.19.0',
    env: { INPUT_QUORUM_VERSION: '0.19.0' },
  }

  it('runs gh attestation verify with exactly Decision 15\'s arguments', () => {
    const sb = sandbox(options)
    const result = sb.run()
    expect(result.status).toBe(0)
    const [call, ...others] = sb.calls('gh')
    expect(others).toEqual([])
    expect(call).toEqual([
      'attestation',
      'verify',
      expect.stringMatching(/\/quorum-linux-x64$/) as unknown as string,
      '--repo',
      'this-is-tobi/quorum',
      '--signer-workflow',
      'this-is-tobi/quorum/.github/workflows/cd.yml',
      '--source-ref',
      'refs/heads/main',
      '--deny-self-hosted-runners',
    ])
    expect(call![2]!.startsWith(sb.runnerTemp)).toBe(true)
    expect(sb.calls('curl')[0]!.at(-1)).toBe(`${RELEASE}/v0.19.0/quorum-linux-x64`)
    expect(sb.githubOutput()).toBe('quorum-version=0.19.0\ntarget=linux-x64\n')
  })

  it('prints neither gh\'s words nor the token', () => {
    const sb = sandbox(options)
    const result = sb.run()
    for (const output of [
      result.stdout,
      result.stderr,
      sb.stepSummary(),
    ]) {
      expect(output).not.toContain('sentinel-gh-output')
      expect(output).not.toContain('test-token')
    }
  })

  it('refuses a binary with no attestation, with nothing installed', () => {
    const sb = sandbox({
      ...options,
      gh: { exit: 1 },
    })
    const result = sb.run()
    expect(result.status).toBe(1)
    expect(result.stderr.trim().split('\n')).toEqual([
      WORDS.attestation('0.19.0', 'linux-x64'),
    ])
    expect(result.stdout + result.stderr).not.toContain('sentinel-gh-output')
    expectNothingInstalled(sb)
  })

  it('fails with its words, before any download, when gh is not there', () => {
    expectRefusedBeforeAnyDownload(sandbox({ ...options, gh: false }), WORDS.noGh)
  })
})

describe('install.sh: the download', () => {
  it('calls curl with the design\'s flags and the release URL', () => {
    const sb = sandbox()
    expect(sb.run().status).toBe(0)
    const [call, ...others] = sb.calls('curl')
    expect(others).toEqual([])
    expect(call!.slice(0, 6)).toEqual([
      '--proto',
      '=https',
      '--tlsv1.2',
      '-fsSL',
      '--retry',
      '3',
    ])
    expect(call!.at(-1)).toBe(`${RELEASE}/v0.21.0/quorum-linux-x64`)
    expect(call![6]).toBe('-o')
    expect(call![7]!.startsWith(sb.runnerTemp)).toBe(true)
  })

  it('fails with its words when the download fails, with nothing installed', () => {
    const sb = sandbox({ curlExit: 22 })
    const result = sb.run()
    expect(result.status).toBe(1)
    expect(result.stderr.trim().split('\n')).toEqual([
      'curl: (22) The requested URL returned error: 404',
      '::error::The quorum 0.21.0 binary for linux-x64 could not be downloaded: nothing was installed.',
    ])
    expectNothingInstalled(sb)
  })

  it('leaves only the install directory in its own directory', () => {
    const sb = sandbox()
    expect(sb.run().status).toBe(0)
    expect(readdirSync(join(sb.runnerTemp, 'quorum-action'))).toEqual(['bin'])
    expect(readdirSync(sb.installDir)).toEqual(['quorum'])
  })
})

describe('install.sh: the proof', () => {
  it('writes the summary line, to the step summary and the log, for the pin', () => {
    const sb = sandbox()
    const result = sb.run()
    const line = 'quorum 0.21.0, linux-x64, its SHA-256 the Action\'s pin'
    expect(sb.stepSummary()).toBe(`${line}\n`)
    expect(result.stdout.split('\n')).toContain(line)
  })

  it('writes the summary line, to the step summary and the log, for an attestation', () => {
    const sb = sandbox({
      binaryVersion: '0.19.0',
      env: { INPUT_QUORUM_VERSION: '0.19.0', RUNNER_OS: 'macOS', RUNNER_ARCH: 'ARM64' },
    })
    const result = sb.run()
    const line = 'quorum 0.19.0, darwin-arm64, its attestation verified'
    expect(sb.stepSummary()).toBe(`${line}\n`)
    expect(result.stdout.split('\n')).toContain(line)
  })

  it('refuses a binary that does not print the version it was asked for, with nothing installed', () => {
    const sb = sandbox({
      binaryVersion: '0.20.0',
      pin: pinText(pinLines(fixtureDigest('0.20.0'))),
    })
    const result = sb.run()
    expect(result.status).toBe(1)
    expect(result.stderr.trim().split('\n')).toEqual(['::error::quorum --version did not print quorum 0.21.0: nothing was installed.'])
    expectNothingInstalled(sb)
    expect(existsSync(join(sb.installDir, 'quorum'))).toBe(false)
  })
})

describe('install.sh: its environment', () => {
  it.each([
    'RUNNER_TEMP',
    'GITHUB_PATH',
    'GITHUB_OUTPUT',
    'GITHUB_STEP_SUMMARY',
  ])('fails with an error line when %s is not set', (name) => {
    const sb = sandbox({
      env: { [name]: undefined },
    })
    const result = sb.run()
    expect(result.status).toBe(1)
    expect(result.stderr.trim().split('\n')).toEqual([`::error::${name} is not set: install.sh runs in a GitHub Actions step.`])
    expect(sb.calls('curl')).toEqual([])
  })
})

describe('action.yml', () => {
  const action = YAML.parse(readFileSync(new URL('../action.yml', import.meta.url), 'utf8'))
  const expression = (body: string): string => `\${{ ${body} }}`

  it('is the setup action, with the brief\'s words', () => {
    expect(action.name).toBe('quorum-action setup')
    expect(action.description).toBe('Install the quorum release this commit of quorum-action pins, checked by its SHA-256')
    expect(action.branding).toEqual({ icon: 'check-circle', color: 'purple' })
  })

  it('takes quorum-version, empty by default, and gives quorum-version and target', () => {
    expect(Object.keys(action.inputs)).toEqual(['quorum-version'])
    expect(action.inputs['quorum-version'].default).toBe('')
    expect(Object.keys(action.outputs)).toEqual(['quorum-version', 'target'])
    expect(action.outputs['quorum-version'].value).toBe(expression('steps.install.outputs.quorum-version'))
    expect(action.outputs.target.value).toBe(expression('steps.install.outputs.target'))
  })

  it('has one step, a call of install.sh with the version and the job\'s token', () => {
    expect(action.runs.using).toBe('composite')
    expect(action.runs.steps).toEqual([
      {
        id: 'install',
        shell: 'bash',
        env: {
          INPUT_QUORUM_VERSION: expression('inputs.quorum-version'),
          GH_TOKEN: expression('github.token'),
        },
        run: '"$GITHUB_ACTION_PATH/scripts/install.sh"',
      },
    ])
  })
})
