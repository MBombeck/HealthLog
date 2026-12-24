/**
 * The Bearer scope for switching the active home from an automation (#1759):
 * a home-automation rule that fires on arrival, a shortcut, a script.
 *
 * A zero-import leaf for the reason `MEASUREMENTS_WRITE_SCOPE` is one (see
 * `@/lib/measurements/scopes`): the mint route, the activation route, the
 * settings card and the guards all read it.
 *
 * It opens one door, `PUT /api/environment/homes/active`, on the holder's own
 * account. It cannot list the saved homes, read a location, save or remove a
 * home, or reach any other route, so a token left in an automation platform
 * says nothing about where the person lives. The home ids it switches between
 * are copied from Settings.
 */

/** The scope a narrow token must carry to switch the active home. */
export const ENVIRONMENT_HOME_ACTIVATE_SCOPE = "environment:home:activate";
