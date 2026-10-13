import type { ServiceContext } from '../../../platform/context'
import { SYSTEM_ACTOR_ID } from '../../../features/audit/server/audit'
import type { DataSource } from '../../../features/data/server/sources'
import { listPublicEntries } from '../../../features/entries/server/collections'
import { itemPathsOf } from '../../../features/publishing/server/items'

/*
 * The products as a data source (decision 0013): what the product grid shows. A product's price lives in its
 * variants, so this source hands blocks a ready price (the lowest, "from" when variants differ) and the first
 * image, next to the title and description.
 */

type Product = {
  title?: string
  slug?: string
  description?: unknown
  category?: string | null
  images?: { image?: { mediaId: string } | null }[]
  variants?: { sku?: string, label?: string | null, priceCents?: number, compareAtCents?: number | null }[]
}

const money = (cents: number, locale: string) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100)

export const productsSource: DataSource = {
  name: 'commerce.products',
  label: 'Products',
  description: 'Published products of the shop, with their price and first image.',
  parameters: [
    {
      kind: 'select',
      name: 'sort',
      label: 'data.parameters.sort',
      required: true,
      defaultValue: 'newest',
      options: [
        { label: 'data.sort.newest', value: 'newest' },
        { label: 'commerce.sort.priceUp', value: 'price' },
        { label: 'commerce.sort.priceDown', value: '-price' },
        { label: 'commerce.sort.title', value: 'title' }
      ]
    },
    { kind: 'relation', name: 'category', label: 'commerce.source.category', to: 'commerce-categories', help: 'data.filter.relationHelp' },
    { kind: 'number', name: 'limit', label: 'data.parameters.limit', required: true, min: 1, max: 100, defaultValue: 12 }
  ],
  item: [
    { kind: 'text', name: 'title', label: 'Title' },
    { kind: 'image', name: 'image', label: 'Image' },
    { kind: 'text', name: 'price', label: 'Price' },
    { kind: 'text', name: 'compareAt', label: 'Compare-at price' },
    { kind: 'text', name: 'sku', label: 'SKU (single-variant products)' },
    { kind: 'richtext', name: 'description', label: 'Description' }
  ],
  resolve: async (ctx, parameters, { locale }) => {
    // Products are public content: read them as the system, whoever renders the site.
    const system = Object.create(ctx, { actor: { value: { id: SYSTEM_ACTOR_ID, role: 'admin', name: 'System' } } }) as ServiceContext
    const sort = String(parameters.sort ?? 'newest')
    const limit = Number(parameters.limit ?? 12)
    const byPrice = sort === 'price' || sort === '-price'
    // Sorted by price, every product is read first (the price is the lowest of its variants, not a column); else
    // the first page holds them.
    const entries: Awaited<ReturnType<typeof listPublicEntries>>['items'] = []
    for (let page = 1; ; page++) {
      const result = await listPublicEntries(system, 'commerce-products', {
        sort: sort === 'title' ? 'title' : '-publishedAt',
        perPage: 100,
        page,
        ...(typeof parameters.category === 'string' && parameters.category ? { where: { category: { eq: parameters.category } } } : {}),
        ...(locale ? { locale } : {})
      })
      entries.push(...result.items)
      if (!byPrice || entries.length >= result.total || !result.items.length) break
    }
    const pathOf = await itemPathsOf(ctx.db, 'commerce-products', locale)
    // Prices in the page's language (Dutch for Dutch, English otherwise for the word "from"); euros (decision 0019).
    const dutch = !locale || locale.startsWith('nl')
    const language = dutch ? 'nl-NL' : locale === 'en' ? 'en-GB' : locale
    const items = entries.map((entry) => {
      const data = entry.data as Product
      const prices = (data.variants ?? []).flatMap(variant => typeof variant.priceCents === 'number' ? [variant.priceCents] : [])
      const lowest = prices.length ? Math.min(...prices) : null
      // The "was" price of the cheapest variant, when it is higher than what it costs now.
      const cheapest = (data.variants ?? []).find(variant => variant.priceCents === lowest)
      const compareAt = lowest !== null && typeof cheapest?.compareAtCents === 'number' && cheapest.compareAtCents > lowest ? money(cheapest.compareAtCents, language) : ''
      const from = new Set(prices).size > 1 ? (dutch ? 'vanaf ' : 'from ') : ''
      const single = data.variants?.length === 1 ? data.variants[0]!.sku ?? '' : ''
      return {
        lowest,
        item: {
          id: entry.id,
          data: {
            title: data.title ?? '',
            image: data.images?.find(image => image.image)?.image ?? null,
            price: lowest === null ? '' : `${from}${money(lowest, language)}`,
            compareAt,
            sku: single,
            description: data.description ?? null
          },
          media: entry.media,
          links: entry.links,
          ...(pathOf && data.slug ? { path: pathOf(data.slug) } : {})
        }
      }
    })
    if (byPrice) items.sort((a, b) => ((a.lowest ?? Infinity) - (b.lowest ?? Infinity)) * (sort === 'price' ? 1 : -1))
    return items.slice(0, limit).map(entry => entry.item)
  }
}
