#!/usr/bin/env node
/**
 * Zero-dependency MCP (stdio JSON-RPC 2.0) wrapper around Lumen's shared
 * `worker/research/` engine so Antigravity official ACP uses the exact same
 * web search, academic search, and webpage/PDF reader as every API model.
 */
import { createInterface } from 'node:readline'
import { LUMEN_WEB_TOOLS, SourceLedger, executeLumenTool } from '../../worker/research/tools.mjs'

let priorSources = []
if (process.env.LUMEN_PRIOR_SOURCES) {
  try {
    const parsed = JSON.parse(process.env.LUMEN_PRIOR_SOURCES)
    if (Array.isArray(parsed)) priorSources = parsed
  } catch {}
}

const ledger = new SourceLedger(priorSources)
const env = {
  ANYSEARCH_API_KEY: process.env.ANYSEARCH_API_KEY,
  OPENALEX_API_KEY: process.env.OPENALEX_API_KEY,
  KEENABLE_API_KEY: process.env.KEENABLE_API_KEY,
  PARALLEL_API_KEY: process.env.PARALLEL_API_KEY,
  EXA_API_KEY: process.env.EXA_API_KEY,
  JINA_API_KEY: process.env.JINA_API_KEY,
}

const MCP_TOOLS = LUMEN_WEB_TOOLS.map(tool => ({
  name: `lumen_${tool.name}`,
  description: tool.description,
  inputSchema: tool.parameters,
}))

function reply(msg) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async line => {
  if (!line.trim()) return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  const { id, method, params } = msg
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return

  if (method === 'initialize') {
    reply({
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'lumen-web', version: '1.0.0' },
      },
    })
    return
  }

  if (method === 'ping') {
    reply({ id, result: {} })
    return
  }

  if (method === 'tools/list') {
    reply({ id, result: { tools: MCP_TOOLS } })
    return
  }

  if (method === 'tools/call') {
    const toolName = String(params?.name || '')
    const args = params?.arguments ?? {}
    const out = await executeLumenTool(toolName, args, { env, ledger })
    reply({
      id,
      result: {
        content: [{ type: 'text', text: out.resultText }],
        isError: !out.ok,
        _meta: {
          lumen: {
            tool: out.name,
            ok: out.ok,
            label: out.label,
            count: out.count,
            url: out.url,
            sources: ledger.exportCurrent(),
          },
        },
      },
    })
    return
  }

  if (id !== undefined) {
    reply({ id, error: { code: -32601, message: `Method not found: ${method}` } })
  }
})
