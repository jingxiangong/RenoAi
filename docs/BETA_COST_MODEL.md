# RenoAI Beta 费用与容量模型

核价日期为 2026-11-29，金额统一为美元（USD），未转换汇率。维修报告里的 SGD 工程估价是独立产品数据。本文估算 30 天运行账单，并拆开模型、托管、数据库和文件。检查依据包括起始提交 `1b01590`、本轮分支、环境模板及厂商官方价目。生产套餐、控制台配置、Token 实测、真实账单和 FX 均待所有者核验。计算未发起收费调用或压测。

**现有额度优先制约服务量。** 初始整轮 500 次全可用时，100 DAU 的 Normal 情景约在第 5 个活跃日耗尽，理论上可支撑约 202 份成功报告。按下文参考套餐，这 500 次在相应 Token 结构下约为 US$0.07 的 Qwen 原价，示例月计 US$45.07 加未选项费用。1 万 DAU 的 Abuse/Failure 情景仍可产生约 US$1,117 的月度托管和数据库量级，同时只有约 17 份成功报告。模型调用数、完成量和整站账单需要分别控制。

## 计费路径与官方报价

| 路径与付费方 | 当前代码路径与方案假设 | 可核验单价、包含量和超额 |
| --- | --- | --- |
| Qwen 推理与 Vision · RenoAI 运营者 | Next.js 服务端调用 Model Studio OpenAI-compatible Chat。提取使用文字和最多 2 张缩放照片，澄清及最终分析传文字。模型及端点可由 `QWEN_MODEL`、`QWEN_REPAIR_MODEL`、`QWEN_BASE_URL` 覆盖。 | 参考新加坡 International `qwen3.7-flash`，每百万输入／输出 Token 为 ≤32K US$0.030／0.130、32K–256K US$0.100／0.400、256K–1M US$0.200／0.800。按每次请求输入落入的档位计整个请求。原价按量，模型免费额度适用性及有效期以工作区余额为准。 [Model Studio 官方价目](https://www.alibabacloud.com/help/en/model-studio/model-pricing) · [官方模型能力](https://www.alibabacloud.com/help/en/model-studio/text-generation-model) |
| 网站、API、Functions、Cron · 运营者 | Next.js 与 Auth.js 本身无托管订阅。费用示例选 Vercel Pro、1 个部署席位、新加坡 `sin1`、Fluid 2 GB。清理由定时请求触发 Next.js API。 | Pro US$20/月，含 US$20 适用用量抵扣。新加坡 Active CPU US$0.16/小时，Provisioned Memory US$0.0133/GB·小时，Pro 函数 US$0.60/百万次。等待 Qwen 时内存仍计费，请求失败也计调用；Cron 消耗函数额度。Hobby 面向个人非商业用途，不能替代已选 Pro 假设。 [Pro 价格](https://vercel.com/docs/plans/pro-plan) · [Fluid](https://vercel.com/docs/functions/usage-and-pricing) · [新加坡单价](https://vercel.com/docs/pricing/regional-pricing/sin1) · [Cron](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) |
| CDN、Origin Transfer、WAF · 运营者 | 静态页面和 API 经过托管边缘。图片上传与浏览器取原图直连 Supabase。Flat Rate CDN 为新 Pro 团队当前默认，本文按此计。 | 含 100 万 CDN 请求、1 TB，另付 US$20／100／300 对应 1000 万／5000 万／1.5 亿请求及 50 TB。超量 spike protection 受公平使用条款约束。Fast Origin Transfer US$0.27/GB，WAF 允许请求 US$0.65/百万次；本文按单价足额计入后再统一应用适用抵扣。切换用量档时按项目实际计划重算。 [Flat Rate CDN](https://vercel.com/changelog/flat-rate-cdn-is-now-ga-for-pro-teams) · [新加坡单价](https://vercel.com/docs/pricing/regional-pricing/sin1) · [WAF 规则](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting) |
| Postgres、PostgREST、数据库磁盘 · 运营者 | 房屋／维修、操作、配额、文件清单存于 Supabase；读写、拒绝和清理会耗数据库 CPU 和 I/O。示例为新加坡一个 Pro 项目。 | US$25/月含 US$10 组织级计算抵扣。Micro US$0.01344/小时，Medium US$0.0822，Large US$0.1517；8 GB 磁盘包含量，超出 US$0.125/GB·月。Free 的数据库 500 MB 和共享资源须另作容量验收。金额按照分配的磁盘与实际 Compute 时数结算。 [Supabase 价格](https://supabase.com/pricing) · [Compute](https://supabase.com/docs/guides/platform/manage-your-usage/compute) · [磁盘](https://supabase.com/docs/guides/platform/manage-your-usage/disk-size) |
| Storage、下载、数据库流量 · 运营者 | 私有照片原件留在 Supabase；核验从 Storage 读文件，初提需服务器读照片，浏览器文件或报告显示另有下载。 | Pro 100 GB 文件存储、250 GB origin egress、另有 250 GB cached egress。超出为 US$0.0213/GB·月或 US$0.00002919/GB·小时、US$0.09/GB 与 US$0.03/GB。Free 的 1 GB 文件、各 5 GB egress 与本地默认的 1 GiB 站点限制单位不同。 [Supabase 价格](https://supabase.com/pricing) · [Storage GB-hours](https://supabase.com/docs/guides/platform/manage-your-usage/storage-size) · [Egress](https://supabase.com/docs/guides/platform/manage-your-usage/egress) |
| 登录、日志和部署 · 运营者 | Auth.js 用 Google OAuth 及 JWT cookie，应用未调用 Supabase Auth。生产登录、回调和错误进入托管请求量。示例保留自带运行日志，一个部署席位，无外部日志转储。 | Google OAuth 文档未列按次价格，真实账号合同须自查。额外 Vercel 席位 US$20/月，Observability Plus US$1.20/百万事件，Supabase Log Drain 公开起价 US$60/条/月且可能有量费。构建、域名、税费、监控附加项及多项目叠加费用以 `Δ` 记账。 [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [Vercel Pro](https://vercel.com/docs/plans/pro-plan) · [Supabase 价格](https://supabase.com/pricing) |
| Realtime、Supabase Auth/SMS、Email、Supabase Edge Functions、搜索、向量、Embedding、付费工具 · 不适用 | 当前主流程未接这些服务。报告打印由浏览器处理。上线若启用任何增项，需加入账单模型。 | — |

起始代码默认 `qwen3-vl-flash`。厂商公告点名该模型别名及其快照，退休日期为 2026-10-10，现行新加坡 Qwen VL 价目也已移除。本轮代码与模板默认改为参考模型 `qwen3.7-flash`，其官方能力涵盖文本、图像和 JSON 模式。检查部署中的显式覆盖，并用实际样本验收地区可用性、结构化输出和合同价。 [旧模型生命周期](https://www.alibabacloud.com/help/en/model-studio/model-depreciation) · [旧模型退休公告](https://www.alibabacloud.com/en/notice/model_studio_notice_on_the_postponed_retirement_of_selected_legacy_models_7d0) · [结构化输出](https://www.alibabacloud.com/help/en/model-studio/qwen-structured-output)

图像计入输入 Token；Qwen3.7 系列的参考换算为 32×32 像素约一 Token，实际受图像缩放与服务端预处理影响。表格输入已经含视觉 Token，推理若在 output usage 中则直接用总输出，无独立叠加。未估折扣、缓存命中或 Batch。官方价目中的免费额度总说明与部分模型表格并不一致，部署表格按确认免费量为零的保守原价。实际应按可核对的抵扣额计算 `实付模型费用 = 原价 − 账单确认的有效抵扣`，有足够可用额度并启用 Free Quota Only 时可为零。Free Quota Only 到额会降低服务量，不能照搬表中成功量。 [视觉 Token](https://www.alibabacloud.com/help/en/model-studio/vision) · [免费额度和到额停用](https://www.alibabacloud.com/help/en/model-studio/model-usage-statistics)

## 情景与公式

DAU 为每天同一批独立账号，各场景稳定持续 30 天，月独立用户按 DAU 取值。忙时均匀分布在每天 8 小时。表中按初始无历史额度消耗计算。日额度以 UTC 重置，整轮累计不会自动按月归零。数值是场景假设和估算值，非线上监控结果。照片耗尽后按用户允许继续文字流程的假设计模型服务量。

| 每日每账号假设 | Normal | Heavy | Abuse/Failure |
| --- | ---: | ---: | ---: |
| 新维修尝试数 `t` | 0.6 | 4 | 12 |
| 需要澄清的比例 `f` | 30% | 50% | 70% |
| 平均额外有效阶段机会 `r` | 0.05 | 0.20 | 0.30 |
| 每任务调用需求 `c = 2+f+r` | 2.35 | 2.70 | 3.00 |
| 允许执行的一组任务完成率 `p` | 95% | 80% | 10% |
| 每维修拟上传照片／每张平均 MiB | 0.8／1 | 1.6／3 | 2／5 |
| 每张入库后读原件次数（核验 + 浏览） | 1 + 1.6 | 1.4 + 3 | 2.5 + 7 |
| Functions／CDN 请求数（另加定时任务） | 12／40 | 55／150 | 220／400 |
| 页面 CDN 传输 MB／平均 Function Origin KiB | 0.5／8 | 2／16 | 15／20 |
| 每次 Function 基础 CPU／持续时间，秒 | 0.015／0.08 | 0.025／0.16 | 0.035／0.45 |
| 每次模型已预留额外 CPU／持续时间，秒 | 0.20／6 | 0.35／12 | 0.60／25 |
| 每次文件验证额外 CPU／持续时间，秒 | 0.12／0.35 | 0.30／1.20 | 0.60／3.75 |
| 有 DB 流量的 Function 比例／每次响应 KiB | 45%／16 | 65%／32 | 50%／12 |
| 活跃记录每项逻辑 KiB | 18 | 32 | 16 |

额外机会按新的有效输入版本或新的维修入口估算，受同维修最多 3 次、同维修最多 1 次澄清等限制。旧操作的状态请求即使重复到达也不应新增调用。失败、用户放弃、过期、未知及抢占流量均体现在完成率，等价缺失比例为 5%、20%、90%。重试已计入调用需求。完全不合规的重复、匿名或超长请求只进入站点流量预算，供应商故障持续时实际成功量可降为零。

| 供应商每次估计输入／输出 Token | Normal | Heavy | Abuse/Failure |
| --- | ---: | ---: | ---: |
| 提取（含图像） | 2,100／500 | 4,200／950 | 7,000／1,200 |
| 澄清 | 1,800／500 | 3,200／800 | 5,500／1,200 |
| 确认后最终分析 | 2,100／750 | 3,200／1,050 | 6,000／1,200 |
| 加权每次原价（USD） | 0.000141 | 0.000234 | 0.000346 |

使用 `(1+r, f, 1)` 权重折算阶段均值，额外机会按提取计，模型示例假设三阶段均使用参考模型。若最终阶段单独指定模型，按该阶段独立计算输入与输出费用，再按权重相加。输入／输出的假设区间为 Normal 1,000–3,000／250–950，Heavy 2,200–6,000／550–1,200，Abuse/Failure 3,500–9,000／900–1,200。若 500 次均落在相同场景区间，其原价约为 US$0.03–0.11、0.07–0.17、0.11–0.21。这些是估计区间。输出受代码最高 1,200 Token、HTTP 30 秒超时和返回字节上限约束。读图及排队会增加完整处理时间。含追问与用户确认的总耗时仍待实测，表中的 6–25 秒用于估算单次模型请求计费。

```text
日调用需求 R = DAU × t × c
日可执行 Aday = min(站点日上限, DAU × min(t × c, 账号日上限))
30 日可预留 A = min(整轮剩余, 30 × Aday)
30 日拒绝或无法发起 = 30 × R − A
预计成功维修 S ≈ (A / c) × p
若达到站点日上限，活跃窗口内耗尽时间 ≈ 8 小时 × 站点日上限 / R
若达到整轮上限，天数 ≈ ceil(整轮剩余 / Aday)，最后一日仅按剩余预留速度计时
月 Qwen 原价估计 = A × (加权输入 × 0.030 + 加权输出 × 0.130) / 1,000,000
```

预计成功量按允许额度能均衡流向各阶段估算，跨日重试、只完成首阶段、取消或某个账号过热会降低成功量。所有预留按潜在派发计价。数据库分别保留预约、应用即将派发的时间、已观察到的 HTTP 状态和用量，以及结构校验结果。记录了发起派发仍可能发生发送前进程崩溃或网络中断。维修完成看操作与保存状态，入账金额对供应商账单。每账号并发 1、每分钟最多 3 个新模型操作和供应商区域速率未折算为吞吐保证。Abuse/Failure 的账号日上限在现有设置通常于活跃窗口约 2 小时 40 分到达，扩大场景约 5 小时 20 分。若站点或累计上限先触发，账号可能永远未到日上限。 [AI 派发与状态限频迁移](../supabase/migrations/202611290009_ai_dispatch_and_rate_limit.sql)

托管与存储估算按以下可复算口径。这里 GB 用十进制，应用容量阈值使用 MiB/GiB 二进制单位。

- **文件供给。** 最多两张照片，每张不超过 5 MiB。按 7 天有效清理与每张 5 MiB 预留约 2 小时 10 分折算日可留存照片 `P = min(DAU × t × 照片数, DAU × 账号 MiB 上限 /(7×文件MiB+5×2.167/24), 站点 MiB 上限 / 同一分母)`。估计稳态占用 `7 × P × 文件大小`。读取数包括 `30 × P × (校验次数+浏览次数)` 和 `A × (1+r)/c × P/(DAU×t)` 次提取原图读取。保守按全部未缓存 GB 加 PostgREST 响应 GB 计 origin egress。只读链接刷新、新的读 token 或重复打开都可能产生额外下载。
- **频率与固定费。** `F = 30×DAU×函数请求假设 + 30×max(1, ceil(max(DAU×t,P)/50))`，将每轮清理独立计函数请求。每日一轮只覆盖至多 50 个相关候选，模型高档假设及时安排足够批次。单一每分钟 Cron 一天只有 1,440 个触发时点，较重情景需要另行验证清理执行能力。函数 CPU 加基础、模型及验证，内存按 2 GB × 这些执行时长，没有假定实例执行重叠折扣。分配预留的调用、拒绝、轮询和签名请求持续产生成本。
- **Vercel。** `US$20 + 容量覆盖所需的 CDN 档 + max(0, CPU×0.16 + GB小时×0.0133 + F×(0.60+0.65)/1e6 + FOT_GB×0.27 − US$20)`。用量假设全部 `F` 落在 IP 规则的允许计数内；实际按平台规则覆盖和各区域核账。CDN 费用按可覆盖档次，团队其他应用共同占用额度时重新估计。
- **Supabase。** `US$25 + max(0,720×计算小时价−10) + 0.125×max(0,分配磁盘GB−8) + 0.09×max(0,冷出流量GB−250) + 0.03×max(0,热出流量GB−250) + 0.0213×max(0,平均存储GB−100)`。估计磁盘 GB 取 `ceil(0.15 + 2×(7×日维修数×记录KiB + 30×日维修数×墓碑1KiB + A×台账0.5KiB)×1024/1e9)`。以 2 倍系数估算索引和膨胀，未读取生产历史磁盘。历史墓碑与累计调用台账继续增长的用量单列。按官方 GB·小时细则计账时，100 GB 储存包含量为 74,400 GB·小时，30 天近似可能有约 3% 的差异。
- **总账与单位成本。** 表格数字为 `Qwen 原价 + Vercel + Supabase`，真实月费再加未选项 `Δ = 税费、域名、额外席位/项目、构建或监控、调度增项、出入流量的合同差异及其他实际增量 − 已核实额外抵扣`。表中每用户为合计 ÷ DAU，每成功维修为合计 ÷ S；真实付费 0 无法从缺失数据推出，成功为 0 时单位成功成本无定义。

## 现有 Beta 额度

模型默认为 12 次／账号／日、120 次／站点／日和整轮 500 次，账号并发 1，短时 3 次／分钟。应用和数据库共同执行整轮 500 次的硬上限，环境变量可将其调低。文件采用 50 MiB／账号、1 GiB／站点及默认 7 天。数据库示例 Micro。大流量行用于看拒绝请求及下载压力，仍只允许相应的模型预约量。时间从每日活跃开始计，分钟向上舍入。“—”代表日站点额度在该日速率不耗尽。

| DAU | 场景 | 需求 / 可预留 / 拦截 | 成功维修 | 站点日耗尽 | 整轮耗尽 | Qwen | Vercel | Supabase | 合计 | 每用户 | 每成功维修 |
| ---: | --- | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Normal | 42.3 / 42.3 / 0 | 17.1 | — | >30d | 0.0060 | 20.00 | 25.00 | 45.01 | 45.01 | 2.63 |
| 1 | Heavy | 324 / 324 / 0 | 96 | — | >30d | 0.08 | 20.00 | 25.00 | 45.08 | 45.08 | 0.47 |
| 1 | Abuse/Failure | 1,080 / 360 / 720 | 12 | — | >30d | 0.12 | 20.00 | 25.00 | 45.12 | 45.12 | 3.76 |
| 10 | Normal | 423 / 423 / 0 | 171 | — | >30d | 0.06 | 20.00 | 25.00 | 45.06 | 4.51 | 0.26 |
| 10 | Heavy | 3,240 / 500 / 2,740 | 148.1 | — | D5+5h03 | 0.12 | 20.00 | 25.00 | 45.12 | 4.51 | 0.30 |
| 10 | Abuse/Failure | 10,800 / 500 / 10,300 | 16.7 | 2h40 | D5+27m | 0.17 | 20.00 | 25.00 | 45.17 | 4.52 | 2.71 |
| 100 | Normal | 4,230 / 500 / 3,730 | 202.1 | 6h49 | D5+1h09 | 0.07 | 20.00 | 25.00 | 45.07 | 0.45 | 0.22 |
| 100 | Heavy | 32,400 / 500 / 31,900 | 148.1 | 54m | D5+9m | 0.12 | 20.00 | 25.00 | 45.12 | 0.45 | 0.30 |
| 100 | Abuse/Failure | 108,000 / 500 / 107,500 | 16.7 | 16m | D5+3m | 0.17 | 40.00 | 25.00 | 65.17 | 0.65 | 3.91 |
| 1,000 | Normal | 42,300 / 500 / 41,800 | 202.1 | 41m | D5+7m | 0.07 | 40.00 | 25.00 | 65.07 | 0.07 | 0.32 |
| 1,000 | Heavy | 324,000 / 500 / 323,500 | 148.1 | 6m | D5+1m | 0.12 | 40.00 | 25.00 | 65.12 | 0.07 | 0.44 |
| 1,000 | Abuse/Failure | 1,080,000 / 500 / 1,079,500 | 16.7 | 2m | D5+1m | 0.17 | 177.26 | 25.00 | 202.44 | 0.20 | 12.15 |
| 10,000 | Normal | 423,000 / 500 / 422,500 | 202.1 | 5m | D5+1m | 0.07 | 120.00 | 25.00 | 145.07 | 0.01 | 0.72 |
| 10,000 | Heavy | 3,240,000 / 500 / 3,239,500 | 148.1 | 1m | D5+1m | 0.12 | 231.74 | 37.58 | 269.44 | 0.03 | 1.82 |
| 10,000 | Abuse/Failure | 10,800,000 / 500 / 10,799,500 | 16.7 | 1m | D5+1m | 0.17 | 1,070.63 | 46.42 | 1,117.23 | 0.11 | 67.03 |

## 扩大额度后的对照

仅用于预算比较。该方案要求更新应用和数据库上限。假设每账号 24 次／日、站点 200,000 次／日、整轮 6,000,000 次，保持每维修、并发、短时、输出、留存和两张照片限制，文件容量调整为 512 MiB／账号与 2 TiB／站点。数据库选 1–100 DAU Micro、1,000 DAU Medium、10,000 DAU Large 作计算成本假设。高档依赖供应商 QPM/TPM、足够清理批次、托管并发和数据库 I/O 验收。当前按全站锁序列化和累计计数的查询随台账变大，需单独测量基础设施容量。估计按按量服务可继续处理，供应商或平台的实际停用会降低处理量和对应变动费。

| DAU | 场景 | 需求 / 可预留 / 拦截 | 成功维修 | 站点日耗尽 | 整轮耗尽 | Qwen | Vercel | Supabase | 合计 | 每用户 | 每成功维修 |
| ---: | --- | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Normal | 42.3 / 42.3 / 0 | 17.1 | — | >30d | 0.0060 | 20.00 | 25.00 | 45.01 | 45.01 | 2.63 |
| 1 | Heavy | 324 / 324 / 0 | 96 | — | >30d | 0.08 | 20.00 | 25.00 | 45.08 | 45.08 | 0.47 |
| 1 | Abuse/Failure | 1,080 / 720 / 360 | 24 | — | >30d | 0.25 | 20.00 | 25.00 | 45.25 | 45.25 | 1.89 |
| 10 | Normal | 423 / 423 / 0 | 171 | — | >30d | 0.06 | 20.00 | 25.00 | 45.06 | 4.51 | 0.26 |
| 10 | Heavy | 3,240 / 3,240 / 0 | 960 | — | >30d | 0.76 | 20.00 | 25.00 | 45.76 | 4.58 | 0.05 |
| 10 | Abuse/Failure | 10,800 / 7,200 / 3,600 | 240 | — | >30d | 2.49 | 20.00 | 25.00 | 47.49 | 4.75 | 0.20 |
| 100 | Normal | 4,230 / 4,230 / 0 | 1,710 | — | >30d | 0.60 | 20.00 | 25.00 | 45.60 | 0.46 | 0.03 |
| 100 | Heavy | 32,400 / 32,400 / 0 | 9,600 | — | >30d | 7.58 | 20.00 | 33.26 | 60.84 | 0.61 | 0.0063 |
| 100 | Abuse/Failure | 108,000 / 72,000 / 36,000 | 2,400 | — | >30d | 24.88 | 48.82 | 214.80 | 288.50 | 2.88 | 0.12 |
| 1,000 | Normal | 42,300 / 42,300 / 0 | 17,100 | — | >30d | 5.95 | 40.00 | 74.18 | 120.13 | 0.12 | 0.0070 |
| 1,000 | Heavy | 324,000 / 324,000 / 0 | 96,000 | — | >30d | 75.83 | 72.91 | 360.13 | 508.87 | 0.51 | 0.0053 |
| 1,000 | Abuse/Failure | 1,080,000 / 720,000 / 360,000 | 24,000 | — | >30d | 248.76 | 388.16 | 2,183.88 | 2,820.80 | 2.82 | 0.12 |
| 10,000 | Normal | 423,000 / 423,000 / 0 | 171,000 | — | >30d | 59.51 | 140.66 | 153.72 | 353.89 | 0.04 | 0.0021 |
| 10,000 | Heavy | 3,240,000 / 3,240,000 / 0 | 960,000 | — | >30d | 758.28 | 629.12 | 3,207.50 | 4,594.89 | 0.46 | 0.0048 |
| 10,000 | Abuse/Failure | 10,800,000 / 6,000,000 / 4,800,000 | 200,000 | 4h27 | D30+4h27 | 2,073.00 | 2,579.99 | 8,746.66 | 13,399.64 | 1.34 | 0.07 |

## 情景敏感性和优先顺序

| 资源样例 | 月 Functions | 月 CDN 请求 | CPU 小时／内存 GB·小时 | 文件稳态 GB | 月照片 origin GB | 月 DB 出流量 GB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 现有 100 DAU Normal | 36,060 | 120,000 | 0.23／3.55 | 0.35 | 4.1 | 0.27 |
| 现有 10,000 DAU Abuse/Failure | 66,072,000 | 120,000,000 | 643／16,529 | 1.06 | 43 | 406 |
| 扩大 10,000 DAU Heavy | 16,538,400 | 45,000,000 | 654／24,862 | 1,409 | 33,823 | 352 |
| 扩大 10,000 DAU Abuse/Failure | 66,072,000 | 120,000,000 | 2,382／109,094 | 2,171 | 95,112 | 406 |

- **额度衰减。** 例如开月前已经预留 400 次，模型维持原价计费结构时可再发起最多 100 次。以 100 DAU Normal 为例，整轮剩余将从约第 5 天提前到第 1 天约 5 小时 41 分用完，预计成功量从约 202 变为约 40。整轮额度在 UTC 日切换及维修数据清理后仍然累计。 [实际预留实现](../supabase/migrations/202611290009_ai_dispatch_and_rate_limit.sql)
- **费用三模块排序。** 100 DAU、现有 Normal 的占比以 Supabase US$25、Vercel US$20、Qwen US$0.07 为序。10,000 DAU、现有 Abuse/Failure 的顺序变为 Vercel US$1,070.63、Supabase US$46.42、Qwen US$0.17。10,000 DAU、扩大 Heavy 变为 Supabase US$3,207.50、Qwen US$758.28、Vercel US$629.12。扩大 Heavy 模拟中约 33.8 TB 照片 origin egress，决定了大部分 Supabase 差额。实际账单排序须用三个控制台核验。
- **图片比模型短文本贵的情景。** 2,000 张 3 MiB 照片各增加一次未缓存下载约增加 6.29 GB。超过包含量后约增加 US$0.57 Supabase egress。若下载改为有效缓存且两类都已超额，同样 6.29 GB 的边际费用约为 US$0.19。私密证据首先遵守可撤销性与 TTL，不能以放长缓存绕过交付要求。 [Supabase Egress](https://supabase.com/docs/guides/platform/manage-your-usage/egress) · [Smart CDN 与签名缓存](https://supabase.com/docs/guides/storage/cdn/smart-cdn)
- **模型选择和 Token。** 每次 1,000 输入、1,000 输出的新增 500 次，参考新加坡模型原价 US$0.08。相同单位用 `qwen3.6-flash` 的 ≤256K 档是 US$0.88；两价来自同一个官方目录。实际替换阶段、命中档位或引入输出思考时重新核价，优先采集提取、澄清、最终的 p50/p95 Token 和完成率。 [Model Studio 官方价目](https://www.alibabacloud.com/help/en/model-studio/model-pricing)
- **校验、签名及轮询。** 先按原图读取、账号 hydration、轮询、失败重试和异常日志对账。阶段幂等、限制验证尝试、压缩图像和有界清理直接降低高频成本。状态重取和回放默认每账号每分钟 30 次，浏览器签名默认每账号每分钟 60 次。已签发的 bearer 链接在有效期内可重复下载，故表内 egress 只代表明示的读取假设。持续高请求量时先检查无效状态查询和数据分页，再决定是否提高计算档位。 [上传和读图实现](../src/server/storage/evidence.ts) · [AI 配置](../src/server/ai/config.ts)

## 上线前的费用控制

1. 使用隔离的 Qwen API key 或 workspace，记录生效模型、endpoint 地区、PAYG 与免费额度。设置 Model Studio 金额告警和支持的 **Stop Service When Budget Reached**。免费额度策略只在实际有余额的模型上启用。厂商明确停止存在延迟，延迟内费用可继续计入。通知只是信号；对账时分别看 workspace usage、账单与应用操作状态。 [Model Studio 预算](https://www.alibabacloud.com/help/en/model-studio/budget-management) · [Model Studio 账单](https://www.alibabacloud.com/help/en/model-studio/bill-query-and-cost-management)
2. 选定真实 Vercel 或替代托管的套餐、目标地区与 CDN 档。明确可用的 IP 限频规则、适用 Pro/Enterprise 费用暂停和告警、成员权限及日志保留。用 staging 验证限制与紧急切换，确认暂停范围与应用实时接受输入的时间差。 [Spend Management](https://vercel.com/docs/spend-management) · [WAF 限频](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting)
3. 选 Supabase 套餐与留存计划。Pro Spend Cap 覆盖磁盘、Storage、egress 等指定用量；计算和显式增购项目单独计费。打开文件、数据库、热／冷流量和清理积压监测。将站点字节配额设在实际套餐余额之下。与云端验证实际保留窗口、签名撤销、缓存和旧上传 token。 [Supabase Spend Cap](https://supabase.com/docs/guides/platform/cost-control) · [发布步骤](BETA_RELEASE_CHECKLIST.md)
4. 保留 500 次累计计数及两个独立应用暂停开关。异常先关闭新模型预留和新上传授权，保留清理。已发出或结果 unknown 的请求继续占保守额度；供应商已接收的调用可能计费。已签发的上传 token 可用到独立有效期，旧读链接和本地副本也需单独收尾。上线验收用本地 mock、直接读云端配置和少量已明确授权的真实样本；等实际余额、预算方式、用量写回和日志均验收后再考虑提高额度。 [发布步骤](BETA_RELEASE_CHECKLIST.md)
