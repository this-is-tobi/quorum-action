/**
 * `bun tests/expect-requests.ts <log> <expected...>` compares the requests a fake GitHub logged (`tests/fake-github.ts`, one JSON
 * line each) with the requests expected, each written `<METHOD> <path>` as one argument, with no query, and a `*` in the path
 * standing for any one segment (the id of a comment the fake made). It compares the method and the path of each line in order,
 * and that each line carries the token. It exits 0 when they are the same, and 1 with the first difference on stderr; no
 * expected request expects an empty log.
 */
import { readFileSync } from 'node:fs'

interface Logged {
  method: string
  path: string
  authorized: boolean
}

/** Whether `got`, a method and a path, is `want`, in which a `*` is any one segment of the path. */
function matches(got: string, want: string): boolean {
  const escaped = want.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replaceAll('*', '[^/ ]+')}$`).test(got)
}

/** The first difference between the logged requests and the expected ones, or `undefined` when there is none. */
export function firstDifference(logged: Logged[], expected: string[]): string | undefined {
  for (let index = 0; index < Math.max(logged.length, expected.length); index++) {
    const at = `request ${index + 1}`
    const entry = logged[index]
    const want = expected[index]
    if (entry === undefined) return `${at}: expected "${want}", and the log has no more`
    const got = `${entry.method} ${entry.path}`
    if (want === undefined) return `${at}: the log holds "${got}", which is not expected`
    if (!matches(got, want)) return `${at}: expected "${want}", the log holds "${got}"`
    if (!entry.authorized) return `${at}: "${got}" did not carry the token`
  }
  return undefined
}

if (import.meta.main) {
  const [log, ...expected] = process.argv.slice(2)
  if (log === undefined) {
    process.stderr.write('usage: bun tests/expect-requests.ts <log> <expected...>\n')
    process.exit(2)
  }
  const logged = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Logged)
  const difference = firstDifference(logged, expected)
  if (difference !== undefined) {
    process.stderr.write(`${difference}\n`)
    process.exit(1)
  }
}
