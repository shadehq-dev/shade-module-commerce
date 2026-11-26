import { ShadeApiError } from '@shadestack/client'

/** What went wrong, as a page or a form shows it: every store's `error`. */
export interface ShopError {
  /** The answer's HTTP status; null when none came (offline, or the request failed on its way). */
  status: number | null
  /** SHADE's code (`VALIDATION`, `CONFLICT`, `UNAUTHORIZED`, `RATE_LIMITED`, `UNAVAILABLE`…), when it sent one. */
  code: string | null
  /** The message's key, to pick the words by (`commerce.errors.tooManyUnpaid`, `api.errors.maintenance`). */
  key: string | null
  message: string
  /** The first problem per field (`email`, `postalCode`…), to show beside it. */
  issues: Readonly<Record<string, string>>
}

/** An error as the state holds it. */
export function shopError(error: unknown): ShopError {
  if (error instanceof ShadeApiError) {
    const issues: Record<string, string> = {}
    for (const issue of error.issues ?? []) issues[issue.path] ??= issue.message
    return { status: error.status, code: error.code ?? null, key: error.key ?? null, message: error.message, issues }
  }
  return { status: null, code: null, key: null, message: error instanceof Error ? error.message : String(error), issues: {} }
}
