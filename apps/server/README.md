# `@card-platform/server`

1B 的 Node HTTP + WebSocket 入口。传输层只负责票据、限速、帧大小、连接生命周期和消息广播；房间/对局权威状态仍由 `packages/match-engine` 的 `RoomService` 持有。

## 启动

```bash
CARD_PLATFORM_DEV_TICKETS=1 npm run dev:server
```

默认监听 `127.0.0.1:8787`。

## 本地取票与连接

```bash
curl -X POST http://127.0.0.1:8787/tickets -H 'X-Principal-Id: player-1'
```

响应中的 `ticket` 用于建立连接：

```text
ws://127.0.0.1:8787/ws?ticket=<ticket>
```

`CARD_PLATFORM_DEV_TICKETS=1` 仅用于本地开发；生产环境必须由真实身份提供方签发票据并关闭该开关。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8787` | HTTP/WS 端口 |
| `HOST` | `127.0.0.1` | 监听地址 |
| `CARD_PLATFORM_DEV_TICKETS` | 关闭 | 启用未认证的开发取票端点 |
| `CARD_PLATFORM_TICKET_TTL_MS` | `30000` | 票据有效期 |
| `CARD_PLATFORM_MAX_MESSAGE_BYTES` | `65536` | 单帧大小上限 |
| `CARD_PLATFORM_RATE_CAPACITY` | `30` | 每主体令牌桶容量 |
| `CARD_PLATFORM_RATE_REFILL_PER_SECOND` | `10` | 每主体令牌补充速率 |
| `CARD_PLATFORM_TICK_INTERVAL_MS` | `1000` | 房间/托管/超时 tick 周期；`0` 关闭 |
| `CARD_PLATFORM_LIGHTING_TIMEOUT_MS` | `30000` | 亮牌动作截止时间 |
| `CARD_PLATFORM_PLAY_TIMEOUT_MS` | `20000` | 出牌动作截止时间 |
| `CARD_PLATFORM_TAKEOVER_DELAY_MS` | `3000` | 断线后备用 AI 接管延迟 |
| `CARD_PLATFORM_RECONNECT_WINDOW_MS` | `60000` | 真人重连窗口 |
| `CARD_PLATFORM_ALLOWED_ORIGINS` | 未设置 | 逗号分隔的 WS/HTTP Origin 白名单 |

## 端点

- `GET /healthz`：存活检查。
- `POST /tickets`：仅在启用开发取票时可用，读取 `X-Principal-Id` 或 `?principalId=`。
- `WS /ws?ticket=...`：WebSocket 协议入口，消息 body 为 `match-engine` 的 `ClientRequest` / `ServerMessage` JSON。

## 对局与推荐

- 房间/对局权威状态由 `packages/match-engine` 的 `RoomService` 持有；规则按《对家拱猪·系统开发硬规则 v1.0》，整盘固定 5 局、必须打满。
- 在座真人可在自己的决策点发送 `RequestRecommendation`，服务端使用该席冻结的推荐绑定计算建议，并按真实动作的合法集合校验。
- 推荐是只读的：不占用决策点、不改变对局状态；每次响应以 `AUDIT_ONLY` 的 `RECOMMENDATION_ISSUED` 事件记录，不进入公开投影。
- 推荐请求必须匹配当前决策点，重复请求幂等；观察者、未入座者和无推荐绑定的座位会被拒绝。
