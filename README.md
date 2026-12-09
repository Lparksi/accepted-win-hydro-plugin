# Accepted.win HydroOJ 插件

独立 AGPL-3.0-only 插件。使用 Node.js 22+ 和 pnpm 10.20.0。

## 安装和配置

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
hydrooj addon add /绝对路径/accepted-win-hydro-plugin
```

在 HydroOJ 服务账户与目标 profile 下注册插件，然后重启 HydroOJ。使用默认 UI 的实例管理员可在管理面板进入 **Accepted.win 站点设置**，也可直接访问 `/manage/acceptedwin`。设置云端签发的 `siteKey` 和 32 字节 Base64 `secretKey`、API origin（HTTPS，环回联调可用 HTTP），以及按行分隔的 Hydro 域 ID。留空密钥保留已有值，留空域列表暂停该实例上报和教师任务。页面仅显示密钥是否已配置。签名密钥和独立的脱敏密钥保存在实例 MongoDB 的 `acceptedwin.config`，应随数据库做访问控制和备份。

## 评测摘要

插件通过 Hydro 的 `record/judge` 获取正常评测完成事件，报告判定、分数、毫秒、KiB、提交 UTF-8 字节数（文件型提交取存储元数据）和题目标签。上传仅包含 [公开评测协议](protocol/JUDGE_REPORT_V1.md) 的字段。学员标识按站点和 Hydro 用户 ID 做 HMAC，更新上报签名密钥不会改变学员标识。事件 ID 由记录 ID 和 Hydro 保存的完成时间组成，正常重评按新完成时间形成新事件。同一份序列化正文在传输失败、429 或 5xx 时最多重试两次，每次重新签名。请求在回调返回后异步执行，且重试前复核配置。进程退出会丢弃尚未送达的事件；当前版本无持久发送队列。

## 教师入口

启用域内具有「编辑域设置」权限的已登录用户可在域管理打开 **Accepted.win 教研任务**。提交测试数据任务时只上传教师填写的题号及约束，不自动读取或传输题面、提交源码或测试文件。题号可填写 Hydro 内部数字编号，与评测上报一致。也可触发该域周报，刷新任务状态，并下载云端已生成的产物。任务查询和下载同时校验当前域、发起人及云端站点。任务接口使用独立签名格式 `timestamp + "." + METHOD + "\\n" + pathname + "\\n" + rawBody`，请求头沿用评测协议，GET 正文为空。

教师页的 **本域定时周报** 展示最多 20 条近期定时任务。同域管理教师可打开报告详情并下载已完成的产物。手动任务继续由原发起人查询和下载。失败状态显示经过映射的中文说明，未知错误统一显示处理失败。

云端须提供签名接口 `GET /v1/tasks/weekly-report/scheduled/{domainId}`，并在任务详情和下载的成功响应中返回 `domainId` 与 `source`（`manual` 或 `scheduled`）。插件核对返回的域和来源后再展示状态或跳转下载。

## 验收范围

在 Node.js 26.12.1 和隔离 MongoDB 7 上实际装载 [HydroOJ 4.19.1](https://registry.npmjs.org/hydrooj/-/hydrooj-4.19.1.tgz) 与 [HydroOJ 5.1.0](https://registry.npmjs.org/hydrooj/-/hydrooj-5.1.0.tgz)。v4 联调使用框架 0.1.5、工具包 1.4.32、默认 UI 4.56.0、HydroJudge 3.4.0。npm 浮动解析至工具包 1.5.9 时，v4 会在插件加载前因 `@hydrooj/utils/lib/status` 缺失退出。v5 联调使用默认 UI 4.59.1 和 HydroJudge 4.1.0。其他补丁版本未验收。

两版均由合成学生通过 Hydro 提交客观题，真实 HydroJudge 判 AC，原云端验签接口返回成功并存入隔离 PostgreSQL。v5 同一提交重评产生新事件；v4 原事件重发返回 `duplicate: true`，清空启用域后新提交仍获 WA，云端无对应记录。普通学生访问管理端和教师入口被拒绝，设置页回读无密钥，无 CSRF 令牌保存被拒绝。编译型评测未覆盖，本地 HydroJudge 的编译器探测访问 `127.0.0.1:5050` 和 `[::1]:5050` 返回 `ECONNREFUSED`。

v5 教师页向阶段五本地 API 提交了测试数据和周报任务，重复提交同一表单返回相同的测试数据任务 ID。后续定时周报验收在 4.19.1 和 5.1.0 上使用真实云端调度入口、BullMQ worker 和私有 MinIO，由两名同域教师分别取得签名 PNG。两版均验证跨域、跨租户、未授权学生、缺少 CSRF 和他人手动任务访问被拒绝，以及已知错误映射和未知错误隐藏。

## 站点额度

站点管理员从控制面板打开 **Accepted.win 站点额度**（`/manage/acceptedwin/billing`）。页面显示服务端目录中的三档套餐、造数与周报成本、当前模式余额、扣退充流水与订单。已付款订单可查看 Stripe 提供的收据。较早的流水和订单可翻页查看。允许结账时，管理员确认页面报价后前往 Stripe。测试模式使用独立额度，正式价格由服务端另行配置。

付款回跳后请刷新查看到账结果。普通教师和学生无法打开站点计费页。站点 HMAC 密钥保存在 Hydro 服务端，浏览器只接触报价、受控链接和本站账单。
