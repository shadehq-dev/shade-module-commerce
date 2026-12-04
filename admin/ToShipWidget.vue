<script setup lang="ts">
/**
 * Orders to ship on the dashboard (decision 0012 point 22): the paid orders not marked shipped yet, the same count as the
 * sidebar's badge, the oldest few of them (number, customer, total), and the way to the orders.
 */
import { formatMoney } from '@shadestack/module-sdk/shared'
import { eur } from '../shared/money'

const { t, locale } = useI18n()

interface ToShip { count: number, items: { id: string, number: string, name: string, totalCents: number, createdAt: string }[] }
const { data, status, error, refresh } = await useFetch<ToShip>('/api/packages/commerce/orders/to-ship', {
  default: () => ({ count: 0, items: [] })
})
const more = computed(() => data.value.count - data.value.items.length)
</script>

<template>
  <div class="flex flex-1 flex-col gap-3 text-sm" data-testid="commerce-to-ship-widget">
    <ListError v-if="error" :error="error" @retry="refresh()" />
    <USkeleton v-else-if="status === 'pending'" class="h-24 w-full" />
    <template v-else>
      <p v-if="data.count > 0" class="flex items-baseline gap-2">
        <span class="text-3xl font-semibold text-highlighted tabular-nums">{{ data.count }}</span>
        <span class="text-muted">{{ t('commerce.widgets.toShipCount', data.count) }}</span>
      </p>
      <p v-else class="text-muted">
        {{ t('commerce.widgets.toShipEmpty') }}
      </p>
      <ul v-if="data.items.length" class="flex flex-col divide-y divide-default" data-testid="commerce-to-ship-list">
        <li v-for="item in data.items" :key="item.id" class="flex items-baseline gap-3 py-2">
          <span class="shrink-0 font-mono text-xs text-muted">{{ item.number }}</span>
          <span class="min-w-0 flex-1 truncate font-medium text-highlighted">{{ item.name }}</span>
          <span class="shrink-0 tabular-nums">{{ formatMoney(eur(item.totalCents), locale) }}</span>
        </li>
      </ul>
      <p v-if="more > 0" class="text-muted">
        {{ t('commerce.widgets.toShipMore', more) }}
      </p>
    </template>
    <div class="mt-auto">
      <UButton
        size="sm"
        color="primary"
        variant="link"
        trailing-icon="i-lucide-arrow-right"
        class="px-0"
        to="/plugins/commerce/orders"
        :label="t('commerce.widgets.toShipOpen')"
      />
    </div>
  </div>
</template>
