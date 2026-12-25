// Pure predicates used both by the chat state machine and regression tests.
import type {Conversation, Message} from './store'

// Never auto-replay history through a different runtime. A new empty conversation
// may opt in; existing turns need a deliberate copy into a fresh conversation.
export function mayUseRuntime(c:Conversation, durable:boolean):boolean {
  if (!c.messages.length) return true
  return (c.inferenceRuntime === 'antigravity') === durable
}
export function lastPending(c:Conversation):Message|undefined {
  const m = c.messages.at(-1)
  return c.inferenceRuntime === 'antigravity' && m?.role === 'assistant' && m.incomplete &&
    typeof m.durableRunId === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(m.durableRunId) ? m : undefined
}
// Retain read handles only on ambiguous transport errors; definite upstream
// terminal errors require an explicit new turn. Never infer an answer from a cursor.
export function terminalFailure(error:unknown):boolean {
  const e = error as {code?:string;status?:number;terminal?:boolean}|null
  return !!e && (e.terminal===true || [400,404,409,410,413,422].includes(e.status ?? 0) || ['run_cancelled','run_canceled','run_interrupted','run_failed','durable_failed','provider_error','interrupted','canceled','cancelled'].includes(e.code ?? ''))
}
