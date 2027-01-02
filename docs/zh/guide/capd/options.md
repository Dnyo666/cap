---
description: "capd 这款自托管开源 CAPTCHA 的配置：环境变量、代理后的客户端 IP、验证组件文件、健康检查和 API。"
---

# 配置

大多数设置都在控制台中，整个服务端的设置位于 **Instance settings** 下，单个站点密钥的设置位于该密钥的 **Key settings** 页面。

## 环境变量 {#environment-variables}

| 变量 | 作用 |
| --- | --- |
| `ADMIN_KEY` | 控制台密码，至少 12 个字符。必填。 |
| `VALKEY_URL` | Valkey 连接字符串，默认值为 `redis://localhost:6379`。也可以使用 Redis。 |
| `VALKEY_TLS_CA` | PEM 格式 CA 证书的路径，Cap 通过 TLS 连接 Valkey 时信任它，适用于使用自签名证书的服务器。请使用 `rediss://` URL。服务器要求客户端证书时，用 `VALKEY_TLS_CERT` 和 `VALKEY_TLS_KEY` 提供。 |
| `CLICKHOUSE_URL` | 将事件存入 ClickHouse 而不是 DuckDB，例如 `http://cap:password@clickhouse:8123/cap`。密码按原样填写，不要进行 URL 编码。 |
| `ANALYTICS` | Cap 保存数据分析的位置：`duckdb`、`clickhouse`、`redis` 或 `off`。`redis` 在 Valkey 中按小时保存总数，`off` 什么都不保存，见[只保留总数或关闭数据分析](./index.md#analytics-off)。不设置时，如果设置了 `CLICKHOUSE_URL` 就使用 ClickHouse，否则使用 DuckDB。 |
| `WEBHOOK_ALLOW_PRIVATE` | 设为 `true` 后，Webhook 可以向私有地址和回环地址发送请求，例如局域网内的 n8n。 |
| `DUCKDB_MEMORY_LIMIT`、`DUCKDB_THREADS` | DuckDB 的资源限制，默认值分别为 `256MB` 和 `2`。 |
| `CAP_WORLD_MAP_MODE` | 世界地图开关：`on`（默认）或 `off`，同时作用于控制台与公开分享页。通过环境变量配置时，控制台对应项会以只读锁定态展示（`mapLockedByEnv`）。 |
| `CAP_WORLD_MAP_ATTRIBUTION` | 显示在地图角落的可选审图号或版权标注（最多 200 字符，例如 `审图号：GS(2024)0650号`）。 |
| `CAP_IP_MAP_MODE` | 事件抽屉中的 IP 位置地图模式：`offline`（默认，纯本地离线矢量地图，无外部请求）、`off`（关闭）、`tianditu`（通过服务端鉴权同源代理加载天地图）或 `custom`（自定义 MapLibre 样式）。 |
| `CAP_IP_MAP_STYLE_URL` | 当 `CAP_IP_MAP_MODE=custom` 时的严格 `https://` MapLibre 样式 JSON 地址（校验主机名与端口，不允许携带凭据），其来源会自动加入页面 CSP `connect-src`。 |
| `CAP_IP_MAP_TIANDITU_TK` | 当 `CAP_IP_MAP_MODE=tianditu` 时的天地图 API Key（`tk`）。仅保存在服务端（通过控制台保存时使用 `ADMIN_KEY` 派生密钥 AES-256-GCM 加密存储），绝不下发给浏览器。 |

## 代理后的客户端 IP {#client-ips-behind-a-proxy}

Cap 按客户端 IP 对质询进行速率限制，默认每 5 秒 30 次请求。它使用套接字地址并忽略转发头，除非你在 **Instance settings > Visitor location > Your proxy or CDN** 下选择了你的代理。在 Cloudflare 后面时，选择 Cloudflare。对于 `X-Forwarded-For`，Cap 读取最后一项，也就是你的代理追加的那一项。

使用 nginx 时，这样转发地址：

```nginx
location / {
    proxy_pass http://localhost:3000;
    proxy_set_header X-Forwarded-For $remote_addr;
}
```

如果没有设置代理，所有访客会共用代理的速率限制桶。设置了头之后，不要直接暴露 3000 端口，否则客户端可以随意发送任何 IP。

## 通过代理登录 {#proxy-sign-in}

如果仪表盘放在 Authentik、Authelia、oauth2-proxy 或其他登录代理之后，Cap 可以直接让代理放行的人登录，不用再用 `ADMIN_KEY` 登录一次。在 **Instance settings > Users and sign-in** 中生成一个密钥，然后让代理在已登录的请求上加上 `X-Cap-Proxy-Secret` 请求头并带上这个密钥。使用 Caddy 时，只需在 forward auth 后面的 `reverse_proxy` 块里加一行：

```txt
reverse_proxy localhost:3000 {
    header_up X-Cap-Proxy-Secret {env.CAP_PROXY_SECRET}
}
```

使用 nginx 时，在受保护的 location 里加上 `proxy_set_header X-Cap-Proxy-Secret $cap_proxy_secret;`。验证组件的路由 `/assets/*`、`/<siteKey>/challenge`、`/<siteKey>/redeem`、`/<siteKey>/siteverify` 和 `/health` 不经过登录代理，也不需要这个请求头。

同时开启 **Admin key** 和 **Sign-in proxy**时，Cap 会在请求头存在时自动登录，其他人仍可用管理员密钥登录。如果你关闭 **Admin key**，管理员密钥登录会停用，Cap 会在每个仪表盘请求上检查请求头，因此在身份提供商里被移除的人会立即失去访问权限，即使他保留了会话令牌。两种模式下 API 密钥都照常可用。只有开启它的那个请求带有该请求头时，Cap 才会切换到仅限代理登录，所以你不会在仪表盘里把自己锁在外面。

Cap 只保存密钥的哈希值，丢失后请重新生成。如果配置出错的代理还是把你锁在了外面，可以用 `docker compose exec valkey valkey-cli DEL settings:proxy-auth` 删除这项设置。如果设置了 `REDIS_PREFIX`，请把它加在键名前面。

## 验证组件文件 {#asset-server}

默认情况下，验证组件从 jsDelivr 加载脚本和 WebAssembly 文件。开启 **Instance settings > Widget files > Serve widget files from this server** 后，Cap 会把这些文件下载到 Valkey，并在 `/assets/` 下提供，每个密钥的 **Add Cap to your site** 代码片段也会改为指向这里。同一区域还可以选择验证组件和 WASM 的版本。

## IP 数据 {#ip-data}

使用 DB-IP 和 MaxMind 查询时，Cap 会把 `.mmdb` 文件下载到 `/usr/src/app/data`。容器以 UID 1000 运行，因此绑定挂载的目录必须能被该用户写入：

```bash
mkdir -p ./cap-data && sudo chown 1000:1000 ./cap-data
```

## 地图设置与本地底图覆盖 {#maps}

世界分布地图和事件抽屉中的 IP 位置地图默认均**完全离线运行**，不会向任何外部瓦片服务器发起请求。可在 **Instance settings > Visitor location**、设置文件（`CAP_SETTINGS_FILE` 的 `settings.server` 段）或通过 `CAP_WORLD_MAP_*` / `CAP_IP_MAP_*` 环境变量进行配置。

- **环境变量锁定提示：** 当通过 `CAP_WORLD_MAP_*` 或 `CAP_IP_MAP_*` 环境变量配置时，环境变量优先级高于数据库配置，控制台会自动将对应项标记为环境变量锁定（`mapLockedByEnv`）并置为只读。
- **零闪烁关闭：** 当 `worldMapMode` 设为 `off` 时，服务端会在首屏 HTML 注入 `window.CAP_PAGE.map`，控制台总览、事件页与公开分享页均不会闪烁渲染地图或预拉取地图数据，地区列表会自动折叠为全宽单列布局。

### 本地合规底图覆盖（`DATA_DIR/world-map.json`）

如在境内面向公众部署（包含公开分享页）需使用自有或官方标准地图数据（例如将天地图 `GS(2024)0650号` 行政区划转换为 TopoJSON），可直接将文件放置于：

```bash
$DATA_DIR/world-map.json
```

在 Bun / Docker 部署中，存在该文件时 `capd` 会自动进行合法性校验（须为常规文件、体积 ≤ 20 MiB 且为合法 JSON 对象），并以弱 `ETag` / `304 Not Modified` 及 5 分钟短缓存替代内置的 `public/assets/countries-110m.json`（同时适用于控制台与公开分享页，更新底图文件后无需重启服务即可生效）。可配合 **Map attribution**（`CAP_WORLD_MAP_ATTRIBUTION`）在地图角落展示审图号（如 `审图号：GS(2024)0650号`）。在 Cloudflare Workers 无本地文件系统环境中，始终使用静态打包的内置合规底图。

TopoJSON 需包含 `objects.countries`（使用三位补零 ISO 3166-1 数字编号，如中国为 `"156"`），并可选择性包含 `objects.lines`（`LineString` / `MultiLineString`）用于渲染南海诸岛九段线/十段线等海上国界线。

如需基于公共领域 Natural Earth 数据重新生成或校验内置合规底图，可执行：

```bash
node scripts/build-world-map.mjs
cd capd && bun test test/world-map.test.js test/geo-names.test.js test/map-settings.test.js test/frontend-map-ui.test.js
```

### IP 位置地图模式与安全加固

- **`offline`（默认）：** 复用本地合规世界底图，在 Canvas 中围绕事件经纬度离线绘制局部矢量地图，零外部网络请求。
- **`off`：** 隐藏事件抽屉中的位置地图。
- **`tianditu`：** 通过 `capd` 服务端同源代理（`/ipmap/tianditu/:layer/:z/:x/:y`）加载天地图 `vec_w` + `cva_w` 瓦片：
  - **密钥加密与轮换：** 通过控制台保存的天地图 `tk` 使用基于 `ADMIN_KEY` 派生的 AES-256-GCM 密文存储（支持随 `ADMIN_KEY_PREVIOUS` 自动重加密），审计日志自动脱敏，绝不下发浏览器，且不会在回滚时将环境变量 `tk` 写入数据库。
  - **鉴权与配额保护：** 代理路由仅允许控制台会话访问（拒绝受限 API Key 与 OAuth MCP Token），自动按 `(x + y) % 8` 分片调度 `t0`–`t7.tianditu.gov.cn`，单 IP 限流 120 次/10 秒，并内置有界内存 LRU 瓦片缓存（最多 256 张 / 16 MiB，TTL 10 分钟）。
  - **响应安全校验：** 禁止上游重定向（`redirect: "error"`），单张瓦片流式读取上限 1 MiB，强制校验 `image/png|jpeg|webp` MIME 与文件魔数头，附带 `Content-Security-Policy: default-src 'none'; sandbox`，异常或非图片响应一律返回 `502` 且 `Cache-Control: no-store`。
- **`custom`：** 加载自定义 `https://` MapLibre 样式地址（`ipMapStyleUrl`）。服务端会对主机名与端口执行严格校验以防 CSP 注入，通过后再将其来源加入页面 CSP 的 `connect-src`。

## 健康检查 {#health-checks}

`GET /health` 在 Valkey 于 2 秒内响应时返回 `200`，否则返回 `503`，适合用于就绪检查。`GET /health/live` 只要进程在运行就返回 `200`，适合用于存活检查，这样编排系统就不会在 Valkey 故障期间重启 Cap。

## API {#api}

控制台的所有操作都可以通过 REST API 完成，文档位于你实例的 `/swagger`。在 **Instance settings > API and MCP** 下创建密钥，并以 `Authorization: Bot <api-key>` 的形式发送。

默认情况下，密钥可以执行所有操作。你可以把它设为只读，或限制为部分站点密钥，也可以两者都设置。限定为单个站点密钥的只读密钥可以安全地交给该站点的所有者，让他们查看自己的统计数据。
