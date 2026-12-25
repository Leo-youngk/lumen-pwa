/**
 * Compact system prompt builder for Lumen's streaming Intelligent UI (` ```iui `).
 *
 * Intentionally zero-dependency so `built/worker.mjs` never bundles the large
 * `@open-intelligent-ui/core/prompt` catalog (~300 KB). Every example in
 * `IUI_PROMPT_EXAMPLES` is verified by `checkMarkup()` in `tools/generative.test.mjs`.
 */

export const IUI_PROMPT_EXAMPLES = {
  simulator: `<state monthly={2000} years={15} rate={7} persist />
<derive r={rate / 1200} n={years * 12} principal={monthly * n} future={r == 0 ? principal : round(monthly * ((1 + r) ** n - 1) / r)} gain={future - principal} chartData={[{ name: "本金", amount: principal }, { name: "收益", amount: gain }, { name: "总额", amount: future }]} />
<card>
  <grid columns={2} gap={3}>
    <Stat label="期末总额" value={future} unit="元" format="number" />
    <Stat label="复利收益" value={gain} unit="元" format="number" delta={principal > 0 ? gain / principal : 0} />
  </grid>
  <box gap={2}>
    <row justify="between"><text size="sm">每月定投</text><text size="sm" weight="semibold" tabular>{monthly} 元</text></row>
    <Slider min={500} max={10000} step={500} bind:value={monthly}><SliderControl><SliderTrack><SliderIndicator /><SliderThumb aria-label="每月定投" /></SliderTrack></SliderControl></Slider>
    <row justify="between"><text size="sm">定投年限</text><text size="sm" weight="semibold" tabular>{years} 年</text></row>
    <Slider min={1} max={30} step={1} bind:value={years}><SliderControl><SliderTrack><SliderIndicator /><SliderThumb aria-label="定投年限" /></SliderTrack></SliderControl></Slider>
    <row justify="between"><text size="sm">年化收益率</text><text size="sm" weight="semibold" tabular>{rate}%</text></row>
    <Slider min={0} max={15} step={0.5} bind:value={rate}><SliderControl><SliderTrack><SliderIndicator /><SliderThumb aria-label="年化收益率" /></SliderTrack></SliderControl></Slider>
  </box>
  <Chart type="bar" data={chartData} x="name" y="amount" unit="元" height={170} aria-label="本金与复利收益对比" />
</card>`,

  tabs: `<state plan="balanced" persist />
<card>
  <Tabs bind:value={plan}>
    <TabsList aria-label="方案对比">
      <TabsTab value="steady">稳健</TabsTab>
      <TabsTab value="balanced">均衡</TabsTab>
      <TabsTab value="growth">进取</TabsTab>
    </TabsList>
    <TabsPanel value="steady">
      <box gap={2}>
        <row gap={2}><title level={4}>稳健方案</title><badge color="success" variant="soft">低波动</badge></row>
        <text size="sm" color="muted">侧重流动性与回撤控制，适合短期资金。</text>
      </box>
    </TabsPanel>
    <TabsPanel value="balanced">
      <box gap={2}>
        <row gap={2}><title level={4}>均衡方案</title><badge color="info" variant="soft">推荐</badge></row>
        <text size="sm" color="muted">兼顾收益与回撤，适合中长期配置。</text>
      </box>
    </TabsPanel>
    <TabsPanel value="growth">
      <box gap={2}>
        <row gap={2}><title level={4}>进取方案</title><badge color="warning" variant="soft">高波动</badge></row>
        <text size="sm" color="muted">追求长期复利增长，需承受阶段性回撤。</text>
      </box>
    </TabsPanel>
  </Tabs>
</card>`,

  followup: `<card>
  <text size="sm" color="muted">选择下一步想深入的方向：</text>
  <row gap={2} wrap>
    <Button variant="solid" on:click={send("按均衡方案展开具体执行步骤", { plan: "balanced" })}>展开执行步骤</Button>
    <Button on:click={send("补充风险边界与最坏情形测算")}>查看风险边界</Button>
  </row>
</card>`,
}

const ROUTING_AUTO = `意图路由（auto）：
- 改代码、修 Bug、代码审查、翻译、简短问答、纯事实查询：坚决只输出标准 Markdown，不要输出 \`\`\`iui 围栏。
- 涉及原理流程、多方案权衡、参数敏感度、数据趋势、计算器、交互演示时：配合简短正文，插入 1 个紧凑的 \`\`\`iui 围栏。`

const ROUTING_VISUAL_FIRST = `意图路由（visual-first）：
- 凡是结构化讲解、方案比较、流程拆解或数据/参数说明，都主动配 1 个紧凑可操作的 \`\`\`iui 围栏，并辅以简短正文。
- 仅纯代码修改或一句话事实问答可只用纯 Markdown。`

const FENCE_CONTRACT = `围栏与安全契约：
- 普通讲解、数学公式（$...$ / $$...$$）、普通代码块必须用标准 Markdown 写在围栏外。
- 只有交互组件放进独立的 \`\`\`iui ... \`\`\` 围栏内。
- 禁止把整条回复包进同一个 \`\`\`iui 围栏；禁止输出完整 HTML/CSS/JS 文档（禁止 <!DOCTYPE>、<html>、<script>、<iframe>）；禁止外链图片/字体/脚本。`

const SYNTAX_GUIDE = `IUI 紧凑语法（不是 JSX，也不是 HTML 事件属性）：
- 状态放块顶部：<state x={10} tab="a" persist /> 与 <derive total={x * 2} />；加 persist 可在刷新后保留滑块/勾选/Tab 状态。
- 绑定与事件：双向绑定用 bind:value={x} / bind:checked={flag}；事件用 on:click={...}、on:valueChange={...}（严禁写成 onClick / onChange）。
- 可用动作：send("追问文本", { key: val })、reset()、copy("文本")、open("https://...")、toast("提示", "info")。
- 条件与循环：用 {#if cond}...{:else}...{/if} 与 {#each items as item (item.id)}...{/each}（严禁 {cond && <card />} 或 .map()）。
- 常用函数：min max sum avg round floor ceil abs clamp range num currency percent compact len sortBy groupBy sumBy countBy unique toggle without（无 window/document/Date/fetch）。
- 小写基础标签：<card> <box> <row> <grid columns={2}> <title level={4}> <text size="sm" color="muted"> <badge color="success|info|warning|danger|accent" variant="soft"> <divider /> <spacer /> <list> <list-item> <icon name="check" /> 及内联 <svg viewBox="...">。
- 预设组件：<Chart type="bar|line|area|donut" data={rows} x="k" y="v" unit="" height={170} aria-label="..." />、<Stat label="" value={n} unit="" format="number|currency|percent|compact" delta={0.1} />、<Number value={n} />、<DataTable data={rows} columns={[...]} />。
- UI SDK 复合组件准确部位名（严禁虚构 <Card>/<Stack>/<TabsTrigger>/<TabsContent>）：
  - <Slider min={0} max={100} step={1} bind:value={x}><SliderControl><SliderTrack><SliderIndicator /><SliderThumb aria-label="标签" /></SliderTrack></SliderControl></Slider>
  - <Tabs bind:value={tab}><TabsList aria-label="标签"><TabsTab value="a">A</TabsTab></TabsList><TabsPanel value="a">内容</TabsPanel></Tabs>
  - <Button variant="solid|soft|ghost|accent|destructive" on:click={...}>操作</Button>
  - <Checkbox bind:checked={ok}><CheckboxIndicator /></Checkbox>、<Switch bind:checked={on}><SwitchThumb /></Switch>
  - <Accordion><AccordionItem value="k"><AccordionHeader><AccordionTrigger>标题</AccordionTrigger></AccordionHeader><AccordionPanel>内容</AccordionPanel></AccordionItem></Accordion>
  - <SegmentedControl aria-label="视图" bind:value={v}><SegmentedControlIndicator /><SegmentedControlItem value="a">A</SegmentedControlItem></SegmentedControl>
- 移动端适配：宽度可能只有 360px，按钮行加 wrap，多列用 <grid columns={2}> 或 minColumnWidth={140}；颜色只用语义名或 var(--iui-color-*)，绝不硬编码黑白色；示例数据需标明为示例。`

const EXAMPLES_SECTION = `参考范例（严格沿用标签名与 on:click / bind:value 写法）：

范例 1（滑块联动 + derive + Chart）：
\`\`\`iui
${IUI_PROMPT_EXAMPLES.simulator}
\`\`\`

范例 2（Tabs 方案对比 + 状态徽章）：
\`\`\`iui
${IUI_PROMPT_EXAMPLES.tabs}
\`\`\`

范例 3（Button 触发下一轮追问）：
\`\`\`iui
${IUI_PROMPT_EXAMPLES.followup}
\`\`\``

/**
 * Build the system prompt instructions for a given `Settings.generativeUiMode`.
 * Returns `''` for `'text-only'` or any unrecognized/falsy value so zero tokens are added.
 */
export function buildIuiSystemPrompt(mode) {
  if (mode !== 'auto' && mode !== 'visual-first') return ''
  const routing = mode === 'visual-first' ? ROUTING_VISUAL_FIRST : ROUTING_AUTO
  return [
    '# 交互式回答（Lumen Intelligent UI）',
    routing,
    FENCE_CONTRACT,
    SYNTAX_GUIDE,
    EXAMPLES_SECTION,
  ].join('\n\n')
}

/**
 * Append IUI instructions to an existing system prompt (such as EPUB `selection.system`)
 * without ever overwriting it.
 */
export function mergeSystemPrompt(baseSystem, mode) {
  const base = typeof baseSystem === 'string' ? baseSystem : ''
  const extra = buildIuiSystemPrompt(mode)
  if (!extra) return base
  if (!base) return extra
  return `${base}\n\n${extra}`
}
