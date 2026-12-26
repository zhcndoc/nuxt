import { getAgentSiteUrl } from '#agent-discovery'
import rawData from '~~/public/agent-results.json'

interface Row {
  model: string
  agent: string
  timestamp: string
  successRate: number
  passAt1?: number
  passAt1Interval?: [number, number]
  avgDuration?: number
  avgCost?: number
  tier: 1 | 2
}

// Same order as the table on /evals, which compares success rates as whole percents.
function sortRows(a: Row, b: Row): number {
  const aSuccess = Math.round(a.successRate * 100)
  const bSuccess = Math.round(b.successRate * 100)
  if (bSuccess !== aSuccess) return bSuccess - aSuccess
  const aPassAt1 = a.passAt1 ?? -1
  const bPassAt1 = b.passAt1 ?? -1
  if (bPassAt1 !== aPassAt1) return bPassAt1 - aPassAt1
  const aCost = a.avgCost ?? Infinity
  const bCost = b.avgCost ?? Infinity
  if (aCost !== bCost) return aCost - bCost
  return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
}

function formatDate(timestamp: string, month: 'long' | 'short' = 'long'): string {
  return new Date(timestamp).toLocaleDateString('zh-CN', { month, day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

const percent = (value?: number) => value == null ? 'N/A' : `${Math.round(value * 100)}%`
const firstTry = (row: Row) => row.passAt1Interval ? `${percent(row.passAt1)} (${formatInterval(row.passAt1Interval)})` : percent(row.passAt1)
const seconds = (value?: number) => value ? `${value.toFixed(2)}s` : 'N/A'
const cost = (value?: number | null) => value == null ? 'N/A' : `$${value.toFixed(3)}`

export default defineEventHandler((event) => {
  const domain = getAgentSiteUrl(event)
  const experiments = new Map(rawData.metadata.experiments.map(experiment => [experiment.name, experiment]))

  const rows = Object.entries(rawData.results).map(([name, evals]): Row => {
    const experiment = experiments.get(name)
    return {
      model: experiment?.modelName || name,
      agent: experiment?.agentHarness || '未知',
      timestamp: experiment?.timestamp || '',
      successRate: evals.length ? evals.filter(e => e.result.success).length / evals.length : 0,
      passAt1: experiment?.passAt1,
      passAt1Interval: experiment?.passAt1 != null ? wilsonInterval(evals.filter(e => e.result.firstRunSuccess).length, evals.length) : undefined,
      avgDuration: experiment?.avgDuration,
      avgCost: experiment?.avgCostUsd ?? undefined,
      tier: experiment?.tier === 2 ? 2 : 1
    }
  }).sort(sortRows)

  const current = rows.filter(row => row.tier === 1)
  const previous = rows.filter(row => row.tier === 2)

  // How many current models pass each eval. A current model that hasn't run an eval yet counts as not passed.
  const currentNames = Object.keys(rawData.results).filter(name => experiments.get(name)?.tier !== 2)
  const evalPaths = [...new Set(currentNames.flatMap(name => rawData.results[name as keyof typeof rawData.results].map(e => e.evalPath)))].sort()
  const passes = (evalPath: string) => currentNames.filter(name =>
    rawData.results[name as keyof typeof rawData.results].some(e => e.evalPath === evalPath && e.result.success)
  ).length

  const lines: string[] = [
    '# Nuxt AI 智能体评测',
    '',
    '> AI 编程智能体在 Nuxt 代码生成任务中的表现，衡量通过率和运行耗时。',
    '',
    `- **最近运行日期** ${formatDate(rawData.metadata.exportedAt)}`,
    '- **来源** https://github.com/nuxt/nuxt-evals',
    `- **网页** ${domain}/evals`,
    '',
    '## 当前模型',
    '',
    '评测变更时重新运行。',
    '',
    '| 模型 | 智能体 | 通过率 | 首次通过率 | 平均耗时 | 平均标价成本 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...current.map(row => `| ${row.model} | ${row.agent} | ${percent(row.successRate)} | ${firstTry(row)} | ${seconds(row.avgDuration)} | ${cost(row.avgCost)} |`),
    ''
  ]

  if (previous.length) {
    lines.push(
      '## 历史模型',
      '',
      '已被替代的模型保留上次评测结果，并注明最后运行日期。此后未再次运行。',
      '',
      '| 模型 | 最近运行日期 | 智能体 | 通过率 | 首次通过率 | 平均耗时 | 平均标价成本 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...previous.map(row => `| ${row.model} | ${formatDate(row.timestamp, 'short')} | ${row.agent} | ${percent(row.successRate)} | ${firstTry(row)} | ${seconds(row.avgDuration)} | ${cost(row.avgCost)} |`),
      ''
    )
  }

  lines.push(
    '## 评测项目',
    '',
    `在当前的 ${currentNames.length} 个模型中，通过每项评测的模型数。`,
    '',
    '| 评测 | 通过的当前模型数 |',
    '| --- | --- |',
    ...evalPaths.map(evalPath => `| \`${evalPath}\` | ${passes(evalPath)}/${currentNames.length} |`),
    '',
    '## 评分规则',
    '',
    '- **评测**。每项评测都是一个附带任务提示的 Nuxt 应用。智能体在干净的沙箱中完成任务，随后应用须成功构建并通过评测的 Vitest 检查。',
    '- **通过率**。四次尝试中任意一次通过便计为通过，当前模型尚未运行的评测计为未通过。',
    '- **首次通过率**。首次尝试便通过的比例，附带 95% Wilson 置信区间。每项评测只有一次首尝机会，因此区间较宽。通过率相同时先比较首次通过率，再按成本从低到高排列。',
    '- **平均耗时**。每项评测的平均耗时。',
    '- **平均标价成本**。按公开标价估算的单项评测平均成本，仅供参考。',
    ''
  )

  setResponseHeader(event, 'Content-Type', 'text/markdown; charset=utf-8')
  setResponseHeader(event, 'Link', [
    `<${domain}/evals>; rel="canonical"`,
    `<${domain}/evals>; rel="alternate"; type="text/html"`
  ].join(', '))
  return lines.join('\n')
})
