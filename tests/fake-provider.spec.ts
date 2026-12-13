import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { runScript, startFake } from './fakes.ts'
import { MODEL, serve } from './fake-provider.ts'

let server: ReturnType<typeof serve>
let dir: string

beforeEach(() => {
  server = serve()
  dir = mkdtempSync(join(tmpdir(), 'fake-provider-'))
})

afterEach(() => {
  server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})

function url(path: string): string {
  return `http://127.0.0.1:${server.port}${path}`
}

function chat(body: unknown): Promise<Response> {
  return fetch(url('/v1/chat/completions'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** The `data:` lines of a server-sent events body, in order. */
function dataOf(body: string): string[] {
  return body.split('\n\n').filter(Boolean).map((event) => {
    expect(event.startsWith('data: ')).toBe(true)
    return event.slice('data: '.length)
  })
}

describe('the fake provider', () => {
  it('lists test-model, and only it', async () => {
    const response = await fetch(url('/v1/models'))
    expect(response.status).toBe(200)
    expect((await response.json() as { data: { id: string }[] }).data.map(({ id }) => id)).toEqual([MODEL])
    expect(MODEL).toBe('test-model')
  })

  it('streams a reply with no finding when the request asks for a stream: chunks, a usage chunk, then [DONE]', async () => {
    const response = await chat({
      model: MODEL,
      stream: true,
      stream_options: { include_usage: true },
      messages: [],
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const events = dataOf(await response.text())
    expect(events.at(-1)).toBe('[DONE]')
    const chunks = events.slice(0, -1).map(event => JSON.parse(event) as { model: string, choices: { delta?: { role?: string, content?: string }, finish_reason: string | null }[], usage?: unknown })
    expect(chunks[0]!.choices[0]!.delta).toEqual({ role: 'assistant' })
    const content = chunks.flatMap(chunk => chunk.choices.map(choice => choice.delta?.content ?? '')).join('')
    expect(JSON.parse(content)).toEqual({ findings: [] })
    expect(chunks.filter(chunk => chunk.choices.length > 0 && chunk.choices[0]!.delta?.content !== undefined).length).toBeGreaterThan(1)
    expect(chunks.map(chunk => chunk.choices[0]?.finish_reason).filter(Boolean)).toEqual(['stop'])
    expect(chunks.at(-1)!.choices).toEqual([])
    expect(chunks.at(-1)!.usage).toEqual({ prompt_tokens: 19, completion_tokens: 10, total_tokens: 29 })
    expect(chunks.every(chunk => chunk.model === MODEL)).toBe(true)
  })

  it('answers a request that does not ask for a stream with the whole reply', async () => {
    for (const body of [
      { model: MODEL, messages: [] },
      { model: MODEL, stream: false, messages: [] },
    ]) {
      const response = await chat(body)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('application/json')
      const reply = await response.json() as { model: string, choices: { message: { role: string, content: string }, finish_reason: string }[], usage: unknown }
      expect(reply.model).toBe(MODEL)
      expect(reply.choices).toHaveLength(1)
      expect(reply.choices[0]!.message.role).toBe('assistant')
      expect(JSON.parse(reply.choices[0]!.message.content)).toEqual({ findings: [] })
      expect(reply.choices[0]!.finish_reason).toBe('stop')
      expect(reply.usage).toEqual({ prompt_tokens: 19, completion_tokens: 10, total_tokens: 29 })
    }
  })

  it('answers a model it does not know with 404, so that a lost model setting fails the test', async () => {
    const response = await chat({ model: 'gpt-6', stream: true, messages: [] })
    expect(response.status).toBe(404)
    expect((await response.json() as { error: { message: string } }).error.message).toContain('gpt-6')
  })

  it('answers a body that is no JSON with 400', async () => {
    const response = await fetch(url('/v1/chat/completions'), { method: 'POST', body: 'not json' })
    expect(response.status).toBe(400)
  })

  it('answers every other route and method with 404, quorum\'s read of Ollama\'s /api/version included', async () => {
    for (const [method, path] of [
      ['GET', '/api/version'],
      ['GET', '/'],
      ['GET', '/v1/chat/completions'],
      ['POST', '/v1/models'],
      ['POST', '/v1/embeddings'],
      ['POST', '/chat/completions'],
    ] as const) {
      const response = await fetch(url(path), { method })
      expect(response.status, `${method} ${path}`).toBe(404)
      expect((await response.json() as { error: { message: string } }).error.message, `${method} ${path}`).toContain(path)
    }
  })

  it('logs one line for each request when it is given a log', async () => {
    const lines: string[] = []
    const logged = serve(line => lines.push(line))
    try {
      await fetch(`http://127.0.0.1:${logged.port}/v1/models`)
      await fetch(`http://127.0.0.1:${logged.port}/api/version`)
    } finally {
      logged.stop(true)
    }
    expect(lines).toEqual(['GET /v1/models 200', 'GET /api/version 404'])
  })

  describe('as a command', () => {
    it('listens on 127.0.0.1 on a port of its own and writes the port to the file', async () => {
      const portFile = join(dir, 'port')
      const running = await startFake('fake-provider.ts', [], portFile)
      try {
        expect(running.port).toBeGreaterThan(0)
        const response = await fetch(`http://127.0.0.1:${running.port}/v1/models`)
        expect(response.status).toBe(200)
      } finally {
        await running.stop()
      }
    })

    it('refuses to start without --port-file', () => {
      const result = runScript('fake-provider.ts', [])
      expect(result.status).toBe(2)
      expect(result.stderr).toContain('usage: bun tests/fake-provider.ts --port-file <path>')
    })
  })
})
