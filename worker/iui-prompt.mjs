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

// Keep fixture examples above for regression tests. Never inject three prebuilt layouts
// into every ordinary answer: choose a representation by what the reader can test.
const ROUTING_AUTO = '意图路由（auto）：先用充分、清晰的文字把问题本身讲透。如果改变一个假设、视角、边界条件或变量，会让读者得到文字难以提供的发现，可以插入就地实验来加深理解——互动是深化理解的手段，而不是为了缩短文字解释或替代推导。无需实验时用自然文字，不要为了丰富而画图。'
const ROUTING_VISUAL_FIRST = '意图路由（visual-first）：优先构思一次有意义的操作及其可观察后果，同时保留充分的正文推导与解释；若互动并不带来额外理解，仍使用自然文字。不要以领域或关键词决定形式。'
const GUIDE = [
  '正文用 Markdown，重要推理、推导和结论必须在围栏外说清。仅交互放在独立的顶层 ```iui 围栏。用一项假设变化引出观察，而非一排卡片。教学模型写明变量、单位、边界与简化；价值判断不是数值评分。',
  '块内纯本地：<state x={2} stage="before" /> 声明；<derive y={x ** 2} /> 联动；{#if cond}…{:else}…{/if} 和 {#each rows.slice(0, 12) as row}…{/each}。一个状态可驱动不同图形、文字、按钮和计算结果。',
  '组合 <box> <row wrap> <grid columns={2}> <text> <title>，或 <svg viewBox="0 0 240 100" aria-label="示意图"><circle cx={x} cy={50} r={5} fill="currentColor" /></svg>。可用 path/g/line/rect/text、Math.sin/cos/PI、min/max/abs/round。所有控件有文字或 aria-label，不硬编码屏宽。',
  '滑块：<Slider min={0} max={10} step={1} bind:value={x}><SliderControl><SliderTrack><SliderIndicator /><SliderThumb aria-label="参数" /></SliderTrack></SliderControl></Slider>。动画：<state t={0} /><PhaseControl label="演示进度" bind:value={t} />，t 从 0 到 1，绑定几何或解释，用户手动拖动或播放。',
  '对照/思想实验可用 <Button on:click={stage = "after"}>只改变一个条件</Button>、Tabs/TabsList/TabsTab/TabsPanel 或 Switch/SwitchThumb；Chart、Stat、DataTable 按需。send("根据我的选择继续", {stage}) 只能挂在明示的 Button on:click；用户会在宿主界面核对后发送。调参、翻页和播放都不请求模型。',
  '不要写程序、HTML 页面、CSS、外链资源、文件访问、工具调用或后台查询；引用链接放在正文。错误组件独立降级；不要依赖组件才能理解回答。',
].join('\n')

export function buildIuiSystemPrompt(mode) {
  if (mode !== 'auto' && mode !== 'visual-first') return ''
  return ['# 交互式回答（Lumen Intelligent UI）', mode === 'visual-first' ? ROUTING_VISUAL_FIRST : ROUTING_AUTO, GUIDE].join('\n')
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
