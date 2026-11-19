<script setup lang="ts">
/**
 * An organisation's orders and delivery addresses on SHADE's Organisations screen (SHADE decision 0054 point 8): the
 * newest orders (number, status, total, when), how many there are and the way to the orders, then the addresses its
 * buyers keep. Read through the plugin's own route, with the team member's rights (`commerce.orders.read`).
 */
import type { PluginOrganisationPanelProps } from '@shadestack/plugin-sdk/shared'
import { formatMoney } from '@shadestack/plugin-sdk/shared'
import { eur } from '../shared/money'
import type { OrderStatus, OrganisationAddress } from '../shared/schema'
import { ORDER_STATUS_TONES } from './order-status'

// Spelled out for the Vue compiler, which cannot follow the SDK's re-export; the annotation keeps it the SDK's shape.
const props: PluginOrganisationPanelProps = defineProps<{ organisation: { readonly id: string, readonly name: string } }>()
const { t, locale } = useI18n()

interface OrganisationPanel {
  count: number
  orders: { id: string, number: string, status: OrderStatus, totalCents: number, createdAt: string }[]
  addresses: OrganisationAddress[]
}
const { data, status, error, refresh } = await useFetch<OrganisationPanel>(() => `/api/plugins/commerce/organisations/${props.organisation.id}`, {
  default: () => ({ count: 0, orders: [], addresses: [] })
})
const placed = (iso: string) => new Date(iso).toLocaleDateString(locale.value, { dateStyle: 'medium' })
const orders = computed(() => data.value.orders.map(order => ({
  key: order.id,
  title: order.number,
  mono: true,
  detail: placed(order.createdAt),
  value: formatMoney(eur(order.totalCents), locale.value),
  status: { label: t(`commerce.status.${order.status}`), tone: ORDER_STATUS_TONES[order.status] }
})))
const more = computed(() => data.value.count - data.value.orders.length)
const addresses = computed(() => data.value.addresses.map(address => ({
  key: address.id,
  title: address.label,
  detail: [address.name, address.address.line1, `${address.address.postalCode} ${address.address.city}`, address.address.country].join(', ')
})))
</script>

<template>
  <div class="flex flex-col gap-4">
    <ContactPanelList
      :items="orders"
      :pending="status === 'pending'"
      :error="error"
      :empty="t('commerce.organisationPanel.none')"
      :more="more > 0 ? t('commerce.contactPanel.more', more) : undefined"
      to="/plugins/commerce/orders"
      :open="t('commerce.contactPanel.open')"
      data-testid="commerce-organisation-orders"
      @retry="refresh()"
    />
    <section v-if="addresses.length" class="flex flex-col gap-2">
      <h3 class="text-sm font-medium text-highlighted">
        {{ t('commerce.organisationPanel.addresses') }}
      </h3>
      <ul class="flex flex-col gap-1 text-sm" data-testid="commerce-organisation-addresses">
        <li v-for="address in addresses" :key="address.key">
          <span class="font-medium text-highlighted">{{ address.title }}</span>
          <span class="block text-muted [overflow-wrap:anywhere]">{{ address.detail }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>
