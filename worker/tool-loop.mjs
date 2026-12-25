/**
 * Protocol-specific tool-call accumulation and continuation payload builders
 * for Lumen's universal multi-round web research loop across:
 *   - OpenAI Chat Completions (`/chat/completions`)
 *   - OpenAI Responses (`/responses`)
 *   - Anthropic Messages (`/messages`)
 *   - Gemini Native (`:streamGenerateContent`)
 */
import {
  toolsForAnthropic,
  toolsForGemini,
  toolsForOpenAiChat,
  toolsForOpenAiResponses,
} from './research/tools.mjs'

export const MAX_TOOL_ROUNDS = 4
export const MAX_TOOLS_PER_ROUND = 4
export const MAX_TOTAL_TOOLS = 10

/** Attach protocol-native tool declarations to a fresh or ongoing upstream body. */
export function attachProtocolTools(body, protocol) {
  const copy = { ...body }
  if (protocol === 'chat-completions') {
    copy.tools = toolsForOpenAiChat()
    copy.tool_choice = 'auto'
  } else if (protocol === 'responses') {
    copy.tools = toolsForOpenAiResponses()
    copy.tool_choice = 'auto'
  } else if (protocol === 'messages') {
    copy.tools = toolsForAnthropic()
    copy.tool_choice = { type: 'auto' }
  } else if (protocol === 'gemini') {
    copy.tools = toolsForGemini()
  }
  return copy
}

/** Strip tool declarations (used on final synthesis round or provider auto-fallback). */
export function stripProtocolTools(body) {
  const copy = { ...body }
  delete copy.tools
  delete copy.tool_choice
  return copy
}

/** Create per-round accumulator capturing streamed tool calls and assistant artifacts. */
export function createRoundCollector(protocol) {
  return {
    protocol,
    text: '',
    reasoning: '',
    // Chat Completions: Map<index, { id, name, arguments }>
    chatCalls: new Map(),
    // OpenAI Responses: Map<itemIdOrIdx, { call_id, name, arguments }>
    responsesCalls: new Map(),
    // Anthropic Messages: ordered content blocks (thinking/text/tool_use)
    anthropicBlocks: new Map(),
    // Gemini Native: ordered model parts (preserving thoughtSignature & functionCall)
    geminiParts: [],
    geminiCalls: [],
  }
}

/** Feed a single parsed upstream SSE/JSON event into the round collector. */
export function collectToolEvent(collector, event, completeJson = false) {
  const { protocol } = collector
  if (protocol === 'chat-completions') {
    if (completeJson) {
      const msg = event.choices?.[0]?.message
      if (Array.isArray(msg?.tool_calls)) {
        msg.tool_calls.forEach((tc, idx) => {
          collector.chatCalls.set(idx, {
            id: tc.id || `call_${idx + 1}`,
            name: tc.function?.name || '',
            arguments: typeof tc.function?.arguments === 'string'
              ? tc.function.arguments
              : JSON.stringify(tc.function?.arguments ?? {}),
          })
        })
      }
      return
    }
    const deltaCalls = event.choices?.[0]?.delta?.tool_calls
    if (Array.isArray(deltaCalls)) {
      for (const tc of deltaCalls) {
        const idx = Number.isInteger(tc.index) ? tc.index : collector.chatCalls.size
        const cur = collector.chatCalls.get(idx) ?? { id: '', name: '', arguments: '' }
        if (tc.id) cur.id = tc.id
        if (tc.function?.name) cur.name += tc.function.name
        if (typeof tc.function?.arguments === 'string') cur.arguments += tc.function.arguments
        collector.chatCalls.set(idx, cur)
      }
    }
    return
  }

  if (protocol === 'responses') {
    if (event.type === 'response.output_item.added' && event.item?.type === 'function_call') {
      const key = event.item.id || String(event.output_index ?? collector.responsesCalls.size)
      collector.responsesCalls.set(key, {
        call_id: event.item.call_id || event.item.id || `fc_${collector.responsesCalls.size + 1}`,
        name: event.item.name || '',
        arguments: typeof event.item.arguments === 'string' ? event.item.arguments : '',
      })
    } else if (event.type === 'response.function_call_arguments.delta') {
      const key = event.item_id || String(event.output_index ?? 0)
      const cur = collector.responsesCalls.get(key)
      if (cur && typeof event.delta === 'string') cur.arguments += event.delta
    } else if (event.type === 'response.output_item.done' && event.item?.type === 'function_call') {
      const key = event.item.id || String(event.output_index ?? collector.responsesCalls.size)
      collector.responsesCalls.set(key, {
        call_id: event.item.call_id || event.item.id || `fc_${collector.responsesCalls.size + 1}`,
        name: event.item.name || '',
        arguments: typeof event.item.arguments === 'string'
          ? event.item.arguments
          : JSON.stringify(event.item.arguments ?? {}),
      })
    } else if (completeJson || event.type === 'response.completed') {
      const output = (completeJson ? event : event.response)?.output ?? []
      output.forEach((item, idx) => {
        if (item?.type === 'function_call') {
          const key = item.id || String(idx)
          if (!collector.responsesCalls.has(key) || !collector.responsesCalls.get(key).arguments) {
            collector.responsesCalls.set(key, {
              call_id: item.call_id || item.id || `fc_${idx + 1}`,
              name: item.name || '',
              arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}),
            })
          }
        }
      })
    }
    return
  }

  if (protocol === 'messages') {
    if (completeJson) {
      ;(event.content ?? []).forEach((block, idx) => {
        if (block?.type === 'tool_use') {
          collector.anthropicBlocks.set(idx, {
            type: 'tool_use',
            id: block.id || `toolu_${idx + 1}`,
            name: block.name || '',
            input: block.input ?? {},
          })
        } else if (block?.type === 'text') {
          collector.anthropicBlocks.set(idx, { type: 'text', text: block.text || '' })
        } else if (block?.type === 'thinking') {
          collector.anthropicBlocks.set(idx, {
            type: 'thinking',
            thinking: block.thinking || '',
            ...(block.signature ? { signature: block.signature } : {}),
          })
        }
      })
      return
    }
    if (event.type === 'content_block_start') {
      const idx = Number.isInteger(event.index) ? event.index : collector.anthropicBlocks.size
      const b = event.content_block
      if (b?.type === 'tool_use') {
        collector.anthropicBlocks.set(idx, {
          type: 'tool_use',
          id: b.id || `toolu_${idx + 1}`,
          name: b.name || '',
          inputJson: '',
          input: b.input && Object.keys(b.input).length ? b.input : undefined,
        })
      } else if (b?.type === 'text') {
        collector.anthropicBlocks.set(idx, { type: 'text', text: b.text || '' })
      } else if (b?.type === 'thinking') {
        collector.anthropicBlocks.set(idx, {
          type: 'thinking',
          thinking: b.thinking || '',
          signature: b.signature || '',
        })
      }
    } else if (event.type === 'content_block_delta') {
      const idx = Number.isInteger(event.index) ? event.index : collector.anthropicBlocks.size - 1
      const cur = collector.anthropicBlocks.get(idx)
      if (!cur) return
      if (event.delta?.type === 'input_json_delta' && cur.type === 'tool_use') {
        cur.inputJson = (cur.inputJson || '') + (event.delta.partial_json || '')
      } else if (event.delta?.type === 'text_delta' && cur.type === 'text') {
        cur.text += event.delta.text || ''
      } else if (event.delta?.type === 'thinking_delta' && cur.type === 'thinking') {
        cur.thinking += event.delta.thinking || ''
      } else if (event.delta?.type === 'signature_delta' && cur.type === 'thinking') {
        cur.signature = (cur.signature || '') + (event.delta.signature || '')
      }
    }
    return
  }

  if (protocol === 'gemini') {
    const candidate = event.candidates?.find(item => item?.index === 0 || item?.index === undefined)
    for (const part of candidate?.content?.parts ?? []) {
      if (!part || typeof part !== 'object') continue
      if (part.functionCall) {
        const callId = part.functionCall.id || `gcall_${collector.geminiCalls.length + 1}`
        collector.geminiParts.push({
          functionCall: part.functionCall,
          ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
        })
        collector.geminiCalls.push({
          id: callId,
          name: part.functionCall.name || '',
          arguments: part.functionCall.args ?? {},
        })
      } else if (typeof part.text === 'string' && part.text) {
        collector.geminiParts.push({
          text: part.text,
          ...(part.thought ? { thought: true } : {}),
          ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
        })
      }
    }
  }
}

/** Extract normalized tool calls from a completed round. */
export function extractRoundToolCalls(collector) {
  const { protocol } = collector
  if (protocol === 'chat-completions') {
    return [...collector.chatCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call], idx) => ({
        id: call.id || `call_${idx + 1}`,
        name: call.name,
        arguments: call.arguments || '{}',
      }))
      .filter(c => c.name)
  }
  if (protocol === 'responses') {
    return [...collector.responsesCalls.values()]
      .map((call, idx) => ({
        id: call.call_id || `fc_${idx + 1}`,
        name: call.name,
        arguments: call.arguments || '{}',
      }))
      .filter(c => c.name)
  }
  if (protocol === 'messages') {
    return [...collector.anthropicBlocks.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, block]) => block)
      .filter(b => b.type === 'tool_use' && b.name)
      .map(b => {
        let parsed = b.input
        if (!parsed && b.inputJson) {
          try { parsed = JSON.parse(b.inputJson) } catch { parsed = {} }
        }
        return {
          id: b.id,
          name: b.name,
          arguments: parsed ?? {},
        }
      })
  }
  if (protocol === 'gemini') {
    return collector.geminiCalls.filter(c => c.name)
  }
  return []
}

/**
 * Build the next-round upstream request body by appending the assistant tool calls
 * and executed tool results in each provider's native format.
 */
export function appendToolResultsToBody(body, collector, calls, results, { modelSupportsReasoning = false, finalRound = false } = {}) {
  const { protocol } = collector
  const next = finalRound ? stripProtocolTools(body) : { ...body }
  const synthNote = finalRound
    ? '\n\n[系统提示：本轮联网检索配额已用完，请直接基于已获取的资料综合撰写最终回答，不要再调用工具；若有未覆盖到的缺口请诚实说明。]'
    : ''

  if (protocol === 'chat-completions') {
    const assistantMsg = {
      role: 'assistant',
      content: collector.text || null,
      tool_calls: calls.map(c => ({
        id: c.id,
        type: 'function',
        function: {
          name: c.name,
          arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}),
        },
      })),
      ...(collector.reasoning ? { reasoning_content: collector.reasoning } : {}),
    }
    const toolMsgs = calls.map((c, i) => ({
      role: 'tool',
      tool_call_id: c.id,
      content: (results[i]?.resultText ?? '{}') + (i === calls.length - 1 ? synthNote : ''),
    }))
    next.messages = [...(body.messages ?? []), assistantMsg, ...toolMsgs]
    return next
  }

  if (protocol === 'responses') {
    const prevInput = Array.isArray(body.input) ? body.input : []
    const additions = []
    if (collector.text) {
      additions.push({ role: 'assistant', content: collector.text })
    }
    for (let i = 0; i < calls.length; i++) {
      const c = calls[i]
      additions.push({
        type: 'function_call',
        call_id: c.id,
        name: c.name,
        arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}),
      })
      additions.push({
        type: 'function_call_output',
        call_id: c.id,
        output: (results[i]?.resultText ?? '{}') + (i === calls.length - 1 ? synthNote : ''),
      })
    }
    next.input = [...prevInput, ...additions]
    return next
  }

  if (protocol === 'messages') {
    const ordered = [...collector.anthropicBlocks.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, block]) => {
        if (block.type === 'tool_use') {
          let input = block.input
          if (!input && block.inputJson) {
            try { input = JSON.parse(block.inputJson) } catch { input = {} }
          }
          return { type: 'tool_use', id: block.id, name: block.name, input: input ?? {} }
        }
        if (block.type === 'thinking') {
          return {
            type: 'thinking',
            thinking: block.thinking,
            ...(block.signature ? { signature: block.signature } : {}),
          }
        }
        return { type: 'text', text: block.text }
      })
      .filter(b => b.type === 'tool_use' || (b.type === 'text' && b.text) || (b.type === 'thinking' && b.thinking))

    const toolResults = calls.map((c, i) => ({
      type: 'tool_result',
      tool_use_id: c.id,
      content: (results[i]?.resultText ?? '{}') + (i === calls.length - 1 ? synthNote : ''),
      ...(results[i]?.ok === false ? { is_error: true } : {}),
    }))

    next.messages = [
      ...(body.messages ?? []),
      { role: 'assistant', content: ordered },
      { role: 'user', content: toolResults },
    ]
    return next
  }

  if (protocol === 'gemini') {
    const modelParts = collector.geminiParts.length
      ? collector.geminiParts
      : calls.map(c => ({
          functionCall: {
            name: c.name,
            args: typeof c.arguments === 'string' ? safeParseObj(c.arguments) : (c.arguments ?? {}),
          },
        }))
    const responseParts = calls.map((c, i) => ({
      functionResponse: {
        name: c.name,
        ...(c.id && !c.id.startsWith('gcall_') ? { id: c.id } : {}),
        response: {
          result: (results[i]?.resultText ?? '{}') + (i === calls.length - 1 ? synthNote : ''),
        },
      },
    }))
    next.contents = [
      ...(body.contents ?? []),
      { role: 'model', parts: modelParts },
      { role: 'user', parts: responseParts },
    ]
    return next
  }

  return next
}

function safeParseObj(str) {
  try {
    const parsed = JSON.parse(str)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}
