// Astro entry: imported by the site only (shade/plugins/site.ts).
import AddToCart from './AddToCart.astro'
import Cart from './Cart.astro'
import OrderStatus from './OrderStatus.astro'
import ProductGrid from './ProductGrid.astro'

export const components = {
  'commerce.product-grid': ProductGrid,
  'commerce.add-to-cart': AddToCart,
  'commerce.cart': Cart,
  'commerce.order-status': OrderStatus
}
