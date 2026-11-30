# RenoAI Beta 费用与容量

公开价目核对日期为 2026-11-30。下文使用美元估算运营费用，维修报告里的新加坡元参考价另见[定价评估](evaluation.md)。估算使用一个 Vercel Pro 团队和一个 Supabase Pro Micro 项目，未读取生产配置、用量或账单，核对过程也未发起收费调用。

在 Vercel 适用量由每月 US$20 用量抵扣覆盖、Supabase 未超配额的情况下，示例月费约为 **US$45 加模型费用**。若 100 个账号每日活跃，以下示例的 US$0.07 模型费用只覆盖 500 次初始预留，约在第 5 个活跃日用完。流量、下载及保留记录仍会消耗各平台的用量。

## 运营费用

| 服务 | 参考方案与计价 |
| --- | --- |
| Qwen 模型 | 默认 `qwen3.7-flash`，新加坡 International 按每百万输入／输出 Token 计费。单次输入 ≤32K 为 US$0.030／0.130，32K–256K 为 US$0.100／0.400，256K–1M 为 US$0.200／0.800。项目可覆盖模型和端点。预算按无折扣计算，免费额度以工作区实际余额和有效期为准。 [Model Studio 官方价目](https://www.alibabacloud.com/help/en/model-studio/model-pricing) · [模型能力](https://www.alibabacloud.com/help/en/model-studio/text-generation-model) · [免费额度](https://www.alibabacloud.com/help/en/model-studio/model-usage-statistics) |
| Vercel 托管和函数 | Pro US$20/月，包含一个部署席位和 US$20 适用量抵扣。以新加坡 `sin1`、Fluid 2 GB 为例，Active CPU US$0.16/小时，Provisioned Memory US$0.0133/GB·小时，函数调用 US$0.60/百万次。模型等待占用内存，失败请求和定时清理会消耗函数用量。当前仓库没有指定函数地区，新项目默认地区为 `iad1`。 [Pro](https://vercel.com/docs/plans/pro-plan) · [函数计价](https://vercel.com/docs/functions/usage-and-pricing) · [新加坡单价](https://vercel.com/docs/pricing/regional-pricing/sin1) · [函数地区](https://vercel.com/docs/functions/configuring-functions/region) |
| Vercel CDN 和防火墙 | 新 Pro 团队的 Flat Rate CDN 含 100 万请求和 1 TB 传输，新加坡 Fast Origin Transfer 为 US$0.27/GB，WAF 限频允许请求为 US$0.65/百万次。Flat Rate CDN 扩容按档收费，额外吞吐适用公平使用条款。旧团队、其他地区和规则用量按其实际配置核对。 [Flat Rate CDN](https://vercel.com/changelog/flat-rate-cdn-is-now-ga-for-pro-teams) · [新加坡单价](https://vercel.com/docs/pricing/regional-pricing/sin1) · [WAF 限频](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting) |
| Supabase 数据库 | Pro US$25/月含 US$10 组织级计算抵扣，通常足够一个 Micro 实例。计量单位为 Compute 时数与配置的磁盘用量，Micro US$0.01344/小时。Pro 主数据库含 8 GB 磁盘，超出约 US$0.125/GB·月。 [Supabase 价目](https://supabase.com/pricing) · [Compute](https://supabase.com/docs/guides/platform/manage-your-usage/compute) · [磁盘](https://supabase.com/docs/guides/platform/manage-your-usage/disk-size) |
| Supabase 照片及出流量 | Pro 包含 100 GB 文件存储、250 GB 未缓存出流量和单独的 250 GB 缓存出流量。超出分别约为 US$0.0213/GB·月、US$0.09/GB、US$0.03/GB。文件按 GB·小时计费。PostgREST 响应、应用读原图和浏览器直连下载均须归入对应的 Supabase 用量。 [存储容量](https://supabase.com/docs/guides/platform/manage-your-usage/storage-size) · [出流量](https://supabase.com/docs/guides/platform/manage-your-usage/egress) |
| Google 登录及可选增项 | Auth.js 使用 Google 的基本身份范围和 JWT 会话。Google OAuth 文档未列按次登录价格，示例仅计相关托管请求。生产品牌审核、域名、额外席位或项目、税费、构建和日志增项以实际配置另计。 [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [生产品牌审核](https://developers.google.com/identity/verification/authentication-policy-compliance) · [Vercel 增项](https://vercel.com/docs/plans/pro-plan) · [Supabase 日志增项](https://supabase.com/docs/guides/platform/manage-your-usage/log-drains) |

本地文字 Demo 使用确定性报告，Qwen 调用量为零。云端 Demo 仍使用已配置的数据库和照片存储。Live 提取会发送描述和最多两张缩放照片，澄清与最终分析发送文本。Qwen 的图像输入消耗 Token。应用将长边缩到不超过 1,280 像素，并为每次模型请求设置 1,200 Token 的输出上限和 30 秒超时。实际 Token 数、执行时长和地区用量须从部署和账单获取。 [图像 Token](https://www.alibabacloud.com/help/en/model-studio/vision) · [模型请求实现](../src/server/ai/qwen.ts)

## 可复算的 Beta 示例

假设 30 天内每天是同一批活跃账号，每账号每日尝试 0.6 份维修，30% 需要澄清，每份维修平均另有 0.05 次新模型阶段机会。因此每份维修平均需求 2.35 次预留。示例取单次平均约 2,062 输入和 606 输出 Token，包含已计入输入的视觉 Token，且每次请求低于 32K 输入档。按 95% 的允许执行维修完成率估算成功量。

| 每日活跃账号 | 30 日需求 | 按额度可预留 | 估计完成 | Qwen 原价 | 参考月度合计 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 423 | 423 | 约 171 份 | US$0.06 | US$45.06 |
| 100 | 4,230 | 500 | 约 202 份 | US$0.07 | US$45.07 |

默认额度为每账号每日 12 次、站点每日 120 次、每账号并发 1 次和每分钟 3 次新模型操作。数据库和应用共同执行累计 500 次预留上限，可通过 `QWEN_BETA_CALL_LIMIT` 调低。日额度按 UTC 重置，累计额度在维修清理及每月结算之后保留。示例的 100 账号每日需求约 141 次，首四日最多合计预留 480 次。实际完成量还受各阶段等待、账号间额度争用和供应商错误影响。 [应用额度](../src/server/ai/config.ts) · [累计数据库上限](../supabase/migrations/202611290013_enforce_beta_model_call_ceiling.sql)

示例月费按固定托管费加模型费用估算，假设每次预留都产生一次计费调用。明确的派发前准备错误允许最多两次重试并复用同一预留，读图和函数执行仍可能额外计费。供应商是否接收请求存在不确定性时，按使用过该预留处理。业务核对用保存状态，费用核对用供应商账单。 [预留复用迁移](../supabase/migrations/202611290015_retry_model_preparation.sql)

## 公开发布时的容量与费用边界

- **文件和留存。** 默认每维修最多两张，每张最多 5 MiB，每账号 50 MiB，站点 900 MB。新上传授权每账号每 UTC 日最多 20 个，站点最多 200 个。每个有效上传令牌的初始预留按 5 MiB 计入，Supabase 的上传令牌有效两小时。云端维修记录和照片默认在维修最后更新七天后可清理，房屋保留。目前 Vercel 每日 19:00 UTC 触发一次，每次最多启动四批，每批最多处理 100 个同类清理候选，且有执行时间约束。积压会延长留存、占用容量，需核对清理报警和成功时间。 [上传令牌](https://supabase.com/docs/reference/javascript/storage-from-createsigneduploadurl) · [清理任务](../src/server/storage/cleanup.ts) · [Vercel Cron](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)
- **下载。** 照片上传和报告照片的浏览器下载直接连 Supabase。文件验证及 Live 提取会额外读取照片。应用默认每账号每分钟最多签 60 个新浏览器读链接。每 UTC 日每账号最多签 100 个新链接并预留 100 MB 原图字节，站点最多签 1,000 个并预留 1 GB。已签发的链接可由 Storage 重复处理下载，实际出流量由供应商计量。新签名和缓存随机参数会使缓存命中率下降。超过未缓存额度后，2,000 次 3 MiB 原图下载相当于约 6.29 GB 和 US$0.57 额外费用。相同流量在缓存额度也用完时约 US$0.19。 [Supabase 出流量](https://supabase.com/docs/guides/platform/manage-your-usage/egress) · [签名链接缓存](https://supabase.com/docs/guides/storage/cdn/smart-cdn) · [签名与读取](../src/server/storage/evidence.ts)
- **网站和数据库流量。** 模型额度用完后，登录、被拒绝的请求、轮询、清理和数据请求仍会产生用量。云端分析的提交与回放每账号最多 24 次/分钟、64 次/UTC 日。站点按账号分为八组，合计最多 192 次/分钟、2,048 次/UTC 日，单组可能先耗尽。默认 AI 状态查询每账号每分钟 30 次，云端数据读写每账号每分钟 90 次。云端每账号最多 25 间活跃房屋和 100 条活跃维修，删除标记计入 500 间房屋和 2,000 条维修的保留上限。账号数量、未验证的入口流量及签名照片下载仍可推高总量。 [分析请求额度](../supabase/migrations/202611300004_bound_cloud_analysis_admission.sql) · [状态上限](../src/server/ai/config.ts) · [账号和清理迁移](../supabase/migrations/202611290014_bound_account_storage_and_retention.sql)
- **平台控制。** Qwen 可按账号、工作区或 API Key 配置模型金额通知及到额停止。Vercel Pro 的 Spend Management 可按支持的团队和项目范围配置用量暂停，项目预算在抵扣前统计，Pro 团队预算在抵扣后统计。两家平台均说明停用会有延迟，期间可能继续计费。Supabase Pro Spend Cap 覆盖指定用量，例如出流量、磁盘与文件容量，计算及部分可选增项仍单独计费。达额可能限制服务。 [Qwen 预算](https://www.alibabacloud.com/help/en/model-studio/budget-management) · [Vercel Spend Management](https://vercel.com/docs/spend-management) · [Supabase Spend Cap](https://supabase.com/docs/guides/platform/cost-control)

发布验收应在选定的生产套餐及地区核对用量包含量和监测通知。验证站点的入口限频，记录两个应用暂停开关的生效行为，以及供应商已接收调用、既有上传令牌和读链接在暂停后如何处理。应用的模型预留及存储阈值，与各控制台的账单控制分别验收。 [发布验收](BETA_RELEASE_CHECKLIST.md)
