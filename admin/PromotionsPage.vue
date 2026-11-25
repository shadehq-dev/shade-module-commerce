<script setup lang="ts">
// Its actions, for `useCan` (the ActionRegistry augmentation).
import '../shared/actions'
import { formatMoney, parseMoney } from '@shadestack/plugin-sdk/shared'
import { eur } from '../shared/money'
import type { Promotion, PromotionKind, PromotionScope, PromotionTrigger } from '../shared/promotions'

/**
 * The shop's promotions (SH1), at /plugins/commerce/promotions: automatic ones and those that need a code. A list with
 * a promotion's form beside it; a scheduled one is changed in full or deleted, one that started only changes its end
 * ("End now"). A code promotion issues its codes here: shown once, to copy or download as CSV, since SHADE keeps only
 * their hashes. Built from the admin patterns (`ListDetail`, `StatusBadge`, `KeyValue`; SHADE decision 0009 point 16).
 */
const StatusBadge = resolveComponent('StatusBadge')
const UButton = resolveComponent('UButton')
const { t, locale } = useI18n()
useSeoMeta({ title: () => t('commerce.promotions.title') })
const toast = useToast()
const confirm = useConfirm()

const { data, error, refresh } = await useFetch<{ items: Promotion[] }>('/api/plugins/commerce/promotions', { default: () => ({ items: [] }) })
const { data: categories } = await useFetch<{ items: { id: string, data: { title?: string } }[] }>('/api/collections/commerce-categories', { query: { perPage: 100 }, default: () => ({ items: [] }) })

const STATE_TONES = { scheduled: 'info', running: 'success', ended: 'neutral' } as const

/** The form: one promotion's fields as typed. Amounts in euros, dates as the browser's local date and time. */
interface Form {
  name: string
  kind: PromotionKind
  trigger: PromotionTrigger
  percent: number | undefined
  amount: number | undefined
  scope: PromotionScope
  categoryIds: string[]
  skus: string
  minimum: number | undefined
  startsAt: string
  endsAt: string
  combines: boolean
}

const pad = (n: number) => String(n).padStart(2, '0')
/** An instant as a datetime-local input shows it, in the browser's time zone. */
const toLocal = (iso: string | null) => {
  if (!iso) return ''
  const at = new Date(iso)
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`
}
const toIsoOrNull = (local: string) => (local ? new Date(local).toISOString() : null)
const centsOf = (euros: number | undefined) => (euros === undefined || euros === null ? null : parseMoney(String(euros), 'EUR', 'en-GB')?.amount ?? null)

const empty = (): Form => ({ name: '', kind: 'percent', trigger: 'automatic', percent: 10, amount: undefined, scope: 'all', categoryIds: [], skus: '', minimum: undefined, startsAt: toLocal(new Date().toISOString()), endsAt: '', combines: false })
const formOf = (promotion: Promotion): Form => ({
  name: promotion.name,
  kind: promotion.kind,
  trigger: promotion.trigger,
  percent: promotion.percent ?? undefined,
  amount: promotion.amountCents === null ? undefined : promotion.amountCents / 100,
  scope: promotion.scope,
  categoryIds: [...promotion.categoryIds],
  skus: promotion.skus.join(', '),
  minimum: promotion.minimumCents === null ? undefined : promotion.minimumCents / 100,
  startsAt: toLocal(promotion.startsAt),
  endsAt: toLocal(promotion.endsAt),
  combines: promotion.combines
})

/** `new` while making one, an id while one is open, null when none is. */
const selectedId = ref<string | null>(null)
const selected = computed(() => data.value.items.find(promotion => promotion.id === selectedId.value) ?? null)
const form = ref<Form>(empty())
watch(selectedId, () => {
  form.value = selected.value ? formOf(selected.value) : empty()
  codes.value = []
})
const open = computed({
  get: () => selectedId.value !== null,
  set: (value: boolean) => {
    if (!value) selectedId.value = null
  }
})
/** A promotion that has started changes only its end. */
const locked = computed(() => !!selected.value && selected.value.state !== 'scheduled')
const busy = ref(false)

const formatted = (cents: number) => formatMoney(eur(cents), locale.value)
const dateTime = (value: string) => formatDate(value)
/** What it gives, in a few words: "10% off", "€ 5.00 off", "Free shipping". */
const summary = (promotion: Promotion) => promotion.kind === 'percent'
  ? t('commerce.promotions.percentOff', { percent: promotion.percent ?? 0 })
  : promotion.kind === 'amount' ? t('commerce.promotions.amountOff', { amount: formatted(promotion.amountCents ?? 0) }) : t('commerce.promotions.kinds.free-shipping')

interface Cell { row: { original: Promotion } }
const columns = computed(() => [
  {
    accessorKey: 'name',
    header: t('commerce.promotions.columns.name'),
    cell: ({ row }: Cell) => [
      h(UButton, { variant: 'link', color: 'neutral', class: 'p-0 font-medium', label: row.original.name, onClick: (event: Event) => { event.stopPropagation(); selectedId.value = row.original.id } }),
      phoneLine(summary(row.original))
    ]
  },
  { accessorKey: 'kind', header: t('commerce.promotions.columns.gives'), cell: ({ row }: Cell) => summary(row.original), meta: wideOnly },
  { accessorKey: 'trigger', header: t('commerce.promotions.columns.trigger'), cell: ({ row }: Cell) => t(`commerce.promotions.triggers.${row.original.trigger}`) },
  { accessorKey: 'state', header: t('commerce.promotions.columns.state'), cell: ({ row }: Cell) => h(StatusBadge, { status: row.original.state, tones: STATE_TONES, label: t(`commerce.promotions.states.${row.original.state}`) }) },
  { accessorKey: 'orders', header: t('commerce.promotions.columns.orders'), meta: wideOnly }
])

const kindItems = computed(() => (['percent', 'amount', 'free-shipping'] as const).map(value => ({ label: t(`commerce.promotions.kinds.${value}`), value })))
const triggerItems = computed(() => (['automatic', 'code'] as const).map(value => ({ label: t(`commerce.promotions.triggers.${value}`), value })))
const scopeItems = computed(() => (['all', 'categories', 'skus'] as const).map(value => ({ label: t(`commerce.promotions.scopes.${value}`), value })))
const categoryItems = computed(() => categories.value.items.map(category => ({ label: category.data.title ?? category.id, value: category.id })))

/** The facts of an open promotion. */
const facts = computed(() => selected.value
  ? [
      { key: 'state', label: t('commerce.promotions.columns.state') },
      { key: 'orders', label: t('commerce.promotions.columns.orders'), value: String(selected.value.orders) },
      ...(selected.value.trigger === 'code' ? [{ key: 'codes', label: t('commerce.promotions.codesIssued'), value: String(selected.value.codesIssued) }] : []),
      { key: 'created', label: t('commerce.promotions.created'), value: dateTime(selected.value.createdAt) }
    ]
  : [])

function body() {
  const value = form.value
  return {
    name: value.name,
    kind: value.kind,
    trigger: value.trigger,
    percent: value.kind === 'percent' ? value.percent ?? null : null,
    amountCents: value.kind === 'amount' ? centsOf(value.amount) : null,
    scope: value.scope,
    categoryIds: value.scope === 'categories' ? value.categoryIds : [],
    skus: value.scope === 'skus' ? value.skus.split(',').map(sku => sku.trim()).filter(Boolean) : [],
    minimumCents: centsOf(value.minimum),
    startsAt: toIsoOrNull(value.startsAt),
    endsAt: toIsoOrNull(value.endsAt),
    combines: value.trigger === 'code' && value.combines
  }
}

async function act(run: () => Promise<unknown>, done: string) {
  busy.value = true
  try {
    const result = await run()
    toast.add({ title: done, color: 'success' })
    await refresh()
    return result
  } catch (caught) {
    toast.add({ title: t('commerce.promotions.actionFailed'), description: apiErrorMessage(caught), color: 'error' })
    return null
  } finally {
    busy.value = false
  }
}

async function save() {
  if (selectedId.value === 'new') {
    const made = await act(() => $fetch<Promotion>('/api/plugins/commerce/promotions', { method: 'POST', body: body() }), t('commerce.promotions.made'))
    if (made) selectedId.value = (made as Promotion).id
    return
  }
  const url: string = `/api/plugins/commerce/promotions/${selectedId.value}`
  await act(() => $fetch<Promotion>(url, { method: 'PUT', body: body() }), t('commerce.promotions.saved'))
}

async function end(promotion: Promotion) {
  const ok = await confirm({ title: t('commerce.promotions.endTitle', { name: promotion.name }), description: t('commerce.promotions.endDescription'), confirmLabel: t('commerce.promotions.end'), danger: true })
  if (!ok) return
  const url: string = `/api/plugins/commerce/promotions/${promotion.id}/end`
  await act(() => $fetch<Promotion>(url, { method: 'POST' }), t('commerce.promotions.ended'))
}

async function remove(promotion: Promotion) {
  const ok = await confirm({ title: t('commerce.promotions.deleteTitle', { name: promotion.name }), description: t('commerce.promotions.deleteDescription'), confirmLabel: t('commerce.promotions.delete'), danger: true })
  if (!ok) return
  const url: string = `/api/plugins/commerce/promotions/${promotion.id}`
  await act(() => $fetch<{ ok: true }>(url, { method: 'DELETE' }), t('commerce.promotions.deleted'))
  selectedId.value = null
}

/** Codes to issue: one shared code with a number of uses, or a number of single-use codes. */
const codeMode = ref<'shared' | 'single'>('shared')
const codeCount = ref(10)
const codeUses = ref(100)
/** A shared code's own text (`SUMMER25`); empty for a random one. */
const codeText = ref('')
/** The codes just issued: shown this once. */
const codes = ref<string[]>([])
async function issue(promotion: Promotion) {
  const url: string = `/api/plugins/commerce/promotions/${promotion.id}/codes`
  const text = codeText.value.trim()
  const input = codeMode.value === 'shared' ? { count: 1, uses: codeUses.value, ...(text ? { text } : {}) } : { count: codeCount.value, uses: 1 }
  const issued = await act(() => $fetch<{ codes: string[] }>(url, { method: 'POST', body: input }), t('commerce.promotions.codesDone'))
  if (issued) codes.value = (issued as { codes: string[] }).codes
}
// Codes shown and not downloaded or copied are lost once the page is left: ask first.
useUnsavedGuard(computed(() => codes.value.length > 0))

function download(promotion: Promotion) {
  const csv = ['code', ...codes.value].join('\r\n') + '\r\n'
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
  link.download = `${promotion.name.replace(/[^\w-]+/g, '-').toLowerCase() || 'codes'}-codes.csv`
  link.click()
  URL.revokeObjectURL(link.href)
}

async function copy() {
  await navigator.clipboard.writeText(codes.value.join('\n'))
  toast.add({ title: t('commerce.promotions.copied'), color: 'success' })
}
</script>

<template>
  <UDashboardPanel id="commerce-promotions">
    <template #header>
      <UDashboardNavbar :title="t('commerce.promotions.title')">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <UButton :label="t('commerce.promotions.new')" icon="i-lucide-plus" @click="selectedId = 'new'" />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <ListDetail
        v-model:open="open"
        :title="selected ? selected.name : t('commerce.promotions.new')"
      >
        <p class="mb-2 text-sm text-muted">
          {{ t('commerce.promotions.intro') }}
        </p>
        <ListError v-if="error" :error="error" @retry="refresh()" />
        <UTable
          v-else
          :data="data.items"
          :columns="columns"
          class="cursor-pointer"
          @select="(_e: Event, row: { original: Promotion }) => selectedId = row.original.id"
        >
          <template #empty>
            <ListEmpty icon="i-lucide-badge-percent" :title="t('commerce.promotions.empty')" />
          </template>
        </UTable>
        <template #detail>
          <div class="flex flex-col gap-4 text-sm" data-testid="commerce-promotion">
            <KeyValue v-if="selected" :items="facts">
              <template #state>
                <StatusBadge :status="selected.state" :tones="STATE_TONES" :label="t(`commerce.promotions.states.${selected.state}`)" />
              </template>
            </KeyValue>
            <p v-if="locked && selected?.state === 'running'" class="text-muted">
              {{ t('commerce.promotions.lockedHelp') }}
            </p>
            <form class="flex flex-col gap-3" @submit.prevent="save">
              <UFormField :label="t('commerce.promotions.fields.name')" :help="t('commerce.promotions.fields.nameHelp')" required>
                <UInput v-model="form.name" :maxlength="80" :disabled="locked" class="w-full" />
              </UFormField>
              <UFormField :label="t('commerce.promotions.fields.trigger')">
                <URadioGroup v-model="form.trigger" :items="triggerItems" :disabled="locked || (!!selected && selected.codesIssued > 0)" orientation="horizontal" />
              </UFormField>
              <UFormField :label="t('commerce.promotions.fields.kind')">
                <USelect v-model="form.kind" :items="kindItems" value-key="value" :disabled="locked" class="w-56" />
              </UFormField>
              <UFormField v-if="form.kind === 'percent'" :label="t('commerce.promotions.fields.percent')" required>
                <UInputNumber v-model="form.percent" :min="1" :max="100" :disabled="locked" class="w-32" />
              </UFormField>
              <UFormField v-if="form.kind === 'amount'" :label="t('commerce.promotions.fields.amount')" :help="t('commerce.promotions.fields.amountHelp')" required>
                <UInputNumber v-model="form.amount" :min="0.01" :step="0.01" :disabled="locked" class="w-32" />
              </UFormField>
              <UFormField :label="t('commerce.promotions.fields.scope')">
                <USelect v-model="form.scope" :items="scopeItems" value-key="value" :disabled="locked" class="w-56" />
              </UFormField>
              <UFormField v-if="form.scope === 'categories'" :label="t('commerce.promotions.fields.categories')">
                <USelectMenu v-model="form.categoryIds" :items="categoryItems" value-key="value" multiple :disabled="locked" class="w-full" />
              </UFormField>
              <UFormField v-if="form.scope === 'skus'" :label="t('commerce.promotions.fields.skus')" :help="t('commerce.promotions.fields.skusHelp')">
                <UInput v-model="form.skus" :disabled="locked" class="w-full font-mono" />
              </UFormField>
              <UFormField :label="t('commerce.promotions.fields.minimum')" :help="t('commerce.promotions.fields.minimumHelp')">
                <UInputNumber v-model="form.minimum" :min="0" :step="0.01" :disabled="locked" class="w-32" />
              </UFormField>
              <div class="flex flex-wrap gap-3">
                <UFormField :label="t('commerce.promotions.fields.startsAt')" required>
                  <UInput v-model="form.startsAt" type="datetime-local" :disabled="locked" />
                </UFormField>
                <UFormField :label="t('commerce.promotions.fields.endsAt')" :help="t('commerce.promotions.fields.endsAtHelp')">
                  <UInput v-model="form.endsAt" type="datetime-local" :disabled="selected?.state === 'ended'" />
                </UFormField>
              </div>
              <UCheckbox
                v-if="form.trigger === 'code'"
                v-model="form.combines"
                :label="t('commerce.promotions.fields.combines')"
                :description="t('commerce.promotions.fields.combinesHelp')"
                :disabled="locked"
              />
              <div v-if="selected?.state !== 'ended'" class="flex flex-wrap gap-2">
                <UButton type="submit" :label="t('commerce.promotions.save')" :loading="busy" />
                <UButton v-if="selected" :label="t('commerce.promotions.end')" color="neutral" variant="outline" :loading="busy" @click="end(selected)" />
                <UButton v-if="selected && selected.state === 'scheduled'" :label="t('commerce.promotions.delete')" color="error" variant="outline" :loading="busy" @click="remove(selected)" />
              </div>
            </form>
            <!-- Its codes (SHADE's codes): issued here and shown once. -->
            <section v-if="selected && selected.trigger === 'code' && selected.state !== 'ended'" class="flex flex-col gap-2" data-testid="commerce-promotion-codes">
              <SectionLabel as="h3">
                {{ t('commerce.promotions.codes') }}
              </SectionLabel>
              <p class="text-muted">
                {{ t('commerce.promotions.codesHelp') }}
              </p>
              <URadioGroup
                v-model="codeMode"
                :items="[{ label: t('commerce.promotions.codeShared'), value: 'shared' }, { label: t('commerce.promotions.codeSingle'), value: 'single' }]"
              />
              <div class="flex flex-wrap items-end gap-2">
                <template v-if="codeMode === 'shared'">
                  <UFormField :label="t('commerce.promotions.codeText')" :help="t('commerce.promotions.codeTextHelp')">
                    <UInput v-model="codeText" maxlength="32" autocomplete="off" class="w-48 font-mono" />
                  </UFormField>
                  <UFormField :label="t('commerce.promotions.codeUses')">
                    <UInputNumber v-model="codeUses" :min="1" :max="1000000" class="w-32" />
                  </UFormField>
                </template>
                <UFormField v-else :label="t('commerce.promotions.codeCount')">
                  <UInputNumber v-model="codeCount" :min="1" :max="1000" class="w-32" />
                </UFormField>
                <UButton :label="t('commerce.promotions.issue')" :loading="busy" @click="issue(selected)" />
              </div>
              <div v-if="codes.length" class="flex flex-col gap-2" data-testid="commerce-issued-codes">
                <UAlert color="warning" variant="subtle" icon="i-lucide-triangle-alert" :title="t('commerce.promotions.shownOnce')" />
                <pre class="max-h-60 overflow-auto rounded-md bg-elevated p-2 font-mono">{{ codes.join('\n') }}</pre>
                <div class="flex flex-wrap gap-2">
                  <UButton :label="t('commerce.promotions.copy')" icon="i-lucide-copy" color="neutral" variant="outline" @click="copy" />
                  <UButton :label="t('commerce.promotions.download')" icon="i-lucide-download" color="neutral" variant="outline" @click="download(selected)" />
                  <UButton :label="t('commerce.promotions.doneWithCodes')" color="neutral" variant="ghost" @click="codes = []" />
                </div>
              </div>
            </section>
          </div>
        </template>
      </ListDetail>
    </template>
  </UDashboardPanel>
</template>
