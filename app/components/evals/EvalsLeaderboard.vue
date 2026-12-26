<script setup lang="ts">
import { h, resolveComponent } from 'vue'
import type { TableColumn, TableRow } from '@nuxt/ui'

const props = defineProps<{
  rows: ModelRow[]
}>()

// Linked hover with the cost chart and the matrix
const hoveredModel = defineModel<string | null>('hoveredModel', { default: null })

const UButton = resolveComponent('UButton')
const UBadge = resolveComponent('UBadge')
const UAvatar = resolveComponent('UAvatar')
const UTooltip = resolveComponent('UTooltip')
const UIcon = resolveComponent('UIcon')
const UProgress = resolveComponent('UProgress')

function formatShortDate(timestamp: string): string {
  return new Date(timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// Model icon mapping (matched by lowercase prefix of model name)
const modelIconMap: Record<string, string> = {
  claude: 'i-simple-icons-anthropic',
  gpt: 'i-simple-icons-openai',
  cursor: 'i-simple-icons-cursor',
  gemini: 'i-simple-icons-googlegemini',
  devstral: 'i-simple-icons-mistralai',
  minimax: 'i-simple-icons-minimax',
  kimi: 'i-simple-icons-kimi',
  deepseek: 'i-simple-icons-deepseek',
  glm: 'i-simple-icons-zdotai',
  muse: 'i-simple-icons-meta',
  grok: 'i-custom-grok'
}

function getModelIcon(model: string): string {
  const lower = model.toLowerCase()
  for (const [key, icon] of Object.entries(modelIconMap)) {
    if (lower.startsWith(key)) return icon
  }
  return 'i-lucide-box'
}

// Format duration from ms to seconds
function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`
}

// Format average duration (already in seconds) as minutes and seconds
function formatAvgDuration(seconds: number): string {
  if (!seconds) return '—'
  // Round first so 179.6s reads 3m 00s, not 2m 60s
  const total = Math.round(seconds)
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return minutes ? `${minutes}m ${String(rest).padStart(2, '0')}s` : `${rest}s`
}

// Format cost in USD
function formatCost(usd?: number): string {
  if (usd == null) return '—'
  return `$${usd.toFixed(3)}`
}

function mean(values: number[]): number | undefined {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : undefined
}

// Fastest and cheapest of the shown models
const bestDuration = computed(() => {
  const values = props.rows.map(r => r.avgDuration).filter(Boolean)
  return values.length ? Math.min(...values) : undefined
})
const bestCost = computed(() => {
  const values = props.rows.map(r => r.avgCost).filter((v): v is number => v != null)
  return values.length ? Math.min(...values) : undefined
})

// Average row of the shown models
const averages = computed(() => {
  const rows = props.rows
  const evals = rows.reduce((sum, r) => sum + r.totalEvals, 0)
  const successes = rows.reduce((sum, r) => sum + r.successes, 0)
  return {
    successRate: evals ? Math.round((successes / evals) * 100) : 0,
    passAt1: mean(rows.map(r => r.passAt1).filter((v): v is number => v != null)),
    avgDuration: mean(rows.map(r => r.avgDuration).filter(Boolean)) ?? 0,
    avgCost: mean(rows.map(r => r.avgCost).filter((v): v is number => v != null))
  }
})

// The average row keeps the percentage aligned with the rows but has no bar
function successBar(rate: number, bar = true) {
  return h('div', { class: 'flex items-center gap-3 min-w-40' }, [
    bar ? h(UProgress, { modelValue: rate, size: 'sm', class: 'flex-1' }) : h('span', { class: 'flex-1' }),
    h('span', { class: 'w-10 text-right tabular-nums font-medium text-highlighted' }, `${rate}%`)
  ])
}

function formatPercent(value?: number): string {
  return value != null ? `${Math.round(value * 100)}%` : '—'
}

// Column header with its definition in a tooltip, focusable so keyboard users can open it
function headerWithInfo(label: string, description: string) {
  return () => h(UTooltip, { text: description }, () => h('span', {
    tabindex: 0,
    class: 'inline-flex items-center gap-1 whitespace-nowrap rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary'
  }, [
    h('span', {}, label),
    h(UIcon, { name: 'i-lucide-info', class: 'size-3.5 shrink-0 text-dimmed' })
  ]))
}

// Expanded rows state
const expanded = ref({})

// Toggle expand on row click
function onSelect(_e: Event, row: TableRow<ModelRow>) {
  row.toggleExpanded()
}

function onHover(_e: Event, row: TableRow<ModelRow> | null) {
  hoveredModel.value = row?.original.model ?? null
}

// Table columns
const columns: TableColumn<ModelRow>[] = [
  {
    id: 'expand',
    meta: {
      class: {
        th: 'w-0',
        td: 'w-0'
      }
    },
    cell: ({ row }) => h(UButton, {
      'color': 'neutral',
      'variant': 'ghost',
      'icon': 'i-lucide-chevron-right',
      'square': true,
      'size': 'sm',
      'aria-label': '展开',
      'ui': {
        leadingIcon: ['transition-transform', row.getIsExpanded() ? 'duration-200 rotate-90' : '']
      },
      'onClick': (e: Event) => {
        e.stopPropagation()
        row.toggleExpanded()
      },
      'class': 'group-hover:bg-elevated'
    })
  },
  {
    id: 'rank',
    header: '#',
    meta: {
      class: {
        th: 'w-0',
        td: 'w-0 tabular-nums'
      }
    },
    cell: ({ row }) => h('span', {}, row.index + 1)
  },
  {
    accessorKey: 'model',
    header: '模型',
    cell: ({ row }) => h('div', { class: 'flex items-center gap-2.5' }, [
      h(UAvatar, { icon: getModelIcon(row.original.model), size: 'sm', class: 'ring ring-default ring-inset' }),
      h('span', { class: 'font-medium text-highlighted' }, row.original.model),
      h(UBadge, { color: 'neutral', variant: 'soft', size: 'sm' }, () => row.original.agent),
      row.original.tier === 2
        ? h(UTooltip, {
            text: `此前运行了 ${row.original.totalEvals} 项评测，之后未再运行。`
          }, () => h(UBadge, { color: 'neutral', variant: 'outline', size: 'sm' }, () => formatShortDate(row.original.timestamp)))
        : null
    ]),
    footer: () => h('span', { class: 'ps-9.5' }, `Average of ${props.rows.length} models`)
  },
  {
    accessorKey: 'successRate',
    header: headerWithInfo('通过率', '四次尝试中通过任意一次即计为通过，未运行计为失败。'),
    cell: ({ row }) => successBar(row.original.successRate),
    footer: () => successBar(averages.value.successRate, false)
  },
  {
    accessorKey: 'passAt1',
    header: headerWithInfo('首次通过率', '首次尝试即通过的比例，附 95% 置信区间。通过率相同时按首次通过率排名，仍相同时成本低的模型优先。'),
    meta: {
      class: {
        th: 'text-right',
        td: 'text-right tabular-nums'
      }
    },
    cell: ({ row }) => {
      const { passAt1, passAt1Interval } = row.original
      if (passAt1 == null) return h('span', {}, '—')
      return h('span', { class: 'whitespace-nowrap' }, [
        passAt1Interval ? h('span', { class: 'me-1.5 text-xs text-dimmed' }, formatInterval(passAt1Interval)) : null,
        formatPercent(passAt1)
      ])
    },
    footer: () => h('span', {}, formatPercent(averages.value.passAt1))
  },
  {
    accessorKey: 'avgDuration',
    header: headerWithInfo('平均耗时', '单项评测的平均耗时。绿色标记表示用时最短。'),
    meta: {
      class: {
        th: 'text-right',
        td: 'text-right tabular-nums'
      }
    },
    cell: ({ row }) => h('span', {
      class: row.original.avgDuration && row.original.avgDuration === bestDuration.value ? 'text-primary font-medium' : ''
    }, formatAvgDuration(row.original.avgDuration)),
    footer: () => h('span', {}, formatAvgDuration(averages.value.avgDuration))
  },
  {
    accessorKey: 'avgCost',
    header: headerWithInfo('平均标价成本', '按公开标价计算的单项评测平均成本，仅供参考。绿色标记表示成本最低。'),
    meta: {
      class: {
        th: 'text-right',
        td: 'text-right tabular-nums'
      }
    },
    cell: ({ row }) => h('span', {
      class: row.original.avgCost != null && row.original.avgCost === bestCost.value ? 'text-primary font-medium' : ''
    }, formatCost(row.original.avgCost)),
    footer: () => h('span', {}, formatCost(averages.value.avgCost))
  }
]

// Expanded eval table columns
const evalColumns: TableColumn<EvalResultItem>[] = [
  {
    accessorKey: 'evalPath',
    header: 'Evaluation'
  },
  {
    id: 'score',
    header: 'Result',
    meta: {
      class: {
        th: 'text-center',
        td: 'text-center'
      }
    },
    cell: ({ row }) => {
      if (row.original.notAvailable) {
        return h('div', { class: 'flex items-center justify-center' }, [
          h(UTooltip, { text: '尚未运行，计为未通过。' }, () => h(UBadge, { color: 'neutral', variant: 'outline' }, () => '未评测'))
        ])
      }
      const { success, passedRuns, totalRuns } = row.original.result
      const children = [
        h(UBadge, {
          color: success ? 'success' : 'neutral',
          variant: success ? 'subtle' : 'outline'
        }, () => success ? '通过' : '未通过')
      ]
      if (totalRuns && totalRuns > 1) {
        children.push(h(UTooltip, {
          text: `${totalRuns} 次尝试中有 ${passedRuns} 次通过`
        }, () => h(UBadge, {
          color: 'neutral',
          variant: 'subtle'
        }, () => `${passedRuns}/${totalRuns}`)))
      }
      return h('div', { class: 'flex items-center justify-center gap-1.5' }, children)
    }
  },
  {
    id: 'duration',
    header: 'Duration',
    meta: {
      class: {
        th: 'text-right',
        td: 'text-right'
      }
    },
    cell: ({ row }) => h('span', {}, row.original.notAvailable ? '—' : formatDuration(row.original.result.duration))
  }
]

// Previously measured rows are dimmed so current models stand out when both are shown,
// and the hovered model is highlighted
const tableMeta = {
  class: {
    tr: (row: TableRow<ModelRow>) => [
      row.original.tier === 2 ? 'opacity-60' : '',
      hoveredModel.value === row.original.model ? 'bg-elevated/50' : ''
    ].join(' ')
  }
}
</script>

<template>
  <UTable
    v-model:expanded="expanded"
    :data="rows"
    :columns="columns"
    :meta="tableMeta"
    :ui="{
      thead: '[&>tr]:bg-elevated/50 border-b border-default',
      tfoot: '[&>tr]:bg-elevated/50 border-t border-default',
      tr: 'peer peer-data-[expanded=true]:[&>td]:p-4! group transition-[background-color,opacity] cursor-default',
      td: 'py-2.5'
    }"
    class="flex-1 border border-default rounded-lg"
    @select="onSelect"
    @hover="onHover"
  >
    <template #expanded="{ row }">
      <UTable
        :data="row.original.evals"
        :columns="evalColumns"
        :ui="{
          thead: '[&>tr]:bg-elevated/50 border-b border-default',
          tr: 'py-2.5',
          td: 'py-2.5'
        }"
        class="flex-1 border border-default rounded-lg"
      />
    </template>
  </UTable>
</template>
