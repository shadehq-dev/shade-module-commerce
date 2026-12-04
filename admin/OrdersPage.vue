<script setup lang="ts">
// Its actions, for `useCan` (the ActionRegistry augmentation).
import '../shared/actions'
import { parseMoney } from '@shadestack/module-sdk/shared'
import { isEuCountry } from '../shared/countries'
import { formatVatRate } from '../shared/format'
import { formatMoney } from '@shadestack/module-sdk/shared'
import { eur } from '../shared/money'
import { OrderStatus, type Order } from '../shared/schema'
import { KNOWN_CARRIERS, trackingOf } from '../shared/tracking'
import { orderHistory } from './order-history'
import { ORDER_STATUS_TONES } from './order-status'

/**
 * The shop's orders, at /plugins/commerce/orders: a list (status, search), an order's details beside it with its
 * history and actions (mark shipped with its carrier and tracking number, cancel an unpaid one, refund), and a Stock
 * tab to set how many of each tracked SKU are in stock. Built from the admin patterns (`ListDetail`, `StatusBadge`,
 * `KeyValue`, `Timeline`; SHADE decision 0012 point 16).
 */
const StatusBadge = resolveComponent('StatusBadge')
const UButton = resolveComponent('UButton')
const RelativeTime = resolveComponent('RelativeTime')
const { t, locale } = useI18n()
useSeoMeta({ title: () => t('commerce.orders.title') })
const can = useCan()
const toast = useToast()
const confirm = useConfirm()

const tab = ref<'orders' | 'stock'>('orders')
// Opened from SHADE's Inbox: `?status=paid&order=<id>` filters the list to what is to ship and opens that order; from
// its search palette, `?search=<number>&order=<id>` searches the list for that order and opens it.
const route = useRoute()
const askedStatus = OrderStatus.safeParse(route.query.status)
const status = ref<OrderStatus | 'all'>(askedStatus.success ? askedStatus.data : 'all')
const search = ref(typeof route.query.search === 'string' ? route.query.search : '')
/** Searched once typing pauses, not on every key. */
const debouncedSearch = refDebounced(search, 300)
const { list: data, page, error, refresh } = useApiList<Order>('/api/packages/commerce/orders', {
  query: () => ({ status: status.value === 'all' ? undefined : status.value, search: debouncedSearch.value })
})
const { data: stock, error: stockError, refresh: refreshStock } = await useFetch<{ sku: string, title: string, onHand: number, reserved: number }[]>('/api/packages/commerce/stock-levels', { default: () => [] })

const selectedId = ref<string | null>(typeof route.query.order === 'string' ? route.query.order : null)
// Another order chosen in the search palette while this screen is open: the same screen, a new address.
watch(() => route.query.order, (order) => {
  if (typeof order !== 'string') return
  if (typeof route.query.search === 'string') search.value = route.query.search
  selectedId.value = order
})
const selected = computed(() => data.value.items.find(order => order.id === selectedId.value) ?? null)
/** Whether an order is open beside the list (or as a sheet); closing it forgets which. */
const open = computed({
  get: () => !!selected.value,
  set: (value: boolean) => {
    if (!value) selectedId.value = null
  }
})
const refundAmount = ref<number | undefined>()
const refundReason = ref('')
/** What the order is shipped with (SH3): a known carrier offered by name, any other typed. Filled from the order opened. */
const carrier = ref('')
const trackingNumber = ref('')
// The order found in the list, not only its id: one opened from a link (`?order=`) is filled once the list is read.
watch(() => selected.value?.id, () => {
  carrier.value = selected.value?.carrier ?? ''
  trackingNumber.value = selected.value?.trackingNumber ?? ''
}, { immediate: true })
/** Both, or neither: the service refuses one without the other. */
const trackingBody = () => carrier.value.trim() || trackingNumber.value.trim() ? { carrier: carrier.value, trackingNumber: trackingNumber.value } : {}
const busy = ref(false)

const statusItems = computed(() => (['all', 'awaiting-approval', 'pending', 'paid', 'fulfilled', 'failed', 'expired', 'cancelled', 'refunded'] as const)
  .map(value => ({ label: t(`commerce.status.${value}`), value })))
/** The status filter when it is on, as a chip that takes it off (ListFilters). */
const activeFilters = computed(() => status.value === 'all' ? [] : [{ label: `${t('commerce.orders.columns.status')}: ${t(`commerce.status.${status.value}`)}`, clear: () => (status.value = 'all') }])
// The admin's names reach a package's script, not its template (shade-module build): through a binding here.
const dateTime = (value: string) => formatDate(value)
const formatted = (cents: number) => formatMoney(eur(cents), locale.value)
const vatRate = (rate: number) => formatVatRate(rate, locale.value)

interface Cell { row: { original: Order } }
// On a phone the Customer and Placed columns go: each shows as a muted second line, under the number and the total.
const columns = computed(() => [
  {
    accessorKey: 'number',
    header: t('commerce.orders.columns.number'),
    cell: ({ row }: Cell) => [
      h(UButton, { variant: 'link', color: 'neutral', class: 'p-0 font-medium', label: row.original.number, onClick: (event: Event) => { event.stopPropagation(); selectedId.value = row.original.id } }),
      phoneLine(row.original.name)
    ]
  },
  { accessorKey: 'name', header: t('commerce.orders.columns.customer'), meta: wideOnly },
  { accessorKey: 'status', header: t('commerce.orders.columns.status'), cell: ({ row }: Cell) => h(StatusBadge, { status: row.original.status, tones: ORDER_STATUS_TONES, label: t(`commerce.status.${row.original.status}`) }) },
  {
    accessorKey: 'totalCents',
    header: t('commerce.orders.columns.total'),
    cell: ({ row }: Cell) => [formatted(row.original.totalCents), phoneLine([h(RelativeTime, { value: row.original.createdAt })])]
  },
  { accessorKey: 'createdAt', header: t('commerce.orders.columns.placed'), cell: ({ row }: Cell) => h(RelativeTime, { value: row.original.createdAt }), meta: wideOnly }
])

/** The open order's facts; a fact it doesn't have (not paid yet, no tracking) is left out. Status and tracking are drawn by slots. */
const facts = computed(() => selected.value
  ? [
      { key: 'status', label: t('commerce.orders.columns.status') },
      { key: 'placed', label: t('commerce.orders.columns.placed'), value: dateTime(selected.value.createdAt) },
      { key: 'paid', label: t('commerce.orders.paidAt'), value: selected.value.paidAt ? dateTime(selected.value.paidAt) : null },
      ...(trackingOf(selected.value) ? [{ key: 'tracking', label: t('commerce.orders.tracking') }] : []),
      { key: 'payment', label: t('commerce.orders.payment'), value: selected.value.providerPaymentId, mono: true }
    ]
  : [])

/** What happened to the open order, oldest first, in words. */
const history = computed(() => selected.value
  ? orderHistory(selected.value).map((event) => {
      switch (event.kind) {
        case 'placed': return { key: event.key, at: event.at, title: t('commerce.orders.history.placed'), by: selected.value!.name }
        case 'paid': return { key: event.key, at: event.at, title: t('commerce.orders.history.paid'), tone: 'success' as const }
        case 'invoice':
        case 'credit': return { key: event.key, at: event.at, title: t(event.kind === 'credit' ? 'commerce.orders.creditInvoice' : 'commerce.orders.invoice', { number: event.number }), detail: formatted(event.totalCents), download: `/api/packages/commerce/orders/${selected.value!.id}/invoices/${event.id}` }
        case 'fulfilled': return { key: event.key, title: t('commerce.orders.history.fulfilled'), tone: 'info' as const, detail: trackingOf(selected.value!) ? `${trackingOf(selected.value!)!.carrier} · ${trackingOf(selected.value!)!.number}` : undefined }
        case 'failed': return { key: event.key, title: t('commerce.orders.history.failed'), tone: 'error' as const }
        default: return { key: event.key, title: t(`commerce.orders.history.${event.kind}`) }
      }
    })
  : [])

async function act(run: () => Promise<unknown>, done: string) {
  busy.value = true
  try {
    await run()
    toast.add({ title: done, color: 'success' })
    await Promise.all([refresh(), refreshStock()])
  } catch (error) {
    toast.add({ title: t('commerce.orders.actionFailed'), description: apiErrorMessage(error), color: 'error' })
  } finally {
    busy.value = false
  }
}

async function setStatus(order: Order, next: 'fulfilled' | 'cancelled') {
  // Cancelling cancels the Mollie payment, and shipping emails the customer: neither can be undone. Shipping asks only
  // when the order was paid after its stock ran out.
  if (next === 'cancelled' || order.oversold) {
    const ok = await confirm(next === 'cancelled'
      ? { title: t('commerce.orders.cancelTitle', { number: order.number }), description: t('commerce.orders.cancelDescription'), confirmLabel: t('commerce.orders.cancel'), danger: true }
      : { title: t('commerce.orders.shipTitle', { number: order.number }), description: t('commerce.orders.shipDescription'), confirmLabel: t('commerce.orders.markShipped') })
    if (!ok) return
  }
  await act(
    () => $fetch<Order>(`/api/packages/commerce/orders/${order.id}/status` as string, { method: 'PATCH', body: { status: next, ...(next === 'fulfilled' ? trackingBody() : {}) } }),
    t(next === 'fulfilled' ? 'commerce.orders.shippedDone' : 'commerce.orders.cancelledDone')
  )
}

/**
 * Approves an order for an organisation that waits (M4d): its payment starts and the buyer gets the link. The team
 * decides when the buyer is the organisation's only approver, or as a fallback.
 */
async function approve(order: Order) {
  const ok = await confirm({ title: t('commerce.orders.approveTitle', { number: order.number }), description: t('commerce.orders.approveDescription'), confirmLabel: t('commerce.orders.approve') })
  if (!ok) return
  await act(() => $fetch<{ order: string, pay: string }>(`/api/packages/commerce/orders/${order.id}/approve` as string, { method: 'POST' }), t('commerce.orders.approvedDone'))
}

/** Rejects a waiting order, with the reason the buyer is told. */
const rejectReason = ref('')
async function reject(order: Order) {
  const reason = rejectReason.value.trim()
  if (!reason) return
  await act(() => $fetch<Order>(`/api/packages/commerce/orders/${order.id}/reject` as string, { method: 'POST', body: { reason } }), t('commerce.orders.rejectedDone'))
  rejectReason.value = ''
}

/** Sets or corrects the carrier and tracking number of a shipped order (SH3); the customer's order page shows them. */
async function saveTracking(order: Order) {
  await act(() => $fetch<Order>(`/api/packages/commerce/orders/${order.id}/tracking` as string, { method: 'PUT', body: trackingBody() }), t('commerce.orders.trackingSaved'))
}

async function refund(order: Order) {
  // The number field gives a plain decimal (`12.5`), read exactly: no float times 100, and no more than two decimals.
  const typed = refundAmount.value ? parseMoney(String(refundAmount.value), 'EUR', 'en-GB') : undefined
  if (typed === null) return
  const cents = typed ? typed.amount : order.totalCents - order.refundedCents
  const ok = await confirm({ title: t('commerce.orders.refundTitle', { number: order.number }), description: t('commerce.orders.refundDescription', { amount: formatted(cents) }), confirmLabel: t('commerce.orders.refund'), danger: true })
  if (!ok) return
  // A plain string: Nuxt's typed routes give up on this template literal.
  const url: string = `/api/packages/commerce/orders/${order.id}/refund`
  await act(() => $fetch<Order>(url, { method: 'POST', body: { amountCents: cents, ...(refundReason.value.trim() ? { reason: refundReason.value.trim() } : {}) } }), t('commerce.orders.refundDone'))
  refundAmount.value = undefined
  refundReason.value = ''
}

/** Stock typed but not saved yet, by SKU. */
const edits = ref<Record<string, number>>({})
/** The count each edit started from, by SKU: a save replaces only that one (concurrency pass C1). */
const bases = ref<Record<string, number>>({})
/** The SKU whose save found its count changed by someone else (an order paid, another save) meanwhile. */
const stockConflict = ref<string | null>(null)
// Asks before leaving stock that was typed and not saved.
useUnsavedGuard(computed(() => Object.entries(edits.value).some(([sku, onHand]) => stock.value.find(row => row.sku === sku)?.onHand !== onHand)))

function editStock(row: { sku: string, onHand: number }, value: number) {
  if (bases.value[row.sku] === undefined) bases.value[row.sku] = row.onHand
  edits.value[row.sku] = value
}

function forgetEdit(sku: string) {
  edits.value = Object.fromEntries(Object.entries(edits.value).filter(([key]) => key !== sku))
  bases.value = Object.fromEntries(Object.entries(bases.value).filter(([key]) => key !== sku))
}

async function saveStock(sku: string, onHand: number) {
  const expectedOnHand = bases.value[sku] ?? stock.value.find(row => row.sku === sku)?.onHand ?? 0
  busy.value = true
  try {
    await $fetch<unknown>(`/api/packages/commerce/stock/${encodeURIComponent(sku)}` as string, { method: 'PUT', body: { onHand, expectedOnHand } })
    forgetEdit(sku)
    toast.add({ title: t('commerce.stock.saved'), color: 'success' })
    await refreshStock()
  } catch (caught) {
    if (apiErrorOf(caught)?.code === 'CONFLICT') stockConflict.value = sku
    else toast.add({ title: t('commerce.orders.actionFailed'), description: apiErrorMessage(caught), color: 'error' })
  } finally {
    busy.value = false
  }
}

/** Reads the stock again after someone else changed it: the number typed for that SKU goes. */
async function reloadStock() {
  if (stockConflict.value) forgetEdit(stockConflict.value)
  stockConflict.value = null
  await refreshStock()
}
</script>

<template>
  <UDashboardPanel id="commerce-orders">
    <template #header>
      <AdminTopBar :title="t('commerce.orders.title')" />
      <UDashboardToolbar>
        <template #left>
          <UTabs
            v-model="tab"
            :items="[{ label: t('commerce.tabs.orders'), value: 'orders' }, { label: t('commerce.tabs.stock'), value: 'stock' }]"
            :content="false"
            size="sm"
          />
        </template>
      </UDashboardToolbar>
    </template>
    <template #body>
      <ListDetail
        v-if="tab === 'orders'"
        v-model:open="open"
        :title="selected ? t('commerce.orders.orderTitle', { number: selected.number }) : ''"
      >
        <ListFilters v-model:search="search" :search-placeholder="t('commerce.orders.search')" :active="activeFilters" class="mb-2">
          <UFormField :label="t('commerce.orders.columns.status')">
            <USelect v-model="status" :items="statusItems" value-key="value" class="w-full" />
          </UFormField>
        </ListFilters>
        <ListError v-if="error" :error="error" @retry="refresh()" />
        <UTable
          v-else
          :data="data.items"
          :columns="columns"
          class="cursor-pointer"
          @select="(_e: Event, row: { original: Order }) => selectedId = row.original.id"
        >
          <template #empty>
            <ListEmpty icon="i-lucide-shopping-bag" :title="t('commerce.orders.empty')" />
          </template>
        </UTable>
        <ListPager v-model:page="page" :total="data.total" :per-page="data.perPage" />
        <template #detail>
          <div v-if="selected" class="flex flex-col gap-4 text-sm" data-testid="commerce-order">
            <UAlert
              v-if="selected.oversold"
              color="warning"
              variant="subtle"
              :title="t('commerce.orders.oversold')"
            />
            <KeyValue :items="facts" data-testid="commerce-order-facts">
              <template #status>
                <StatusBadge :status="selected.status" :tones="ORDER_STATUS_TONES" :label="t(`commerce.status.${selected.status}`)" />
              </template>
              <template #tracking>
                <span data-testid="commerce-tracking">
                  {{ trackingOf(selected)!.carrier }} ·
                  <a v-if="trackingOf(selected)!.url" :href="trackingOf(selected)!.url!" class="font-mono text-primary" target="_blank" rel="noopener noreferrer">{{ trackingOf(selected)!.number }}</a>
                  <span v-else class="font-mono">{{ trackingOf(selected)!.number }}</span>
                </span>
              </template>
            </KeyValue>
            <div>
              <p class="font-medium text-highlighted">
                {{ selected.name }}
              </p>
              <a :href="`mailto:${selected.email}`" class="text-primary">{{ selected.email }}</a>
              <p class="text-muted">
                {{ selected.shippingAddress.line1 }}<template v-if="selected.shippingAddress.line2">
                  , {{ selected.shippingAddress.line2 }}
                </template><br>
                {{ selected.shippingAddress.postalCode }} {{ selected.shippingAddress.city }}, {{ selected.shippingAddress.country }}
              </p>
            </div>
            <ul class="flex flex-col gap-1">
              <li v-for="line in selected.lines" :key="line.sku" class="flex justify-between">
                <span>{{ line.quantity }} × {{ line.title }}</span>
                <span>{{ formatted(line.totalCents) }}</span>
              </li>
              <!-- The promotions it got (SH1), with a code's code: what each took off, including VAT. -->
              <li v-for="discount in selected.discounts" :key="discount.name" class="flex justify-between text-muted" data-testid="commerce-discount">
                <span>{{ discount.code ? t('commerce.orders.discountCode', { name: discount.name, code: discount.code }) : t('commerce.orders.discount', { name: discount.name }) }}</span>
                <span>{{ formatted(-(discount.goodsCents + discount.shippingCents)) }}</span>
              </li>
              <li class="flex justify-between text-muted">
                <span>{{ t('commerce.orders.shipping') }}</span><span>{{ formatted(selected.shippingCents) }}</span>
              </li>
              <li class="flex justify-between font-medium">
                <span>{{ t('commerce.orders.columns.total') }}</span><span>{{ formatted(selected.totalCents) }}</span>
              </li>
              <li v-if="selected.reverseCharge" class="text-muted" data-testid="commerce-reverse-charge">
                {{ t('commerce.orders.reverseCharge', { company: selected.company ?? '', vatNumber: selected.vatNumber ?? '' }) }}
              </li>
              <li v-else-if="selected.company" class="text-muted">
                {{ selected.company }}<template v-if="selected.vatNumber">
                  · {{ selected.vatNumber }}
                </template>
              </li>
              <li v-if="selected.kvkNumber" class="text-muted" data-testid="commerce-kvk-number">
                {{ t('commerce.orders.kvkNumber', { number: selected.kvkNumber }) }}
              </li>
              <li v-if="selected.organisationName" class="text-muted" data-testid="commerce-organisation">
                {{ t('commerce.orders.forOrganisation', { organisation: selected.organisationName }) }}
              </li>
              <li v-if="!isEuCountry(selected.vatCountry)" class="text-muted" data-testid="commerce-export">
                {{ t('commerce.orders.export', { country: selected.vatCountry }) }}
              </li>
              <li v-else-if="selected.vatCountry !== 'NL'" class="text-muted">
                {{ t('commerce.orders.vatCountry', { country: selected.vatCountry }) }}
              </li>
              <li v-for="line in selected.vat" :key="line.rate" class="flex justify-between text-muted">
                <span>{{ t('commerce.orders.includingVat', { rate: vatRate(line.rate) }) }}</span><span>{{ formatted(line.vatCents) }}</span>
              </li>
              <li v-if="selected.terms" class="text-xs text-muted">
                {{ t('commerce.orders.terms', { text: selected.terms.text, date: dateTime(selected.terms.at) }) }}
              </li>
              <li v-if="selected.refundedCents" class="flex justify-between text-muted">
                <span>{{ t('commerce.orders.refunded') }}</span><span>{{ formatted(selected.refundedCents) }}</span>
              </li>
            </ul>
            <!-- What happened, oldest first; an invoice or credit invoice downloads from its entry. -->
            <section class="flex flex-col gap-2" data-testid="commerce-history">
              <SectionLabel as="h3">
                {{ t('commerce.orders.history.title') }}
              </SectionLabel>
              <Timeline :items="history">
                <template #detail="{ item }">
                  <p v-if="item.detail" class="flex flex-wrap gap-x-2 text-muted">
                    <span>{{ item.detail }}</span>
                    <a v-if="'download' in item" :href="String(item.download)" class="text-primary" download>{{ t('commerce.orders.history.download') }}</a>
                  </p>
                </template>
              </Timeline>
            </section>
            <!-- What it is shipped with (SH3): given when marking it shipped, or set and corrected after. -->
            <div v-if="['paid', 'fulfilled'].includes(selected.status) && can('commerce.orders.manage')" class="flex flex-wrap items-end gap-2" data-testid="commerce-shipment">
              <UFormField :label="t('commerce.orders.carrier')">
                <UInput v-model="carrier" list="commerce-carriers" :maxlength="40" class="w-36" />
                <datalist id="commerce-carriers">
                  <option v-for="known in KNOWN_CARRIERS" :key="known.name" :value="known.name" />
                </datalist>
              </UFormField>
              <UFormField :label="t('commerce.orders.trackingNumber')">
                <UInput v-model="trackingNumber" :maxlength="60" class="w-56 font-mono" />
              </UFormField>
              <UButton
                v-if="selected.status === 'fulfilled'"
                :label="t('commerce.orders.saveTracking')"
                color="neutral"
                variant="outline"
                :disabled="!carrier.trim() || !trackingNumber.trim()"
                :loading="busy"
                @click="saveTracking(selected)"
              />
            </div>
            <div v-if="selected.status === 'awaiting-approval' && can('commerce.orders.manage')" class="flex flex-wrap items-end gap-2" data-testid="commerce-approval">
              <p class="w-full text-sm text-muted">
                {{ t('commerce.orders.waitsForApproval') }}
              </p>
              <UButton :label="t('commerce.orders.approve')" :loading="busy" @click="approve(selected)" />
              <UFormField :label="t('commerce.orders.rejectReason')" class="flex-1">
                <UInput v-model="rejectReason" :maxlength="500" class="w-full" />
              </UFormField>
              <UButton
                :label="t('commerce.orders.reject')"
                color="neutral"
                variant="outline"
                :loading="busy"
                :disabled="!rejectReason.trim()"
                @click="reject(selected)"
              />
            </div>
            <p v-if="selected.rejectionReason" class="text-sm text-muted" data-testid="commerce-rejected">
              {{ t('commerce.orders.rejectedBecause', { reason: selected.rejectionReason }) }}
            </p>
            <div v-if="can('commerce.orders.manage') || can('commerce.orders.refund')" class="flex flex-wrap gap-2">
              <UButton
                v-if="selected.status === 'paid' && can('commerce.orders.manage')"
                :label="t('commerce.orders.markShipped')"
                :loading="busy"
                @click="setStatus(selected, 'fulfilled')"
              />
              <UButton
                v-if="selected.status === 'pending' && can('commerce.orders.manage')"
                :label="t('commerce.orders.cancel')"
                color="neutral"
                variant="outline"
                :loading="busy"
                @click="setStatus(selected, 'cancelled')"
              />
              <!-- Refunding is its own action (module roles): the shop manager's, not the editor defaults'. -->
              <template v-if="['paid', 'fulfilled'].includes(selected.status) && can('commerce.orders.refund')">
                <UInputNumber
                  v-model="refundAmount"
                  :min="0.01"
                  :step="0.01"
                  :placeholder="String((selected.totalCents - selected.refundedCents) / 100)"
                  :aria-label="t('commerce.orders.refundAmount')"
                  class="w-32"
                />
                <UInput
                  v-model="refundReason"
                  :maxlength="255"
                  :placeholder="t('commerce.orders.refundReason')"
                  :aria-label="t('commerce.orders.refundReason')"
                  class="w-56"
                />
                <UButton
                  :label="t('commerce.orders.refund')"
                  color="error"
                  variant="outline"
                  :loading="busy"
                  @click="refund(selected)"
                />
              </template>
            </div>
          </div>
        </template>
      </ListDetail>
      <section v-else class="flex flex-col gap-2" data-testid="commerce-stock">
        <p class="max-w-[70ch] text-sm text-muted">
          {{ t('commerce.stock.intro') }}
        </p>
        <UAlert
          v-if="stockConflict"
          color="warning"
          variant="subtle"
          icon="i-lucide-triangle-alert"
          :title="t('commerce.stock.conflict.title', { sku: stockConflict })"
          :description="t('commerce.stock.conflict.description')"
          :actions="[{ label: t('commerce.stock.conflict.reload'), color: 'warning', variant: 'solid', onClick: reloadStock }]"
          data-testid="commerce-stock-conflict"
        />
        <ListError v-if="stockError" :error="stockError" @retry="refreshStock()" />
        <ListEmpty v-else-if="!stock.length" icon="i-lucide-package" :description="t('commerce.stock.empty')" />
        <!-- On a phone the product takes its own line, with the count and its save below it. -->
        <div v-for="row in stockError ? [] : stock" :key="row.sku" class="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-default py-2 text-sm">
          <span class="min-w-0 flex-1 basis-full sm:basis-0">{{ row.title }} <span class="font-mono text-muted">{{ row.sku }}</span></span>
          <span class="me-auto text-muted sm:me-0">{{ t('commerce.stock.reserved', { count: row.reserved }) }}</span>
          <UInputNumber
            :model-value="edits[row.sku] ?? row.onHand"
            :min="0"
            :disabled="!can('commerce.stock.manage') || busy"
            :aria-label="t('commerce.stock.onHand', { sku: row.sku })"
            class="w-32"
            @update:model-value="editStock(row, Number($event))"
          />
          <UButton
            v-if="edits[row.sku] !== undefined && edits[row.sku] !== row.onHand"
            :label="t('commerce.stock.save')"
            size="sm"
            :loading="busy"
            :aria-label="t('commerce.stock.saveFor', { sku: row.sku })"
            @click="saveStock(row.sku, edits[row.sku]!)"
          />
        </div>
      </section>

    </template>
  </UDashboardPanel>
</template>
