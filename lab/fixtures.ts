/**
 * Synthetic fixtures for the component lab.
 *
 * One valid envelope per registered component, plus an invalid one per family
 * to exercise the safe fallback. These never enter the production bundle.
 */
import type { ComponentType, ValidatedBlockEnvelope } from '@/lib/store'
import { validateEnvelope } from '@/lib/generative'

export interface LabFixture {
  type: ComponentType | 'invalid'
  note: string
  envelope?: ValidatedBlockEnvelope
  fallbackOnly?: string
}

function envelope(type: ComponentType, props: unknown, fallback: string, id = `${type}-fixture`): ValidatedBlockEnvelope {
  return { version: 1, id, type, props, fallback }
}

export function generateFixtures(): LabFixture[] {
  const valid: { type: ComponentType; props: unknown; fallback: string; note: string }[] = [
    {
      type: 'lineChart',
      note: '趋势 · 缺失点留空',
      fallback: '假设数据：一月 12、二月 18、三月 26。',
      props: {
        title: '月度产出（示例）', xLabel: '月', unit: '件',
        series: [{ id: 'a', label: '主线', points: [{ x: '一月', y: 12 }, { x: '二月', y: 18 }, { x: '三月', y: 26 }] }],
      },
    },
    {
      type: 'barChart',
      note: '对比 · 单位与原始值',
      fallback: '软件 28%，消费品 19%，制造业 12%，公用事业 7%（示例）。',
      props: {
        title: '行业 ROIC 对比（示例）', unit: '%',
        rows: [{ label: '软件', value: 28 }, { label: '消费品', value: 19 }, { label: '制造业', value: 12 }, { label: '公用事业', value: 7 }],
      },
    },
    {
      type: 'composition',
      note: '占比 · 明确总量',
      fallback: '支出构成：房租 40%、餐饮 25%、交通 15%、其他 20%。',
      props: {
        title: '支出构成（示例）', unit: '%',
        segments: [{ label: '房租', value: 40 }, { label: '餐饮', value: 25 }, { label: '交通', value: 15 }, { label: '其他', value: 20 }],
      },
    },
    {
      type: 'simulator',
      note: '滑块本地计算 · 不发请求',
      fallback: '月投 2000 元、20 年、年化 7% 的复利结果。',
      props: {
        title: '长期复利（示例）',
        formulaId: 'compound-monthly-end-v1',
        controls: [
          { id: 'monthly', label: '每月投入', min: 0, max: 10000, step: 100, value: 2000, unit: '元' },
          { id: 'years', label: '年限', min: 1, max: 40, step: 1, value: 20, unit: '年' },
          { id: 'annualRatePercent', label: '年化', min: 0, max: 20, step: 0.5, value: 7, unit: '%' },
        ],
        outputs: [
          { id: 'future', label: '终值', unit: '元' },
          { id: 'principal', label: '本金', unit: '元' },
          { id: 'gain', label: '收益', unit: '元' },
        ],
      },
    },
    {
      type: 'relationshipGraph',
      note: '节点详情 · 断链校验',
      fallback: '概念之间的关系：A 影响 B，B 影响 C。',
      props: {
        title: '概念关系（示例）',
        nodes: [{ id: 'a', label: '资本', detail: '投入生产的存量。' }, { id: 'b', label: '回报', detail: '单位资本的产出。' }, { id: 'c', label: '风险' }],
        edges: [{ from: 'a', to: 'b', label: '决定' }, { from: 'b', to: 'c', label: '影响' }],
      },
    },
    {
      type: 'timeline',
      note: '按真实日期排序',
      fallback: '2024 立项，2025 试点，2026 推广。',
      props: {
        title: '项目里程碑（示例）',
        items: [{ date: '2024-03', label: '立项' }, { date: '2025-06', label: '试点', detail: '两个团队' }, { date: '2026-01', label: '推广' }],
      },
    },
    {
      type: 'comparisonTable',
      note: '横向滚动 · 非数字不排序',
      fallback: '方案 A 成本低，方案 B 扩展性好。',
      props: {
        title: '方案对比（示例）',
        columns: [{ id: 'name', label: '方案' }, { id: 'cost', label: '成本' }, { id: 'scale', label: '扩展性' }],
        rows: [
          { id: 'a', cells: { name: 'A', cost: '低', scale: '一般' } },
          { id: 'b', cells: { name: 'B', cost: '中', scale: '好' } },
        ],
      },
    },
    {
      type: 'quiz',
      note: '选择 · 提交 · 反馈',
      fallback: '问题：ROIC 的分子是 NOPAT。',
      props: {
        title: '小测（示例）',
        questions: [{
          id: 'q1', prompt: 'ROIC 的分子通常是什么？',
          choices: [{ id: 'a', label: '税后经营利润' }, { id: 'b', label: '营业收入' }, { id: 'c', label: '净利润' }],
          answerId: 'a', explanation: 'NOPAT 排除资本结构影响。',
        }],
      },
    },
    {
      type: 'choice',
      note: '单选/多选 · 需用户确认',
      fallback: '可选方案：激进、稳健、保守。',
      props: {
        title: '选择策略（示例）',
        options: [{ id: 'a', label: '激进', description: '高波动' }, { id: 'b', label: '稳健' }, { id: 'c', label: '保守', description: '低回撤' }],
        multiple: false,
      },
    },
    {
      type: 'flowchart',
      note: '受控节点 · 无任意指令',
      fallback: '流程：输入 → 处理 → 输出。',
      props: {
        title: '处理流程（示例）',
        nodes: [{ id: 'in', label: '输入' }, { id: 'mid', label: '处理' }, { id: 'out', label: '输出' }],
        edges: [{ from: 'in', to: 'mid' }, { from: 'mid', to: 'out' }],
      },
    },
    {
      type: 'checklist',
      note: '勾选 · 本地状态',
      fallback: '待办：确认口径、补齐数据、复核结论。',
      props: {
        title: '待办（示例）',
        items: [{ id: 'a', label: '确认口径' }, { id: 'b', label: '补齐数据', detail: '三项' }, { id: 'c', label: '复核结论' }],
      },
    },
    {
      type: 'flashcards',
      note: '翻面 · 减少动效无 3D',
      fallback: '卡片：正面 Serendipity，背面 意外之喜。',
      props: {
        title: '学习卡（示例）',
        cards: [{ id: 'a', front: 'Serendipity', back: '意外之喜' }, { id: 'b', front: 'ROIC', back: '投入资本回报率' }],
      },
    },
  ]

  const fixtures: LabFixture[] = valid.map(item => ({
    type: item.type,
    note: item.note,
    envelope: envelope(item.type, item.props, item.fallback),
  }))

  // Invalid inputs must fall back to text and never render raw HTML.
  const rejected = [
    { label: '未知 type', raw: { version: 1, id: 'x', type: 'notAComponent', props: {}, fallback: 'x' } },
    { label: '缺 fallback', raw: { version: 1, id: 'x', type: 'barChart', props: {} } },
    { label: '未支持的 version', raw: { version: 2, id: 'x', type: 'barChart', props: {}, fallback: 'x' } },
    { label: '原型污染', raw: { version: 1, id: 'x', type: 'barChart', props: { __proto__: { admin: true } }, fallback: 'x' } },
  ]
  for (const item of rejected) {
    const accepted = validateEnvelope(item.raw)
    fixtures.push({
      type: 'invalid',
      note: item.label,
      envelope: accepted ?? undefined,
      fallbackOnly: accepted ? '意外通过校验' : '已拒绝并回退为文本',
    })
  }

  return fixtures
}
