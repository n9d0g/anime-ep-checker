import { ADMIN_ORIGIN } from '@shared/admin-origin'

/**
 * The admin's address for link previews (Notion, Slack, etc.), push links and
 * the Web Push subject. Always the constant, so a stale secret can't point
 * them at the old domain (ADR 0005).
 */
export function getAdminPublicOrigin(): string {
  return ADMIN_ORIGIN
}
