/*
 * net.h - network: Ethernet (LAN8720 on WT32-ETH01) or Wi-Fi station, chosen by the
 * `net` setting, with DHCP and optional static IP fallback. Hostname "ldl-<mac>".
 * The device id stays the Ethernet MAC in both modes, so a logger keeps its registration.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"

/** Read the Ethernet MAC (efuse) as 12 lowercase hex chars. */
void net_device_id(char out[13]);

/** Bring up the configured network (Ethernet or Wi-Fi) and start DHCP. */
esp_err_t net_init(const char *hostname);

/** One line for the console: "ethernet" or "wifi '<ssid>' -61 dBm". */
void net_describe(char *out, size_t len);
