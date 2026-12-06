# Accepted.win HydroOJ 插件

AGPL-3.0-only。此仓库提供独立构建的插件骨架。使用 Node.js 22+ 和 pnpm 10.20.0，依次运行 `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm build` 和 `pnpm test`。构建入口为 `dist/index.js`。正式发布时由维护者移除包的 `private` 标记并确认 HydroOJ 安装入口。

通过 HTTPS JSON 接入 Accepted.win，参见 [评测摘要协议和签名约定](protocol/JUDGE_REPORT_V1.md)。后续接入 HydroOJ v4/v5 评测钩子与实例后台配置，对学员标识脱敏，并在重试时沿用事件 ID。
