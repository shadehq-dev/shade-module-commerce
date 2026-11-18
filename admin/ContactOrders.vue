<script setup lang="ts">
/**
 * A contact's orders on SHADE's People screen (SHADE decision 0053 point 6.5): the newest ones (number, status, total,
 * when), how many there are, and the way to the orders. Read through the plugin's own route, with the team member's
 * rights (`commerce.orders.read`).
 */
import type { PluginContactPanelProps } from '@shadestack/plugin-sdk/shared'
import { formatMoney } from '@shadestack/plugin-sdk/shared'
import { eur } from '../shared/money'
import type { OrderStatus } from '../shared/schema'

// Spelled out for the Vue compiler, which cannot follow the SDK's re-export; the annotation keeps it the SDK's shape.
const props: PluginContactPanelProps = defineProps<{ contact: { readonly id: string, readonly email: string, readonly confirmedAt: string | null, readonly language: string | null, readonly accountId: string | null } }>()
const { t, locale } = useI18n()

interface ContactOrders { count: number, items: { id: string, number: string, status: OrderStatus, totalCents: number, createdAt: string }[] }
const { data, status, error, refresh } = await useFetch<ContactOrders>(() => `/api/plugins/commerce/contacts/${props.contact.id}/orders`, {
  default: () => ({ count: 0, items: [] })
})
const more = computed(() => data.value.count - data.value.items.length)
const placed = (iso: string) => new Date(iso).toLocaleDateString(locale.value, { dateStyle: 'medium' })
</script>

<template>
  <div class="flex flex-col gap-3 text-sm" data-testid="commerce-contact-orders">
    <ListError v-if="error" :error="error" @retry="refresh()" />
    <USkeleton v-else-if="status === 'pending'" class="h-16 w-full" />
    <template v-else>
      <p v-if="!data.items.length" class="text-muted">
        {{ t('commerce.contactPanel.none') }}
      </p>
      <ul v-else class="flex flex-col divide-y divide-default">
        <li v-for="order in data.items" :key="order.id" class="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
          <span class="shrink-0 font-mono text-xs text-muted">{{ order.number }}</span>
          <UBadge variant="subtle" color="neutral">
            {{ t(`commerce.status.${order.status}`) }}
          </UBadge>
          <span class="min-w-0 flex-1 text-muted">{{ placed(order.createdAt) }}</span>
          <span class="shrink-0 tabular-nums">{{ formatMoney(eur(order.totalCents), locale) }}</span>
        </li>
      </ul>
      <p v-if="more > 0" class="text-muted">
        {{ t('commerce.contactPanel.more', more) }}
      </p>
    </template>
    <div>
      <UButton
        size="sm"
        color="primary"
        variant="link"
        trailing-icon="i-lucide-arrow-right"
        class="px-0"
        to="/plugins/commerce/orders"
        :label="t('commerce.contactPanel.open')"
      />
    </div>
  </div>
</template>
