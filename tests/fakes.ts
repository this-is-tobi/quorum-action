import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const TARGETS = [
  'linux-x64',
  'linux-arm64',
  'darwin-x64',
  'darwin-arm64',
] as const

export type Target = (typeof TARGETS)[number]

export type DigestTool = 'sha256sum' | 'shasum'

/** The commit the fake git reports as HEAD, by default: the base commit of the pull requests under test. */
export const BASE_SHA = '1234567890abcdef1234567890abcdef12345678'
/** The pull request's head commit under test. */
export const HEAD_SHA = 'fedcba0987654321fedcba0987654321fedcba09'

export interface FakeQuorum {
  /** The exit code; 0 by default. */
  exit?: number
  /** The brief line it prints and writes; `null` writes and prints nothing. */
  brief?: string | null
  /** Whether it writes the JSON result; true by default. */
  result?: boolean
  /** What it writes where `--output markdown=` names a file, or `null` for no file; a one-line report by default. */
  markdown?: string | null
  /** What it writes where `--output sarif=` names a file, or `null` for no file; a one-line report by default. */
  sarif?: string | null
  /** The lines it prints on stderr, as `quorum post` does; none by default. */
  lines?: string[]
  /** The lines it prints on stdout; none by default. */
  stdout?: string[]
}

export interface SandboxOptions {
  /** What the fixture binary prints after `quorum `. */
  binaryVersion?: string
  /** The content of quorum.pin, or `null` for no file; by default a valid pin of 0.21.0 that holds the fixture's digest for every target. */
  pin?: string | null
  /** `false` leaves gh off the PATH; otherwise the exit code of the fake, for the file of `target` alone when it is given. */
  gh?: false | { exit: number, target?: Target }
  /** The exit code of the fake curl. */
  curlExit?: number
  /** What the fake curl serves for a target's binary instead of the fixture. */
  binaries?: Partial<Record<Target, string>>
  /** What the fake git prints for `rev-parse HEAD`; `null` is a git that fails; `BASE_SHA` by default. */
  gitHead?: string | null
  /** The fake quorum: it records its arguments and its environment, and writes the files `--output` names. */
  quorum?: FakeQuorum
  /** The digest tools on the PATH. */
  digestTools?: DigestTool[]
  /** Changes to the runner's environment; `undefined` removes a variable. */
  env?: Record<string, string | undefined>
}

export interface RunResult {
  status: number | null
  stdout: string
  stderr: string
  pid: number
}

export interface Sandbox {
  /** The Action's checkout: `scripts/` and `quorum.pin`. */
  root: string
  runnerTemp: string
  /** Where install.sh puts quorum. */
  installDir: string
  /** GITHUB_WORKSPACE, the repository checked out. */
  workspace: string
  /** `$RUNNER_TEMP/quorum-action`, where the result and the brief line are written. */
  resultDir: string
  /** Runs one script of `scripts/` as a step does: `install.sh` by default, `env` over the runner's environment. */
  run: (script?: string, env?: Record<string, string | undefined>, args?: string[]) => RunResult
  /** The arguments of each call of a fake tool, in order. */
  calls: (tool: string) => string[][]
  /** The environment and the process id of the fake quorum's call, or `null` when it was not called. */
  quorumCall: () => { env: Record<string, string>, pid: number } | null
  githubPath: () => string
  githubOutput: () => string
  stepSummary: () => string
  cleanup: () => void
}

const REAL_TOOLS = [
  'mkdir',
  'mktemp',
  'rm',
  'install',
  'cp',
  'env',
  'tee',
  'mv',
  'chmod',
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

export function which(name: string): string {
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

interface FakeQuorumFiles {
  calls: string
  env: string
  pid: string
}

/** A quorum that records its arguments, its environment and its process id, then writes what `--output` names. */
function fakeQuorum(options: FakeQuorum, files: FakeQuorumFiles): string {
  const brief = options.brief === undefined
    ? 'quorum: pass: nothing kept; exit 0'
    : options.brief
  const write = (variable: string, content: string): string => `[ -z "${variable}" ] || printf '%s\\n' ${quote(content)} > "${variable}" || { echo 'fake quorum: cannot write its output' >&2; exit 97; }\n`
  return `#!/bin/sh
${recorder(files.calls)}env > ${quote(files.env)}
printf '%s\\n' "$$" > ${quote(files.pid)}
json=
brief=
markdown=
sarif=
for arg in "$@"; do
  case "$arg" in
    json=*) json=\${arg#json=} ;;
    brief=*) brief=\${arg#brief=} ;;
    markdown=*) markdown=\${arg#markdown=} ;;
    sarif=*) sarif=\${arg#sarif=} ;;
  esac
done
${options.result === false
  ? ''
  : write('$json', '{"model":"test-model"}')}${options.markdown === null
  ? ''
  : write('$markdown', options.markdown ?? '# the summary')}${options.sarif === null
  ? ''
  : write('$sarif', options.sarif ?? '{"version":"2.1.0"}')}${brief === null
  ? ''
  : `${write('$brief', brief)}printf '%s\\n' ${quote(brief)}\n`}${(options.stdout ?? []).map(line => `printf '%s\\n' ${quote(line)}\n`).join('')}${(options.lines ?? []).map(line => `printf '%s\\n' ${quote(line)} >&2\n`).join('')}exit ${options.exit ?? 0}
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
  const workspace = join(dir, 'workspace')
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
    workspace,
  ]) {
    mkdirSync(directory, { recursive: true })
  }
  for (const file of Object.values(files)) {
    writeFileSync(file, '')
  }
  for (const script of readdirSync(new URL('../scripts/', import.meta.url))) {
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
  const served = Object.entries(options.binaries ?? {}).map(([target, content]) => {
    const file = join(dir, `fixture-${target}`)
    writeFileSync(file, content)
    return `  */quorum-${target}) source=${quote(file)} ;;\n`
  })
  writeTool(bin, 'curl', String.raw`#!/bin/sh
${recorder(join(calls, 'curl'))}out=
url=
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then out=$2; fi
  url=$1
  shift
done
if [ ${options.curlExit ?? 0} -ne 0 ]; then
  echo 'curl: (22) The requested URL returned error: 404' >&2
  exit ${options.curlExit ?? 0}
fi
source=${quote(fixture)}
case "$url" in
${served.join('')}esac
cp "$source" "$out"
`)
  const gh = options.gh ?? { exit: 0 }
  if (gh) {
    writeTool(bin, 'gh', String.raw`#!/bin/sh
${recorder(join(calls, 'gh'))}echo 'sentinel-gh-output'
echo 'sentinel-gh-output' >&2
${gh.target === undefined
  ? ''
  : `case "$3" in\n  *'/quorum-${gh.target}') ;;\n  *) exit 0 ;;\nesac\n`}exit ${gh.exit}
`)
  }
  for (const tool of options.digestTools ?? ['sha256sum']) {
    const check = tool === 'shasum'
      ? '[ "$1" = -a ] && [ "$2" = 256 ] || exit 2\nshift 2\n'
      : ''
    writeTool(bin, tool, `#!/bin/sh\n${recorder(join(calls, tool))}${check}exec ${digestCommand()} "$@"\n`)
  }

  const head = options.gitHead === undefined
    ? BASE_SHA
    : options.gitHead
  writeTool(bin, 'git', `#!/bin/sh
${recorder(join(calls, 'git'))}${head === null
  ? 'echo \'fatal: not a git repository\' >&2\nexit 128\n'
  : `case "$*" in
  *'rev-parse HEAD') printf '%s\\n' ${quote(head)}; exit 0 ;;
esac
echo 'fake git: only rev-parse HEAD is answered' >&2
exit 2
`}`)
  writeTool(bin, 'quorum', fakeQuorum(options.quorum ?? {}, {
    calls: join(calls, 'quorum'),
    env: join(dir, 'quorum-env'),
    pid: join(dir, 'quorum-pid'),
  }))

  const env: Record<string, string | undefined> = {
    PATH: bin,
    RUNNER_OS: 'Linux',
    RUNNER_ARCH: 'X64',
    RUNNER_TEMP: runnerTemp,
    GITHUB_ACTION_PATH: root,
    GITHUB_PATH: files.path,
    GITHUB_OUTPUT: files.output,
    GITHUB_STEP_SUMMARY: files.summary,
    GITHUB_WORKSPACE: workspace,
    GH_TOKEN: 'test-token',
    INPUT_QUORUM_VERSION: '',
    ...options.env,
  }
  const read = (file: string): string => readFileSync(file, 'utf8')

  return {
    root,
    runnerTemp,
    installDir: join(runnerTemp, 'quorum-action', 'bin'),
    workspace,
    resultDir: join(runnerTemp, 'quorum-action'),
    run(script = 'install.sh', extra = {}, args = []) {
      const result = spawnSync(which('bash'), [
        join(root, 'scripts', script),
        ...args,
      ], {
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
    quorumCall() {
      if (!existsSync(join(dir, 'quorum-pid'))) {
        return null
      }
      const pairs = read(join(dir, 'quorum-env')).split('\n').flatMap((line) => {
        const at = line.indexOf('=')
        return at > 0
          ? [
              [
                line.slice(0, at),
                line.slice(at + 1),
              ] as const,
            ]
          : []
      })
      return {
        env: Object.fromEntries(pairs),
        pid: Number(read(join(dir, 'quorum-pid')).trim()),
      }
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

export interface RunningFake {
  port: number
  stop: () => Promise<void>
}

/** Starts `bun tests/<script> <args> --port-file <portFile>` as CI does, and waits for the port it writes there. */
export async function startFake(script: string, args: string[], portFile: string): Promise<RunningFake> {
  const child = Bun.spawn([
    process.execPath,
    fileURLToPath(new URL(script, import.meta.url)),
    ...args,
    '--port-file',
    portFile,
  ], { stdout: 'ignore', stderr: 'pipe' })
  const stop = async (): Promise<void> => {
    child.kill()
    await child.exited
  }
  for (let waited = 0; waited < 10_000; waited += 25) {
    if (existsSync(portFile)) {
      return {
        port: Number(readFileSync(portFile, 'utf8')),
        stop,
      }
    }
    await Bun.sleep(25)
  }
  await stop()
  throw new Error(`${script} wrote no port file: ${await new Response(child.stderr).text()}`)
}

/** Runs `bun tests/<script> <args>` to its end. */
export function runScript(script: string, args: string[]): RunResult {
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL(script, import.meta.url)),
    ...args,
  ], { encoding: 'utf8' })
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    pid: result.pid,
  }
}
