# @accepted-win/hydro-plugin

[Accepted.win](https://accepted.win) 官方开源 HydroOJ 插件，采用 **AGPL-3.0-only** 许可证发布。

本仓库**仅包含**运行在机构自建 HydroOJ 实例侧的开源插件代码；Accepted.win 云端造数、周报生成与计费服务为独立的商业托管服务，双方仅通过公开的签名 HTTP 协议通信。

## 环境要求

- Node.js `>= 22`
- HydroOJ `4.19+` / `5.1+`（含默认 UI）

## 安装与注册

### 方式一：通过 npm / yarn 全局安装（推荐）

```sh
# 使用 npm
npm install -g @accepted-win/hydro-plugin

# 或使用 yarn
yarn global add @accepted-win/hydro-plugin

# 在 HydroOJ 服务账户下注册插件并重启
hydrooj addon add @accepted-win/hydro-plugin
pm2 restart hydrooj
```

### 方式二：从源码构建与本地注册

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
hydrooj addon add /绝对路径/accepted-win-hydro-plugin
```

## 站点配置

重启 HydroOJ 后，实例管理员可在管理面板进入 **Accepted.win 站点设置**（`/manage/acceptedwin`），填写：

- 云端签发的 `siteKey` 与 32 字节 Base64 `secretKey`
- API Origin（生产环境必须使用 `https://`，本地环回联调允许 `http://`）
- 启用上报与教研任务的 Hydro 域 ID 列表（每行一个）

安全说明：
- 留空密钥字段将保留已保存的密钥；留空域列表会暂停该实例的上报与教师任务；设置页回读永不返回明文密钥。
- 签名密钥与独立的学员脱敏密钥保存在本实例 MongoDB 的 `acceptedwin.config` 集合中，请随数据库做好权限隔离与备份。

## 核心能力与数据边界

1. **评测摘要上报**：监听 Hydro 的 `record/judge` 完成事件，仅上报 [公开评测协议](protocol/JUDGE_REPORT_V1.md) 定义的脱敏摘要（判定、分数、耗时、内存、字节数、题目标签）；学员标识在插件本地基于独立密钥做不可逆 HMAC 脱敏，不上传学员姓名、账号或源码。
2. **教师教研工作台**：授权域内具有「编辑域设置」权限的教师可在域管理进入 **Accepted.win 教研任务**，提交测试数据约束生成 20 组测点 ZIP，或生成并下载家长学情周报 PNG，并查看本域最近 20 条定时周报。
3. **站点额度与账单**：站点管理员可在 `/manage/acceptedwin/billing` 查看当前余额、三档套餐目录、扣退充流水、订单与收据；浏览器端不接触任何站点 HMAC 密钥。

## 许可证

本项目采用 [GNU Affero General Public License v3.0 (AGPL-3.0-only)](LICENSE) 开源。
