/* statuspage.h - HTTP status page on port 80: GET / (HTML) and GET /status.json. */
#pragma once

#include "esp_http_server.h"

void statuspage_start(void);

/** The running web server (NULL if it failed to start), so the setup portal can add pages. */
httpd_handle_t statuspage_server(void);
