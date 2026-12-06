# Accepted.win 评测摘要协议 v1

本文档和固定测试向量可随插件公开，按 CC0-1.0 提供。

向 `POST /v1/judge-reports` 发送 UTF-8 JSON，部署时通过 HTTPS 访问。请求体最大 16 KiB，Content-Type 为 `application/json`。请求头如下。

| HTTP 头 | 值 |
| --- | --- |
| X-Accepted-Site-Key | 站点公开标识，1–128 位 ASCII 字母、数字、下划线或连字符 |
| X-Accepted-Timestamp | 发送时的 Unix 毫秒，使用无前导零的十进制整数 |
| X-Accepted-Signature | 小写十六进制 HMAC-SHA256。密钥为配置中的 Base64 解码后得到的 32 字节，消息为时间戳 ASCII 字节、一个 ASCII 点号和原始 UTF-8 请求体字节依次连接 |

服务端允许发送时间与接收时间相差最多 300,000 毫秒。正文 `timestamp` 是原始事件时间，以 Unix 毫秒表示，允许 1970–9999 年。两者独立，重试时保留事件时间并重新生成发送时间及签名。签名覆盖请求体原始字节，序列化一次后发送同一份字节。

正文必填 `siteKey`、`domainId`、`userId`、`problemId`、`verdict`、`score`、`timeCostMs`、`memoryCostKb`、`codeLength`、`timestamp`，选填 `problemTags` 和 `eventId`。除站点标识外，标识及标签为非空字符串，最多 128 个 UTF-16 代码单元，禁止 ASCII 控制字符和未配对代理码位。最多 64 个标签。判定为 AC、WA、TLE、MLE、RE、CE、SE 之一。分数是有限非负数，耗时（毫秒）、内存（KB）、代码长度（字节）为非负 int32。正文 `siteKey` 必须与鉴权请求头匹配，`domainId` 必须是该租户下已启用的外部分域 ID。学员 ID 由插件脱敏后上传，评测摘要只携带元数据。

建议插件为每次评测事件生成稳定 `eventId`，同一事件重试沿用，重评等新事件使用新 ID。唯一范围为租户和分域。缺省时按规范化正文摘要去重，字段顺序和 JSON 空白无影响，标签顺序有意义。两次元数据完全相同的旧协议事件会合并，稳定事件 ID 可区分它们。去重状态随评测记录持久保存。

成功返回 JSON `{ "id": "123", "duplicate": false }`（201），重复事件返回原 ID 和 `duplicate: true`（200）。错误返回 `{ "error": "..." }`。签名、站点或发送时间无效返回 401，正文无效返回 400，正文站点不匹配返回 403，分域不存在或停用返回 404，同一事件 ID 对应不同正文返回 409，超限返回 413，媒体类型不支持返回 415。

固定向量见同目录的 `judge-report-v1.json`。其中时间戳仅用于校验签名算法。
