/** Permissions of the commerce plugin, each with its classes (decision 0050; none has any). Product/category permissions come from their collections. */
export const COMMERCE_ACTIONS = {
  'commerce.orders.read': [],
  'commerce.orders.manage': [],
  'commerce.orders.refund': [],
  'commerce.stock.manage': []
} as const

declare module '@shadestack/plugin-sdk/shared' {
  interface ActionRegistry {
    'commerce.orders.read': true
    'commerce.orders.manage': true
    'commerce.orders.refund': true
    'commerce.stock.manage': true
  }
}
