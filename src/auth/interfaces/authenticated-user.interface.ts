/**
 * Shape of `request.user` after JwtStrategy.validate().
 * Role and organization are re-read from the database on every request, so a
 * role change or deactivation takes effect immediately.
 */
export interface AuthenticatedUser {
  id: string;
  email: string;
  /** Display name (for the activity log). */
  name?: string;
  roleId: string;
  roleName: string;
  organizationId: string | null;
  sessionId: string;

  /**
   * Super admin only: organization chosen in the sidebar, sent as the
   * X-Organization-Id header. Ignored for every other role.
   */
  selectedOrganizationId?: string | null;

  /**
   * Super admin only: organizations whose admins have not switched on support
   * access. TenancyService hides them.
   */
  lockedOrganizationIds?: string[];

  /**
   * USER role only: the buildings this person may see (UserBuilding).
   * Undefined for super admins and organization admins (no building limit
   * inside their organization).
   */
  buildingIds?: string[];

  /** Compatibility alias for code written against JwtPayload. */
  sub: string;
}
