import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { parse, Surface } from '@open-intelligent-ui/core'
import { checkMarkup } from '@open-intelligent-ui/core/check'
import { buildIuiSystemPrompt, IUI_PROMPT_EXAMPLES } from '../worker/iui-prompt.mjs'

async function load(file) {
  const {outputFiles} = await build({entryPoints:[file],bundle:true,platform:'node',format:'esm',write:false})
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'))
}
const {iuiProfileIssue: issue} = await load('src/lib/iuiProfile.ts')
const {prepareIuiFences} = await load('src/lib/iuiStorage.ts')
const regular = '<state t={0} />\n<derive x={30 + Math.sin(t * Math.PI) * 20} /><PhaseControl label="进度" bind:value={t} /><svg viewBox="0 0 60 60"><circle cx={x} cy={20} r={4} fill="currentColor" /></svg>'

test('lesson spans local state, scrubber and SVG using the pinned parser and evaluator', () => {
  assert.equal(issue(regular,false),null)
  assert.equal(checkMarkup(regular, {components:['PhaseControl']}).ok,true)
  const scene = new Surface({})
  scene.update(parse(regular))
  assert.equal(scene.get('x'),30)
  scene.patch({t:0.5})
  assert.equal(scene.get('x'),50)
  scene.stop()
})
test('previous working examples pass the new profile and instructions stay concise', () => {
  for (const src of Object.values(IUI_PROMPT_EXAMPLES)) assert.equal(issue(src,false),null)
  assert.ok(buildIuiSystemPrompt('auto').length < 1500)
})
test('render profile rejects auto queries, remote media, implicit actions, oversized/nested lists and styles before mount', () => {
  for (const src of [
    '<query id="catalog" />','<image src="https://example.com/photo" />',
    '<derive words={send("text")} />','<style>.x{color:red}</style>',
    '<text>{#each range(300) as x}{x}{/each}</text>',
    '{#each range(30) as a}{#each range(30) as b}<text>{a + b}</text>{/each}{/each}',
    '<text>' + '文'.repeat(9000) + '</text>',
  ]) for (const streaming of [false,true]) assert.ok(issue(src,streaming), src.slice(0,50))
  assert.equal(issue('<box>{#each range(5) as x}<text>{x}</text>{/each}</box>',false),null)
})
test('duplicate experiments have distinct stable render ids; ordinary code never becomes UI', () => {
  const fence = String.fromCharCode(96).repeat(3)
  const one = fence+'iui\n<text>same</text>\n'+fence, ordinary = fence+'json\n{}\n'+fence
  const draft = [ordinary,one,one,'iui-lumen-0z'].join('\n\n')
  const {source,prefix,fences} = prepareIuiFences(draft)
  assert.deepEqual(fences.map(b=>b.index),[0,1])
  assert.ok(source.includes(fence+prefix+'0\n') && source.includes(fence+prefix+'1\n'))
  assert.ok(source.includes(ordinary))
  assert.ok(!draft.includes(prefix))
})
test('LaTeX normalization cannot change fenced source, inline code, or streaming examples', async () => {
  const {prepareMath} = await load('src/lib/mathProse.ts')
  const q = String.fromCharCode(96), f = q.repeat(4)
  const literal = String.fromCharCode(92)+'[x^2'+String.fromCharCode(92)+']'
  const code = [f+'markdown',q.repeat(3)+'tex',literal+' $19',q.repeat(3),f].join('\n')
  const after = ['正文：', literal].join('\n')
  const inline = q + literal + ' $7' + q
  assert.equal(prepareMath(code+'\n'+inline+'\n'+after),code+'\n'+inline+'\n正文：\n$$\nx^2\n$$')
  assert.equal(prepareMath(code.slice(0,-4)),code.slice(0,-4))
  assert.equal(prepareMath('示例：'+q.repeat(2)+'a '+q+literal+q+' b'+q.repeat(2)), '示例：'+q.repeat(2)+'a '+q+literal+q+' b'+q.repeat(2))
})
