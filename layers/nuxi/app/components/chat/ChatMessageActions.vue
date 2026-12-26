<script setup lang="ts">
import type { UIMessage } from 'ai'
import type { DropdownMenuItem } from '@nuxt/ui'
import { format, isToday, isYesterday } from 'date-fns'

const props = defineProps<{
  message: UIMessage
  vote: boolean | null
  streaming?: boolean
  chatId?: string
  canRegenerate?: boolean
}>()

const emit = defineEmits<{
  vote: [message: UIMessage, isUpvoted: boolean]
  regenerate: []
}>()

const { copy, copied } = useClipboard()
const { refresh: refreshChats } = useChats()
const toast = useToast()

const textContent = computed(() => {
  return stripFollowUpSuggestions(props.message.parts
    .filter(p => p.type === 'text')
    .map(p => (p as { text: string }).text)
    .join('\n'))
})

const createdAt = computed(() => {
  const raw = (props.message.metadata as { createdAt?: string } | undefined)?.createdAt
  return raw ? new Date(raw) : null
})

const dateLabel = computed(() => {
  if (!createdAt.value) return null
  const d = createdAt.value
  const time = format(d, 'HH:mm')
  if (isToday(d)) return `今天 ${time}`
  if (isYesterday(d)) return `昨天 ${time}`
  return format(d, 'yyyy-MM-dd HH:mm')
})

const isBranching = ref(false)

async function branch() {
  if (!props.chatId || isBranching.value) return
  isBranching.value = true
  try {
    const { id } = await $fetch<{ id: string }>(`/api/chats/${props.chatId}/branch`, {
      method: 'POST',
      body: { messageId: props.message.id }
    })
    await refreshChats()
    await navigateTo(`/dashboard/chat/${id}`)
  } catch {
    toast.add({
      description: '创建对话分支失败',
      icon: 'i-lucide-alert-circle',
      color: 'error'
    })
  } finally {
    isBranching.value = false
  }
}

const moreItems = computed<DropdownMenuItem[][]>(() => {
  const items: DropdownMenuItem[] = []
  if (dateLabel.value) {
    items.push({ type: 'label', label: dateLabel.value })
  }
  if (props.chatId) {
    items.push({
      label: '在新对话中创建分支',
      icon: 'i-lucide-git-branch',
      disabled: isBranching.value,
      onSelect: branch
    })
  }
  return [items]
})
</script>

<template>
  <Transition
    enter-from-class="opacity-0 translate-y-0.5 motion-reduce:translate-y-0"
    enter-active-class="transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none"
  >
    <div v-if="!streaming" class="flex items-center gap-0.5">
      <UTooltip :text="copied ? '已复制' : '复制'">
        <UButton
          :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
          :aria-label="copied ? '已复制' : '复制回复'"
          color="neutral"
          variant="ghost"
          size="xs"
          @click="copy(textContent)"
        />
      </UTooltip>

      <UTooltip text="有帮助">
        <UButton
          icon="i-lucide-thumbs-up"
          aria-label="将回复标记为有帮助"
          :aria-pressed="vote === true ? 'true' : 'false'"
          :color="vote === true ? 'success' : 'neutral'"
          variant="ghost"
          size="xs"
          @click="emit('vote', message, true)"
        />
      </UTooltip>

      <UTooltip text="没有帮助">
        <UButton
          icon="i-lucide-thumbs-down"
          aria-label="将回复标记为没有帮助"
          :aria-pressed="vote === false ? 'true' : 'false'"
          :color="vote === false ? 'error' : 'neutral'"
          variant="ghost"
          size="xs"
          @click="emit('vote', message, false)"
        />
      </UTooltip>

      <UTooltip v-if="canRegenerate" text="重新生成">
        <UButton
          icon="i-lucide-rotate-ccw"
          aria-label="重新生成回复"
          color="neutral"
          variant="ghost"
          size="xs"
          @click="emit('regenerate')"
        />
      </UTooltip>

      <UDropdownMenu
        v-if="moreItems[0]?.length"
        :items="moreItems"
        :content="{ align: 'start', side: 'top' }"
      >
        <UButton
          icon="i-lucide-ellipsis"
          aria-label="更多选项"
          color="neutral"
          variant="ghost"
          size="xs"
        />
      </UDropdownMenu>
    </div>
  </Transition>
</template>
