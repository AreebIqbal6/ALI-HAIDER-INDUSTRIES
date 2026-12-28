/*
 * portal.h - Wi-Fi setup from a phone.
 *
 * The logger opens its own Wi-Fi "LDL-<last 4 of deviceId>" (password: the 12-character
 * deviceId). A phone that joins it is sent to the setup page (captive portal), where the
 * factory network, and optionally the machine name, token and server, are chosen. The
 * logger saves them, restarts and joins that network; the hotspot is gone.
 *
 * The hotspot opens when:
 *   - Wi-Fi mode is selected but no network is set (until it is set),
 *   - the Wi-Fi network cannot be reached for 3 minutes (closes again once connected),
 *   - the power is switched on 3 times within about 10 s each (open for 15 minutes),
 *   - the console command `setup` is typed (open for 15 minutes).
 * The setup pages answer only while the hotspot is open, never from the factory network.
 */
#pragma once

#include <stdbool.h>

/** Call early at boot (after cfg_load): counts quick power-ons. True = open the hotspot. */
bool portal_quick_power_on(void);

/** Call after net_init and statuspage_start: opens the hotspot if needed and watches Wi-Fi. */
void portal_init(bool open_now);

/** Open the hotspot for `minutes` (0 = until the logger is set up or connects). */
void portal_open(int minutes);

bool portal_is_open(void);
