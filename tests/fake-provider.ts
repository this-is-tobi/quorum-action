/**
 * An OpenAI-compatible server for the Action's own CI: `bun tests/fake-provider.ts --port-file <path>` listens on
 * 127.0.0.1, on a port the system picks, and writes that port to the file once it listens. It answers every request quorum
 * 0.21.0's OpenAI-compatible adapter sends to a base URL with no preset, and no other. A review run against it sends two:
 *
 * - `POST /v1/chat/completions` answers a request for `test-model` with an empty list of findings, so no vote is ever asked:
 *   as server-sent events ending with `[DONE]` when the body's `stream` is true (quorum always asks for one), else whole;
 * - `GET /api/version` answers 404, as every server does that is not Ollama: quorum reads it before its first request
 *   to find out whether a server with no preset is an Ollama server behind `/v1`, and goes on whatever the answer.
 *
 * `GET /v1/models` lists `test-model` too, the OpenAI API's own route; quorum 0.21.0 reads it, as `<base URL>/models`, only for
 * a server of the vLLM preset.
 *
 * Any other route, and any other model, answers 404, so a change in quorum's requests fails a test loudly. It has no finding
 * mode: a finding needs a repository or a pull request whose lines the fake would have to know, and quorum's own tests and the
 * owner's first try cover line comments. The reply shapes are those of quorum's own fixtures (`src/testing/fixtures/openai-compatible.ts`,
 * `openAiStream` of `src/testing/streams.ts`), so they are known to parse.
 *
 * Started from the command line, it writes each request to stderr as `<method> <path> <status>`, one line, for the job's log.
 */
import { renameSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

export const MODEL = 'test-model'

/** What a research request is answered with: no finding. */
const CONTENT = JSON.stringify({ findings: [] })
const USAGE = { prompt_tokens: 19, completion_tokens: 10, total_tokens: 29 }
/** The characters a streamed content chunk holds at most, so that the reply arrives over several chunks as a server's does. */
const PIECE = 5
const USAGE_TEXT = 'usage: bun tests/fake-provider.ts --port-file <path>'

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

function notFound(message: string): Response {
  return json({
    error: { message, type: 'invalid_request_error', code: 'not_found' },
  }, 404)
}

function completion(): Record<string, unknown> {
  return {
    id: 'chatcmpl-fake',
    object: 'chat.completion',
    created: 1741569952,
    model: MODEL,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: CONTENT,
          refusal: null,
          annotations: [],
        },
        logprobs: null,
        finish_reason: 'stop',
      },
    ],
    usage: USAGE,
  }
}

/** The whole reply as the chunks a server streams it in: a role chunk, the content in pieces, a finish chunk, a usage chunk and `[DONE]`. */
function completionStream(): Response {
  const base = {
    id: 'chatcmpl-fake',
    object: 'chat.completion.chunk',
    created: 1741569952,
    model: MODEL,
  }
  const chunk = (delta: unknown, finish: string | null = null): unknown => ({
    ...base,
    choices: [
      { index: 0, delta, finish_reason: finish },
    ],
  })
  const pieces = CONTENT.match(new RegExp(`.{1,${PIECE}}`, 'gs')) ?? []
  const events: unknown[] = [
    chunk({ role: 'assistant' }),
    ...pieces.map(piece => chunk({ content: piece })),
    chunk({}, 'stop'),
    { ...base, choices: [], usage: USAGE },
    '[DONE]',
  ]
  const body = events.map(event => `data: ${typeof event === 'string'
    ? event
    : JSON.stringify(event)}\n\n`).join('')
  return new Response(body, {
    headers: { 'content-type': 'text/event-stream' },
  })
}

async function chat(request: Request): Promise<Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return json({
      error: { message: 'The body is no JSON.', type: 'invalid_request_error' },
    }, 400)
  }
  const { model, stream } = (typeof body === 'object' && body !== null
    ? body
    : {}) as Record<string, unknown>
  if (model !== MODEL) return notFound(`The model \`${String(model)}\` does not exist.`)
  return stream === true
    ? completionStream()
    : json(completion())
}

/** The reply to one request, by its method and path alone. */
export async function answer(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url)
  if (request.method === 'GET' && pathname === '/v1/models') {
    return json({
      object: 'list',
      data: [
        {
          id: MODEL,
          object: 'model',
          created: 1741569952,
          owned_by: 'quorum-tests',
        },
      ],
    })
  }
  if (request.method === 'POST' && pathname === '/v1/chat/completions') return chat(request)
  return notFound(`No route ${request.method} ${pathname}.`)
}

/** The server, on 127.0.0.1 and a port the system picks; `log` is given a line for each request. */
export function serve(log: (line: string) => void = () => {}): ReturnType<typeof Bun.serve> {
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const response = await answer(request)
      log(`${request.method} ${new URL(request.url).pathname} ${response.status}`)
      return response
    },
  })
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      'port-file': { type: 'string' },
    },
    strict: true,
  })
  const portFile = values['port-file']
  if (portFile === undefined) {
    process.stderr.write(`${USAGE_TEXT}\n`)
    process.exit(2)
  }
  const server = serve(line => process.stderr.write(`${line}\n`))
  // Renamed into place, so that a reader that polls for the file never sees half a port.
  writeFileSync(`${portFile}.tmp`, `${server.port}\n`)
  renameSync(`${portFile}.tmp`, portFile)
}
