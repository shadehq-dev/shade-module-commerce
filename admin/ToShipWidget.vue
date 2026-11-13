<script setup lang="ts">
/**
 * Orders to ship on the dashboard (decision 0009 point 22): the paid orders not marked shipped yet, the same count as the
 * sidebar's badge, and the way to the orders.
 */
const { t } = useI18n()

const { data, status, error, refresh } = await useFetch<{ count: number }>('/api/plugins/commerce/orders/to-ship-count', {
  default: () => ({ count: 0 })
})
</script>

<template>
  <div class="flex flex-col gap-3 text-sm" data-testid="commerce-to-ship-widget">
    <ListError v-if="error" :error="error" @retry="refresh()" />
    <USkeleton v-else-if="status === 'pending'" class="h-10 w-full" />
    <template v-else>
      <p v-if="data.count > 0" class="flex items-baseline gap-2">
        <span class="text-3xl font-semibold text-highlighted">{{ data.count }}</span>
        <span class="text-muted">{{ t('commerce.widgets.toShipCount', data.count) }}</span>
      </p>
      <p v-else class="text-muted">
        {{ t('commerce.widgets.toShipEmpty') }}
      </p>
    </template>
    <div>
      <UButton
        size="sm"
        color="neutral"
        variant="ghost"
        to="/plugins/commerce/orders"
        :label="t('commerce.widgets.toShipOpen')"
      />
    </div>
  </div>
</template>
