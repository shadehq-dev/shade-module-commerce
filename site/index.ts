// The site part, compiled with the site (SHADE's @shadecms/astro fetches it from the CMS before every build): the
// blocks' components, and their definitions so the site knows the product grid is a data block.
import AddToCart from './AddToCart.astro'
import Cart from './Cart.astro'
import OrderStatus from './OrderStatus.astro'
import ProductGrid from './ProductGrid.astro'
import { commerceBlocks } from '../shared/blocks'

export const components = {
  'commerce.product-grid': ProductGrid,
  'commerce.add-to-cart': AddToCart,
  'commerce.cart': Cart,
  'commerce.order-status': OrderStatus
}

export const blocks = commerceBlocks
