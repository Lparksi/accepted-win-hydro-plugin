# @accepted-win/hydro-plugin

[Accepted.win](https://accepted.win) 官方开源 HydroOJ 插件，采用 **AGPL-3.0-only** 许可证发布。

插件安装在学校的 HydroOJ 上，让教师生成测试数据和家长周报，也让学生在练习卡住时获得分步提示。云端服务由 Accepted.win 单独提供。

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

重启 HydroOJ 后，实例管理员可在管理面板进入 **教研服务设置**（`/manage/acceptedwin`），填写：

- 云端签发的 `siteKey` 与 32 字节 Base64 `secretKey`
- API Origin（生产环境必须使用 `https://`，本地环回联调允许 `http://`）
- 启用上报与教研任务的 Hydro 域 ID 列表（每行一个）
- 调试提示默认关闭。需要时可指定哪些域能使用，以及每名学生的每日次数（1–50 次，默认 5 次，按北京时间）。

密钥留空会沿用已保存的值；清空域列表可暂停上报与教师任务。密钥和站点设置都随本实例的 MongoDB 保存。

## 核心能力与数据边界

1. **评测摘要上报**：每次评测完成后，会按 [评测协议](protocol/JUDGE_REPORT_V1.md) 记录判定、分数、耗时、内存、代码字节数和题目标签。练习记录用学校内生成的匿名编号关联。
2. **教师教研工作台**：授权域内具有「编辑域设置」权限的教师可在域管理进入 **教师工作台**，提交测试数据约束生成 20 组测点 ZIP，或生成并下载家长学情周报 PNG，并查看本域最近 20 条定时周报。
3. **调试提示**：练习卡住时，提交者或有权限的域教师可以先看排查方向，再看一个小反例。比赛、测验和预测提交不提供提示。每次查询会用到本次提交的代码片段、题目信息和编译提示，生成的提示留在学校的 HydroOJ，重看不扣积分。
4. **站点积分与账单**：站点管理员可在 `/manage/acceptedwin/billing` 查看余额、充值套餐、积分流水、订单和收据。

### 在题目页生成测试数据

有编辑权限的教师可在普通题目的详情、编辑或文件页打开「生成测试数据」。创建新题时，也可勾选保存后前往生成。题面会自动带入，可按需要修改，再生成 20 组测试数据。完成后可下载 ZIP，再到本题测试数据页上传。


调试提示每次约 3–4 积分，家长周报每份约 6–8 积分，20 组测试数据每题约 11–16 积分。按实际用量结算，失败不扣费。

## 许可证

本项目采用 [GNU Affero General Public License v3.0 (AGPL-3.0-only)](LICENSE) 开源。
