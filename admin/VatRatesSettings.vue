<script setup lang="ts">
import { formatVatRate } from '../shared/format'
import type { VatRatesView, VatRateState } from '../shared/schema'

/**
 * The shop's VAT rates (V1a), a section of its settings page: per country it ships to, the standard and the main
 * reduced rate charged now, the default when the shop set its own, and a rate waiting for its start date. Changing
 * one opens a small form: a rate from now or from a later date, back to the default, or the pending rate taken away.
 * Plugin admins only (the routes check `plugins.manage`).
 */
defineProps<{ plugin: string }>()
const { t, locale } = useI18n()
const toast = useToast()

const { data, error, refresh } = await useFetch<VatRatesView>('/api/plugins/commerce/vat-rates')

type Kind = 'standard' | 'reduced'
const KINDS: Kind[] = ['standard', 'reduced']
const rate = (value: number) => formatVatRate(value, locale.value)
/**
 * A local date (`2027-01-01`) as a day in the admin's language, the admin's way for calendar dates (its
 * `formatCalendarDay`, not among the names a plugin package gets): 1 Jan 2027, English the European way.
 */
const day = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString(locale.value === 'en' ? 'en-GB' : locale.value, { dateStyle: 'medium', timeZone: 'UTC' })
const country = (code: string) => t(`commerce.countries.${code}`)

/** The rate being changed, with the form's values. */
const editing = ref<{ country: string, kind: Kind, state: VatRateState } | null>(null)
const form = reactive({ rate: 0 as number | undefined, when: 'now' as 'now' | 'later', from: '' })
const busy = ref(false)
/** The earliest start date: tomorrow in the site's time zone. */
const tomorrow = computed(() => {
  if (!data.value) return ''
  const [year, month, date] = data.value.today.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10)
})

function edit(code: string, kind: Kind, state: VatRateState) {
  editing.value = { country: code, kind, state }
  form.rate = state.pending?.rate ?? state.current
  form.when = state.pending ? 'later' : 'now'
  form.from = state.pending?.from ?? tomorrow.value
}

async function change(body: Record<string, unknown>, done: string) {
  if (!editing.value) return
  busy.value = true
  try {
    await $fetch('/api/plugins/commerce/vat-rates', { method: 'PUT', body: { country: editing.value.country, kind: editing.value.kind, ...body } })
    toast.add({ title: done, color: 'success' })
    editing.value = null
    await refresh()
  } catch (caught) {
    toast.add({ title: t('commerce.vatRates.failed'), description: apiErrorMessage(caught), color: 'error' })
  } finally {
    busy.value = false
  }
}

const save = () => change(form.when === 'now' ? { rate: form.rate ?? null } : { pending: { rate: form.rate, from: form.from } }, t('commerce.vatRates.saved'))
const reset = () => change({ rate: null }, t('commerce.vatRates.resetDone'))
const dropPending = () => change({ pending: null }, t('commerce.vatRates.pendingRemoved'))
</script>

<template>
  <div class="flex flex-col gap-3 text-sm" data-testid="commerce-vat-rates">
    <ListError v-if="error" :error="error" @retry="refresh()" />
    <template v-else-if="data">
      <p class="text-muted">
        {{ t('commerce.vatRates.intro', { date: day(data.asOf), timeZone: data.timeZone }) }}
      </p>
      <div class="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-4 gap-y-1">
        <span class="font-medium">{{ t('commerce.vatRates.country') }}</span>
        <span v-for="kind in KINDS" :key="kind" class="w-36 font-medium sm:w-48">{{ t(`commerce.vatRates.kinds.${kind}`) }}</span>
        <template v-for="row in data.countries" :key="row.country">
          <span class="border-t border-default py-2">{{ country(row.country) }}</span>
          <div v-for="kind in KINDS" :key="kind" class="flex flex-col items-start border-t border-default py-2" :data-testid="`commerce-vat-${row.country}-${kind}`">
            <UButton
              variant="link"
              color="neutral"
              class="p-0 font-medium"
              :label="rate(row[kind].current)"
              :aria-label="t('commerce.vatRates.change', { kind: t(`commerce.vatRates.kinds.${kind}`), country: country(row.country) })"
              @click="edit(row.country, kind, row[kind])"
            />
            <span v-if="row[kind].own !== null" class="text-xs text-muted">{{ t('commerce.vatRates.defaultIs', { rate: rate(row[kind].default) }) }}</span>
            <span v-if="row[kind].pending" class="text-xs text-warning">{{ t('commerce.vatRates.pending', { rate: rate(row[kind].pending!.rate), date: day(row[kind].pending!.from) }) }}</span>
          </div>
        </template>
      </div>
    </template>

    <UModal
      :open="!!editing"
      :title="editing ? t('commerce.vatRates.change', { kind: t(`commerce.vatRates.kinds.${editing.kind}`), country: country(editing.country) }) : ''"
      :description="editing ? t('commerce.vatRates.formHelp', { rate: rate(editing.state.default) }) : ''"
      @update:open="(open: boolean) => { if (!open) editing = null }"
    >
      <template #body>
        <form v-if="editing" class="flex flex-col gap-4" data-testid="commerce-vat-form" @submit.prevent="save">
          <UFormField :label="t('commerce.vatRates.rate')" :help="t('commerce.vatRates.rateHelp')">
            <UInputNumber v-model="form.rate" :min="0" :max="30" :step="0.1" :format-options="{ maximumFractionDigits: 1 }" class="w-32" />
          </UFormField>
          <URadioGroup
            v-model="form.when"
            :legend="t('commerce.vatRates.when')"
            :items="[{ label: t('commerce.vatRates.now'), value: 'now' }, { label: t('commerce.vatRates.later'), value: 'later' }]"
          />
          <UFormField v-if="form.when === 'later'" :label="t('commerce.vatRates.from')" :help="t('commerce.vatRates.fromHelp', { timeZone: data?.timeZone ?? '' })">
            <UInput v-model="form.from" type="date" :min="tomorrow" />
          </UFormField>
          <div class="flex flex-wrap gap-2">
            <UButton type="submit" :label="t('commerce.vatRates.save')" :loading="busy" />
            <UButton v-if="editing.state.own !== null" color="neutral" variant="outline" :label="t('commerce.vatRates.reset', { rate: rate(editing.state.default) })" :disabled="busy" @click="reset" />
            <UButton v-if="editing.state.pending" color="neutral" variant="outline" :label="t('commerce.vatRates.removePending')" :disabled="busy" @click="dropPending" />
          </div>
        </form>
      </template>
    </UModal>
  </div>
</template>
