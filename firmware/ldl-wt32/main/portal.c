#include "portal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cJSON.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lwip/sockets.h"
#include "nvs.h"
#include "sdkconfig.h"

#include "app.h"
#include "config.h"
#include "ldl_util.h"
#include "net.h"
#include "statuspage.h"

static const char *TAG = "portal";

#define QUICK_POWER_ONS 3
#define QUICK_WINDOW_MS 10000
#define CANT_CONNECT_MS (3 * 60 * 1000)
#define MANUAL_MINUTES 15
#define AP_IP "192.168.4.1"

static volatile bool s_open;
static volatile int64_t s_close_at_us; /* 0 = no time limit */
static volatile bool s_close_when_connected;
static volatile bool s_dns_stop;
static esp_timer_handle_t s_reboot;
static bool s_handlers_added;

/* ---------------- quick power-on detection (NVS counter) ---------------- */

static void quick_reset(void *arg)
{
    nvs_handle_t h;
    if (nvs_open("ldl", NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_u8(h, "qboot", 0);
        nvs_commit(h);
        nvs_close(h);
    }
}

bool portal_quick_power_on(void)
{
    if (esp_reset_reason() != ESP_RST_POWERON) {
        return false; /* brownouts, crashes and reboots do not count */
    }
    uint8_t n = 0;
    nvs_handle_t h;
    if (nvs_open("ldl", NVS_READWRITE, &h) != ESP_OK) {
        return false;
    }
    nvs_get_u8(h, "qboot", &n);
    n++;
    const bool hit = n >= QUICK_POWER_ONS;
    nvs_set_u8(h, "qboot", hit ? 0 : n);
    nvs_commit(h);
    nvs_close(h);
    if (!hit) {
        /* still on after a while: it was a normal power-on, start counting again */
        static esp_timer_handle_t t;
        const esp_timer_create_args_t a = {.callback = quick_reset, .name = "qboot"};
        if (esp_timer_create(&a, &t) == ESP_OK) {
            esp_timer_start_once(t, (uint64_t)QUICK_WINDOW_MS * 1000);
        }
    }
    ESP_LOGI(TAG, "power-on %u of %u for the setup hotspot", n, QUICK_POWER_ONS);
    return hit;
}

/* ---------------- captive DNS: every name points at the logger ---------------- */

static void dns_task(void *arg)
{
    int sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    struct sockaddr_in addr = {.sin_family = AF_INET, .sin_port = htons(53), .sin_addr.s_addr = htonl(INADDR_ANY)};
    struct timeval tv = {.tv_sec = 1};
    if (sock < 0 || bind(sock, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        ESP_LOGE(TAG, "dns: cannot bind port 53");
        if (sock >= 0) {
            close(sock);
        }
        vTaskDelete(NULL);
        return;
    }
    setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    uint8_t buf[512];
    const uint8_t ip[4] = {192, 168, 4, 1};
    while (!s_dns_stop) {
        struct sockaddr_in from;
        socklen_t flen = sizeof(from);
        int n = recvfrom(sock, buf, sizeof(buf) - 16, 0, (struct sockaddr *)&from, &flen);
        if (n < 12 || (buf[2] & 0x80)) {
            continue; /* timeout, too short or not a query */
        }
        /* find the end of the first question: name labels, then type + class */
        int p = 12;
        while (p < n && buf[p]) {
            p += buf[p] + 1;
        }
        p += 5;
        if (p > n) {
            continue;
        }
        buf[2] = 0x81; /* response, recursion desired copied */
        buf[3] = 0x80; /* recursion available, no error */
        buf[6] = 0;    /* 1 answer */
        buf[7] = 1;
        buf[8] = buf[9] = buf[10] = buf[11] = 0;
        const uint8_t answer[16] = {0xC0, 0x0C, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ip[0], ip[1], ip[2], ip[3]};
        memcpy(&buf[p], answer, sizeof(answer));
        sendto(sock, buf, p + sizeof(answer), 0, (struct sockaddr *)&from, flen);
    }
    close(sock);
    vTaskDelete(NULL);
}

/* ---------------- web pages ---------------- */

static const char PAGE[] =
    "<!doctype html><html><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
    "<title>Logger setup</title><style>"
    "body{font:16px system-ui,sans-serif;margin:0;background:#f1f5f9;color:#0f172a}"
    "main{max-width:420px;margin:auto;padding:16px}h1{font-size:20px;margin:8px 0}"
    ".card{background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:14px;margin:12px 0}"
    "label{display:block;font-size:13px;color:#475569;margin:10px 0 4px}"
    "input,select{width:100%;box-sizing:border-box;font-size:16px;padding:10px;border:1px solid #94a3b8;border-radius:8px}"
    "button{width:100%;font-size:16px;padding:12px;border:0;border-radius:8px;background:#1d4ed8;color:#fff;margin-top:14px}"
    ".sec{background:#fff;color:#1d4ed8;border:1px solid #1d4ed8}small{color:#64748b}"
    "dl{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;font-size:14px;margin:0}dt{color:#64748b}"
    "</style></head><body><main><h1>Loom logger setup</h1>"
    "<div class=card><dl id=info><dt>Loading</dt><dd></dd></dl></div>"
    "<form class=card method=post action=/setup>"
    "<label for=net>Connection</label><select id=net name=net onchange=mode()>"
    "<option value=wifi>Wi-Fi</option><option value=eth>Ethernet cable</option></select>"
    "<div id=w><label for=ssid>Wi-Fi network</label><select id=ssid name=ssid></select>"
    "<button type=button class=sec onclick=scan()>Search for networks</button>"
    "<label for=other>Or type the network name</label><input id=other name=other maxlength=32 autocomplete=off>"
    "<label for=pass>Wi-Fi password</label><input id=pass name=pass type=password maxlength=64>"
    "<small>Leave empty to keep the saved password for the same network.</small></div>"
    "<details><summary style='margin-top:12px'>Machine, token and server (optional)</summary>"
    "<label for=machine>Machine name</label><input id=machine name=machine maxlength=32 placeholder='PIC-123456'>"
    "<label for=token>Device token</label><input id=token name=token type=password maxlength=255>"
    "<small>Empty fields keep their current value.</small>"
    "<label for=url>Server</label><input id=url name=url maxlength=159></details>"
    "<button>Save and connect</button></form>"
    "<small>The logger restarts and joins the network. Then reconnect your phone to the factory Wi-Fi.</small>"
    "</main><script>"
    "function mode(){document.getElementById('w').style.display=net.value=='wifi'?'':'none'}"
    "function esc(s){return String(s).replace(/[&<>\"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;'}[c]))}"
    "async function info(){const j=await (await fetch('/setup/info')).json();net.value=j.net;mode();"
    "machine.placeholder=j.machine||'PIC-123456';url.placeholder=j.url||'';"
    "info_.innerHTML=[['Logger',j.deviceId],['Machine',j.machine||'not set'],['Firmware',j.firmware],"
    "['Network',j.network],['Token',j.token?'set':'not set']].map(r=>'<dt>'+r[0]+'</dt><dd>'+esc(r[1])+'</dd>').join('');"
    "ssid.innerHTML='<option value=\"'+esc(j.ssid)+'\">'+esc(j.ssid||'(none)')+'</option>'}"
    "async function scan(){ssid.innerHTML='<option>Searching...</option>';"
    "const l=await (await fetch('/setup/scan')).json();ssid.innerHTML=l.map(n=>'<option value=\"'+esc(n.ssid)+'\">'"
    "+esc(n.ssid)+' ('+(n.rssi>-60?'strong':n.rssi>-72?'good':'weak')+', '+n.rssi+' dBm)</option>').join('')"
    "||'<option value=\"\">No networks found</option>'}"
    "const info_=document.getElementById('info');info();scan()</script></body></html>";

static esp_err_t send_json(httpd_req_t *req, cJSON *j)
{
    char *txt = cJSON_PrintUnformatted(j);
    cJSON_Delete(j);
    if (!txt) {
        return httpd_resp_send_500(req);
    }
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    httpd_resp_sendstr(req, txt);
    cJSON_free(txt);
    return ESP_OK;
}

static esp_err_t closed(httpd_req_t *req)
{
    return httpd_resp_send_err(req, HTTPD_404_NOT_FOUND, "Not found");
}

static esp_err_t get_page(httpd_req_t *req)
{
    if (!s_open) {
        return closed(req);
    }
    httpd_resp_set_type(req, "text/html");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, PAGE, sizeof(PAGE) - 1);
}

static esp_err_t get_info(httpd_req_t *req)
{
    if (!s_open) {
        return closed(req);
    }
    ldl_cfg_t c;
    cfg_get(&c);
    app_status_t st;
    app_status_get(&st);
    char netinfo[96];
    net_describe(netinfo, sizeof(netinfo));
    cJSON *j = cJSON_CreateObject();
    cJSON_AddStringToObject(j, "deviceId", st.device_id);
    cJSON_AddStringToObject(j, "machine", c.machine);
    cJSON_AddStringToObject(j, "firmware", CONFIG_LDL_FIRMWARE_VERSION);
    cJSON_AddStringToObject(j, "net", c.net);
    cJSON_AddStringToObject(j, "ssid", c.wifi_ssid);
    cJSON_AddStringToObject(j, "url", c.url);
    cJSON_AddBoolToObject(j, "token", c.token[0] != 0);
    cJSON_AddStringToObject(j, "network", st.has_ip ? netinfo : "not connected");
    memset(&c, 0, sizeof(c));
    return send_json(req, j);
}

static esp_err_t get_scan(httpd_req_t *req)
{
    if (!s_open) {
        return closed(req);
    }
    net_wifi_hold(true); /* the station must not be connecting while it scans */
    wifi_scan_config_t sc = {.show_hidden = false};
    uint16_t n = 0;
    wifi_ap_record_t *aps = NULL;
    if (esp_wifi_scan_start(&sc, true) == ESP_OK && esp_wifi_scan_get_ap_num(&n) == ESP_OK && n) {
        if (n > 30) {
            n = 30;
        }
        aps = calloc(n, sizeof(*aps));
        if (!aps || esp_wifi_scan_get_ap_records(&n, aps) != ESP_OK) {
            n = 0;
        }
    }
    net_wifi_hold(false);
    cJSON *list = cJSON_CreateArray();
    for (int i = 0; i < n; i++) {
        const char *name = (const char *)aps[i].ssid;
        bool seen = !name[0];
        for (int k = 0; k < i && !seen; k++) { /* one entry per name, strongest first (records are sorted) */
            seen = strcmp(name, (const char *)aps[k].ssid) == 0;
        }
        if (seen) {
            continue;
        }
        cJSON *e = cJSON_CreateObject();
        cJSON_AddStringToObject(e, "ssid", name);
        cJSON_AddNumberToObject(e, "rssi", aps[i].rssi);
        cJSON_AddBoolToObject(e, "secure", aps[i].authmode != WIFI_AUTH_OPEN);
        cJSON_AddItemToArray(list, e);
    }
    free(aps);
    return send_json(req, list);
}

static void do_reboot(void *arg)
{
    esp_restart();
}

static esp_err_t post_setup(httpd_req_t *req)
{
    if (!s_open) {
        return closed(req);
    }
    static char body[2048]; /* the web server runs one request at a time */
    if (req->content_len >= sizeof(body)) {
        return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Too long");
    }
    int got = 0;
    while (got < (int)req->content_len) {
        int r = httpd_req_recv(req, body + got, req->content_len - got);
        if (r <= 0) {
            return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Read failed");
        }
        got += r;
    }
    body[got] = '\0';

    char net[8] = "", ssid[33] = "", other[33] = "", pass[65] = "", machine[33] = "", token[256] = "", url[160] = "";
    ldl_form_value(body, "net", net, sizeof(net));
    ldl_form_value(body, "ssid", ssid, sizeof(ssid));
    ldl_form_value(body, "other", other, sizeof(other));
    ldl_form_value(body, "pass", pass, sizeof(pass));
    ldl_form_value(body, "machine", machine, sizeof(machine));
    ldl_form_value(body, "token", token, sizeof(token));
    ldl_form_value(body, "url", url, sizeof(url));
    memset(body, 0, sizeof(body));
    if (other[0]) {
        strlcpy(ssid, other, sizeof(ssid));
    }

    const char *problem = NULL;
    const bool wifi = strcmp(net, "eth") != 0;
    if (wifi && !ssid[0]) {
        problem = "Choose or type a Wi-Fi network.";
    } else if (pass[0] && strlen(pass) < 8) {
        problem = "A Wi-Fi password has at least 8 characters.";
    } else if (machine[0] && strncmp(machine, "PIC-", 4) != 0) {
        problem = "The machine name must start with PIC-.";
    }
    if (!problem) {
        ldl_cfg_t c;
        cfg_get(&c);
        const bool same_network = strcmp(c.wifi_ssid, ssid) == 0;
        esp_err_t err = cfg_set("net", wifi ? "wifi" : "eth");
        if (wifi && err == ESP_OK) {
            err = cfg_set("wifi_ssid", ssid);
            /* empty password: keep it for the same network, open network otherwise */
            if (err == ESP_OK && (pass[0] || !same_network)) {
                err = cfg_set("wifi_pass", pass);
            }
        }
        if (err == ESP_OK && machine[0]) {
            err = cfg_set("machine", machine);
        }
        if (err == ESP_OK && token[0]) {
            err = cfg_set("token", token);
        }
        if (err == ESP_OK && url[0]) {
            err = cfg_set("url", url);
        }
        memset(&c, 0, sizeof(c));
        if (err != ESP_OK) {
            problem = "Could not save the settings.";
        }
    }
    memset(pass, 0, sizeof(pass));
    memset(token, 0, sizeof(token));

    char html[640];
    if (problem) {
        snprintf(html, sizeof(html),
                 "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'>"
                 "<body style='font:16px system-ui;padding:16px'><h2>Not saved</h2><p>%s</p>"
                 "<p><a href=/setup>Back</a></p>",
                 problem);
    } else {
        snprintf(html, sizeof(html),
                 "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'>"
                 "<body style='font:16px system-ui;padding:16px'><h2>Saved</h2>"
                 "<p>The logger restarts now and connects %s%s%s. This hotspot closes.</p>"
                 "<p>Reconnect your phone to the factory Wi-Fi. Within a minute the loom shows as online on the "
                 "dashboard. If it does not, the hotspot opens again after 3 minutes so you can correct it.</p>",
                 wifi ? "to <b>" : "by Ethernet cable", wifi ? ssid : "", wifi ? "</b>" : "");
        ESP_LOGI(TAG, "settings saved from the setup page, restarting");
        esp_timer_start_once(s_reboot, 1500 * 1000);
    }
    httpd_resp_set_type(req, "text/html");
    return httpd_resp_sendstr(req, html);
}

/* Phones check a known address to detect a hotspot login page: send them to the setup page. */
static esp_err_t not_found(httpd_req_t *req, httpd_err_code_t err)
{
    if (!s_open) {
        return httpd_resp_send_err(req, HTTPD_404_NOT_FOUND, "Not found");
    }
    httpd_resp_set_status(req, "302 Found");
    httpd_resp_set_hdr(req, "Location", "http://" AP_IP "/setup");
    return httpd_resp_send(req, NULL, 0);
}

static void add_handlers(void)
{
    httpd_handle_t h = statuspage_server();
    if (s_handlers_added || !h) {
        return;
    }
    const httpd_uri_t uris[] = {
        {.uri = "/setup", .method = HTTP_GET, .handler = get_page},
        {.uri = "/setup", .method = HTTP_POST, .handler = post_setup},
        {.uri = "/setup/info", .method = HTTP_GET, .handler = get_info},
        {.uri = "/setup/scan", .method = HTTP_GET, .handler = get_scan},
    };
    for (size_t i = 0; i < sizeof(uris) / sizeof(uris[0]); i++) {
        httpd_register_uri_handler(h, &uris[i]);
    }
    httpd_register_err_handler(h, HTTPD_404_NOT_FOUND, not_found);
    s_handlers_added = true;
}

/* ---------------- open / close ---------------- */

static void close_portal(void)
{
    if (!s_open) {
        return;
    }
    s_open = false;
    s_dns_stop = true;
    if (net_is_wifi()) {
        esp_wifi_set_mode(WIFI_MODE_STA);
    } else {
        esp_wifi_stop(); /* Ethernet mode: the radio is only needed for the hotspot */
    }
    ESP_LOGI(TAG, "setup hotspot closed");
}

void portal_open(int minutes)
{
    s_close_at_us = minutes > 0 ? esp_timer_get_time() + (int64_t)minutes * 60 * 1000000 : 0;
    if (s_open) {
        return;
    }
    if (net_wifi_ensure() != ESP_OK) {
        ESP_LOGE(TAG, "cannot start Wi-Fi for the setup hotspot");
        return;
    }
    add_handlers();
    app_status_t st;
    app_status_get(&st);
    wifi_config_t ap = {0};
    const size_t idlen = strlen(st.device_id);
    snprintf((char *)ap.ap.ssid, sizeof(ap.ap.ssid), "LDL-%s", idlen >= 4 ? st.device_id + idlen - 4 : st.device_id);
    ap.ap.ssid_len = (uint8_t)strlen((char *)ap.ap.ssid);
    strlcpy((char *)ap.ap.password, st.device_id, sizeof(ap.ap.password)); /* 12 characters */
    ap.ap.authmode = WIFI_AUTH_WPA2_PSK;
    ap.ap.max_connection = 2;
    ap.ap.channel = 1;
    esp_wifi_set_mode(WIFI_MODE_APSTA);
    esp_wifi_set_config(WIFI_IF_AP, &ap);
    esp_wifi_start();
    s_open = true;
    s_dns_stop = false;
    xTaskCreate(dns_task, "portal_dns", 3072, NULL, 4, NULL);
    ESP_LOGW(TAG, "SETUP HOTSPOT OPEN: join Wi-Fi '%s' (password: %s) and open http://" AP_IP "/setup",
             (char *)ap.ap.ssid, st.device_id);
    app_set_error("setup hotspot open: %s", (char *)ap.ap.ssid);
}

bool portal_is_open(void)
{
    return s_open;
}

static void watch_task(void *arg)
{
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(5000));
        const int64_t now = esp_timer_get_time();
        if (s_open) {
            wifi_sta_list_t phones = {0};
            const bool phone_connected = esp_wifi_ap_get_sta_list(&phones) == ESP_OK && phones.num > 0;
            if (s_close_at_us && now > s_close_at_us && !phone_connected) {
                close_portal();
            } else if (s_close_when_connected && net_has_ip() && !phone_connected) {
                s_close_when_connected = false;
                close_portal();
            }
        } else {
            const int64_t down = net_wifi_down_since_us();
            if (down && now - down > (int64_t)CANT_CONNECT_MS * 1000) {
                ESP_LOGW(TAG, "Wi-Fi not reachable for 3 minutes: opening the setup hotspot");
                s_close_when_connected = true;
                portal_open(0);
            }
        }
    }
}

void portal_init(bool open_now)
{
    const esp_timer_create_args_t a = {.callback = do_reboot, .name = "portal_reboot"};
    esp_timer_create(&a, &s_reboot);
    ldl_cfg_t c;
    cfg_get(&c);
    const bool needs_setup = strcmp(c.net, "wifi") == 0 && !c.wifi_ssid[0];
    memset(&c, 0, sizeof(c));
    if (needs_setup) {
        portal_open(0);
    } else if (open_now) {
        portal_open(MANUAL_MINUTES);
    }
    xTaskCreate(watch_task, "portal_watch", 3072, NULL, 3, NULL);
}
