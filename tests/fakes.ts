import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

export const TARGETS = [
  'linux-x64',
  'linux-arm64',
  'darwin-x64',
  'darwin-arm64',
] as const

export type DigestTool = 'sha256sum' | 'shasum'

export interface SandboxOptions {
  /** What the fixture binary prints after `quorum `. */
  binaryVersion?: string
  /** The content of quorum.pin, or `null` for no file; by default a valid pin of 0.21.0 that holds the fixture's digest for every target. */
  pin?: string | null
  /** `false` leaves gh off the PATH; otherwise the exit code of the fake. */
  gh?: false | { exit: number }
  /** The exit code of the fake curl. */
  curlExit?: number
  /** The digest tools on the PATH. */
  digestTools?: DigestTool[]
  /** Changes to the runner's environment; `undefined` removes a variable. */
  env?: Record<string, string | undefined>
}

export interface RunResult {
  status: number | null
  stdout: string
  stderr: string
}

export interface Sandbox {
  /** The Action's checkout: `scripts/` and `quorum.pin`. */
  root: string
  runnerTemp: string
  /** Where install.sh puts quorum. */
  installDir: string
  run: () => RunResult
  /** The arguments of each call of a fake tool, in order. */
  calls: (tool: string) => string[][]
  githubPath: () => string
  githubOutput: () => string
  stepSummary: () => string
  cleanup: () => void
}

const SCRIPTS = ['install.sh', 'pin-lib.sh']
const REAL_TOOLS = [
  'mkdir',
  'mktemp',
  'rm',
  'install',
  'cp',
]

export function pinLines(digest: string, version = '0.21.0'): string[] {
  return TARGETS.map(target => `${target} ${version} ${digest}`)
}

export function pinText(lines: string[]): string {
  return [
    '# quorum.pin: the quorum release this commit of quorum-action runs, and the SHA-256 of each binary.',
    '# renovate: datasource=github-release-attachments depName=this-is-tobi/quorum',
    ...lines,
    '',
  ].join('\n')
}

export function fixtureBinary(version: string): string {
  return `#!/bin/sh\nprintf 'quorum %s\\n' '${version}'\n`
}

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

/** The SHA-256 of the fixture binary that prints `quorum <version>`. */
export function fixtureDigest(version = '0.21.0'): string {
  return sha256(fixtureBinary(version))
}

function quote(value: string): string {
  return `'${value.replaceAll('\'', '\'\\\'\'')}'`
}

function which(name: string): string {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const candidate = join(dir, name)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {}
  }
  throw new Error(`${name} is not on the PATH of the test run`)
}

function digestCommand(): string {
  try {
    return quote(which('sha256sum'))
  } catch {
    return `${quote(which('shasum'))} -a 256`
  }
}

function writeTool(bin: string, name: string, script: string): void {
  writeFileSync(join(bin, name), script, { mode: 0o755 })
}

function recorder(log: string): string {
  return String.raw`log=${quote(log)}
for arg in "$@"; do printf '%s\t' "$arg" >> "$log"; done
printf '\n' >> "$log"
`
}

export function makeSandbox(options: SandboxOptions = {}): Sandbox {
  const dir = mkdtempSync(join(tmpdir(), 'quorum-action-'))
  try {
    return buildSandbox(dir, options)
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
}

function buildSandbox(dir: string, options: SandboxOptions): Sandbox {
  const root = join(dir, 'action')
  const bin = join(dir, 'bin')
  const calls = join(dir, 'calls')
  const runnerTemp = join(dir, 'runner-temp')
  const files = {
    path: join(dir, 'github-path'),
    output: join(dir, 'github-output'),
    summary: join(dir, 'step-summary'),
  }
  for (const directory of [
    join(root, 'scripts'),
    bin,
    calls,
    runnerTemp,
  ]) {
    mkdirSync(directory, { recursive: true })
  }
  for (const file of Object.values(files)) {
    writeFileSync(file, '')
  }
  for (const script of SCRIPTS) {
    cpSync(new URL(`../scripts/${script}`, import.meta.url), join(root, 'scripts', script))
  }

  const fixture = join(dir, 'fixture-quorum')
  writeFileSync(fixture, fixtureBinary(options.binaryVersion ?? '0.21.0'), { mode: 0o644 })
  if (options.pin !== null) {
    writeFileSync(join(root, 'quorum.pin'), options.pin ?? pinText(pinLines(fixtureDigest(options.binaryVersion))))
  }

  for (const tool of REAL_TOOLS) {
    symlinkSync(which(tool), join(bin, tool))
  }
  writeTool(bin, 'curl', String.raw`#!/bin/sh
${recorder(join(calls, 'curl'))}out=
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then out=$2; fi
  shift
done
if [ ${options.curlExit ?? 0} -ne 0 ]; then
  echo 'curl: (22) The requested URL returned error: 404' >&2
  exit ${options.curlExit ?? 0}
fi
cp ${quote(fixture)} "$out"
`)
  const gh = options.gh ?? { exit: 0 }
  if (gh) {
    writeTool(bin, 'gh', String.raw`#!/bin/sh
${recorder(join(calls, 'gh'))}echo 'sentinel-gh-output'
echo 'sentinel-gh-output' >&2
exit ${gh.exit}
`)
  }
  for (const tool of options.digestTools ?? ['sha256sum']) {
    const check = tool === 'shasum'
      ? '[ "$1" = -a ] && [ "$2" = 256 ] || exit 2\nshift 2\n'
      : ''
    writeTool(bin, tool, `#!/bin/sh\n${recorder(join(calls, tool))}${check}exec ${digestCommand()} "$@"\n`)
  }

  const env: Record<string, string | undefined> = {
    PATH: bin,
    RUNNER_OS: 'Linux',
    RUNNER_ARCH: 'X64',
    RUNNER_TEMP: runnerTemp,
    GITHUB_ACTION_PATH: root,
    GITHUB_PATH: files.path,
    GITHUB_OUTPUT: files.output,
    GITHUB_STEP_SUMMARY: files.summary,
    GH_TOKEN: 'test-token',
    INPUT_QUORUM_VERSION: '',
    ...options.env,
  }
  const read = (file: string): string => readFileSync(file, 'utf8')

  return {
    root,
    runnerTemp,
    installDir: join(runnerTemp, 'quorum-action', 'bin'),
    run() {
      const result = spawnSync(which('bash'), [
        join(root, 'scripts', 'install.sh'),
      ], {
        env: Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined)) as Record<string, string>,
        encoding: 'utf8',
      })
      return { status: result.status, stdout: result.stdout, stderr: result.stderr }
    },
    calls(tool) {
      const log = join(calls, tool)
      if (!existsSync(log)) {
        return []
      }
      return read(log).split('\n').filter(Boolean).map(line => line.split('\t').slice(0, -1))
    },
    githubPath: () => read(files.path),
    githubOutput: () => read(files.output),
    stepSummary: () => read(files.summary),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}
