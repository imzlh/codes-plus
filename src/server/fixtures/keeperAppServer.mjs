#!/usr/bin/env bun
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const log = join(process.env.CODEX_HOME, 'calls.jsonl')
const threadId = 'thread-keeper'
const turnId = 'turn-keeper'
let heldId

function record(value) {
  appendFileSync(log, JSON.stringify(value) + '\n')
}

function send(value) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
}

record({ keeperPid: process.ppid, codexPid: process.pid, args: process.argv.slice(2) })

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line)
  const { id, method, result } = request
  record(request)

  if (method === 'initialize') {
    send({ id, result: { userAgent: 'fake-codex' } })
  } else if (method === 'thread/start' && request.params?.ephemeral) {
    const thread = { id: 'title-thread', ephemeral: true }
    send({ method: 'thread/started', params: { thread } })
    if (request.params.hold) process.once('SIGUSR2', () => send({ id, result: { thread } }))
    else send({ id, result: { thread } })
  } else if (method === 'thread/unsubscribe' || method === 'turn/interrupt') {
    send({ id, result: {} })
  } else if (method === 'turn/start') {
    send({ id, result: { turn: { id: turnId } } })
    send({ method: 'turn/started', params: { threadId, turn: { id: turnId } } })
    send({ id: 0, method: 'item/commandExecution/requestApproval', params: { threadId, turnId } })
  } else if (!method && id === 0 && result?.decision === 'accept') {
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId, delta: 'continued' } })
  } else if (method === 'fixture/finish') {
    send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } })
  } else if (method === 'fixture/hold') {
    heldId = id
    send({ method: 'fixture/held' })
  } else if (method === 'fixture/release') {
    send({ id: heldId, result: 'old' })
    send({ id, result: 'new' })
    send({ method: 'fixture/released' })
  } else if (method === 'fixture/pid') {
    send({ id, result: process.pid })
  } else if (method === 'fixture/events') {
    if (request.params.offline) {
      process.once('SIGUSR2', () => {
        for (const event of request.params.offline) send(event)
        record({ offlineSent: true })
      })
    }
    for (const event of request.params.online) send(event)
    send({ id, result: true })
  }
}
