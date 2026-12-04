<script setup lang="ts">
/**
 * A contact's orders on SHADE's People screen (SHADE decision 0002 point 24.5): the newest ones (number, status, total,
 * when), how many there are, and the way to the orders. Read through the module's own route, with the team member's
 * rights (`commerce.orders.read`).
 */
import type { ModuleContactPanelProps } from '@shadestack/module-sdk/shared'
import { formatMoney } from '@shadestack/module-sdk/shared'
import { eur } from '../shared/money'
import type { OrderStatus } from '../shared/schema'
import { ORDER_STATUS_TONES } from './order-status'

// Spelled out for the Vue compiler, which cannot follow the SDK's re-export; the annotation keeps it the SDK's shape.
const props: ModuleContactPanelProps = defineProps<{ contact: { readonly id: string, readonly email: string, readonly confirmedAt: string | null, readonly language: string | null, readonly accountId: string | null } }>()
const { t, locale } = useI18n()

interface ContactOrders { count: number, items: { id: string, number: string, status: OrderStatus, totalCents: number, createdAt: string }[] }
const { data, status, error, refresh } = await useFetch<ContactOrders>(() => `/api/packages/commerce/contacts/${props.contact.id}/orders`, {
  default: () => ({ count: 0, items: [] })
})
const placed = (iso: string) => new Date(iso).toLocaleDateString(locale.value, { dateStyle: 'medium' })
const items = computed(() => data.value.items.map(order => ({
  key: order.id,
  title: order.number,
  mono: true,
  detail: placed(order.createdAt),
  value: formatMoney(eur(order.totalCents), locale.value),
  status: { label: t(`commerce.status.${order.status}`), tone: ORDER_STATUS_TONES[order.status] }
})))
const more = computed(() => data.value.count - data.value.items.length)
</script>

<template>
  <ContactPanelList
    :items="items"
    :pending="status === 'pending'"
    :error="error"
    :empty="t('commerce.contactPanel.none')"
    :more="more > 0 ? t('commerce.contactPanel.more', more) : undefined"
    to="/plugins/commerce/orders"
    :open="t('commerce.contactPanel.open')"
    data-testid="commerce-contact-orders"
    @retry="refresh()"
  />
</template>
