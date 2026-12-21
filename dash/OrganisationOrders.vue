<script setup lang="ts">
/**
 * An organisation's orders and delivery addresses on SHADE's Organisations screen (SHADE decision 0009 point 28): the
 * newest orders (number, status, total, when), how many there are and the way to the orders, then the addresses its
 * buyers keep. Read through the module's own route, with the team member's rights (`commerce.orders.read`).
 */
import type { ModuleOrganisationPanelProps } from '@shadestack/module-sdk/shared'
import { formatMoney } from '@shadestack/module-sdk/shared'
import { eur } from '../shared/money'
import type { OrderStatus, OrganisationAddress } from '../shared/schema'
import { ORDER_STATUS_TONES } from './order-status'

// Spelled out for the Vue compiler, which cannot follow the SDK's re-export; the annotation keeps it the SDK's shape.
const props: ModuleOrganisationPanelProps = defineProps<{ organisation: { readonly id: string, readonly name: string } }>()
const { t, locale } = useI18n()

interface OrganisationPanel {
  approvalAboveCents: number | null
  count: number
  orders: { id: string, number: string, status: OrderStatus, totalCents: number, createdAt: string }[]
  addresses: OrganisationAddress[]
}
const { data, status, error, refresh } = await useFetch<OrganisationPanel>(() => `/api/packages/commerce/organisations/${props.organisation.id}`, {
  default: () => ({ approvalAboveCents: null, count: 0, orders: [], addresses: [] })
})

// The organisation's approval amount (M4d): orders above it wait for one of its approvers. Empty: none wait.
const can = useCan()
const toast = useToast()
const approvalEuros = ref<number | null>(null)
watch(() => data.value.approvalAboveCents, (cents) => {
  approvalEuros.value = cents === null ? null : cents / 100
}, { immediate: true })
async function saveApproval() {
  const euros = approvalEuros.value
  try {
    await $fetch<{ approvalAboveCents: number | null }>(`/api/packages/commerce/organisations/${props.organisation.id}/settings` as string, { method: 'PUT', body: { approvalAboveCents: euros === null || Number.isNaN(euros) ? null : Math.round(euros * 100) } })
    toast.add({ title: t('commerce.organisationPanel.approvalSaved'), color: 'success' })
    await refresh()
  } catch (error) {
    toast.add({ title: t('commerce.organisationPanel.approvalFailed'), description: apiErrorMessage(error), color: 'error' })
  }
}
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
    <form v-if="can('commerce.orders.manage')" class="flex flex-wrap items-end gap-2" data-testid="commerce-organisation-approval" @submit.prevent="saveApproval">
      <UFormField :label="t('commerce.organisationPanel.approvalAbove')" :description="t('commerce.organisationPanel.approvalAboveHelp')">
        <UInputNumber v-model="approvalEuros" :min="0" :step="1" class="w-40" />
      </UFormField>
      <UButton type="submit" color="neutral" variant="outline" :label="t('commerce.organisationPanel.approvalSave')" />
    </form>
    <p v-else-if="data.approvalAboveCents !== null" class="text-sm text-muted">
      {{ t('commerce.organisationPanel.approvalAboveIs', { amount: formatMoney(eur(data.approvalAboveCents), locale) }) }}
    </p>
    <ContactPanelList
      :items="orders"
      :pending="status === 'pending'"
      :error="error"
      :empty="t('commerce.organisationPanel.none')"
      :more="more > 0 ? t('commerce.contactPanel.more', more) : undefined"
      to="/modules/commerce/orders"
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
