# RenoAI 公开 Beta 综合审查

审查日期为 2026-11-29。执行模式为 `AUDIT_AND_FIX`，目标是允许 Google 自助登录并按额度使用的小规模公开 Beta。旧审查基线为 `bfb9ca3bce65f12b7cb20fadc9a323cb31dfe1eb`，本轮从工作树干净的 `1b01590a421a20115416aa23647b1dd261d6c158` 开始，分支为 `codex/integrated-beta-audit`。本地交付包括代码、迁移、配置、回归和文档。真实模型测试预算为零。

上一轮已关闭匿名私有表与对象访问，建立了账号映射、CAS 同步、分析操作和原子额度。本轮复核后保留这些边界，重点处理旧回执与跨设备删除、历史账号关联、重复状态查询、证据链接签发及危险判断与价格数量的边缘情况。现有功能和费用受部署设置影响，发布判断见下文。

## 架构与信任边界

```mermaid
flowchart LR
  B[浏览器与账号缓存] -->|登录和回调| G[Google OAuth]
  G -->|OAuth 回调与账户身份| A[Next.js 与 Auth.js]
  A -->|Auth.js 会话 Cookie| B
  B -->|会话和当前账号 scope| A
  A -->|服务端 owner 约束与私有 RPC| D[(Supabase Postgres)]
  A -->|对象归属核验与签名| S[(私有 Storage)]
  B -->|签名上传与读取能力| S
  A -->|原子额度之后发送当前 brief 或缩小的照片| Q[Qwen]
  A -->|确定性目录匹配| P[版本化 SGD 维修价目录]
  A -->|报告回填与保存| B
  C[托管调度器] -->|清理 Bearer 凭证| A
```

`src/app` 提供页面和 Route Handler，`src/features` 保存客户端工作流与账号隔离缓存，`src/schemas` 同时约束入库和模型输出。OAuth、owner、service role、Qwen API key 和清理凭证的信任边界位于服务器。服务端密钥绕过 RLS，应用查询和 RPC 仍需限制 owner。浏览器可见的 Supabase publishable key 可读取当前公开价格视图。私人对象的上传与读取另需相应签名，在有效期内仍是持有者凭证。

Postgres 优先于浏览器草稿决定已同步记录和删除状态，也是所有 Live 操作的共享额度与阶段协调点。Postgres 不可用时停止新 Live 操作。Qwen 不可用时保存故障或未知状态，Demo 保持确定性。Storage 失败时附件可能暂时不可读，预约和清理状态仍在库中。公网请求、发起运算、Postgres、Storage 和其流量、托管调度、日志均有成本路径。RAG、向量索引、MCP、函数工具调用、支付、邮件或短信发送及独立消息队列不适用。 [代码与数据生命周期](architecture.md) · [成本模型](BETA_COST_MODEL.md)

### 数据和公开仓库范围

- 浏览器缓存、云表和对象可保存房屋信息、维修描述、追问、确认后的 brief、报告以及用户选择上传的照片。Google 处理登录并提供账户 subject、已验证邮箱状态及资料显示字段。可选语音输入调用浏览器识别服务，实际音频处理地点由浏览器决定。
- 应用仅将维修描述、住宅类型、缩小的合格照片或已确认 brief 的必要字段发给模型。照片原件在 Storage。模型返回数据经 schema 校验并由 React 作为内容渲染。确定性估价目录与模型输出分开。用户文字或模型内容无法获得工具执行权限。
- 应用错误日志包含操作类别和少量故障元数据。AI 记录阶段、时间、状态和供应商实际返回的 token。云业务数据默认最后更新七天后具备清理资格，累计额度账本和最小删除记录独立保留。部署前核查平台访问日志保留期限，以及 Google、Qwen 和 CDN 的相应数据条款。
- 起始版本共 162 个跟踪文件。审查源代码、项目配置和路由，复核锁定依赖、历史迁移、测试和定价数据，对 14 个公开资产做引用检查。仓库未提供 `DESIGN.md`。定向密钥扫描覆盖本地可达 Git blobs、跟踪文件、已生成浏览器和服务端构建（含可用 source map）及可访问本地日志，跳过构建缓存、第三方依赖目录和未获取的远端引用。历史命中为配置占位符，先前忽略的开发构建中另有隔离 Supabase 夹具 token。扫描没有确认真实凭证泄漏，不代表覆盖未知格式、不可达历史或托管日志。

## API 与直接数据入口

私有应用 API 按会话和浏览器当前 scope 验证。Auth.js OAuth 和运维清理按各自凭证处理。表中 KB 为 KiB。

| 入口 | 身份、输入与归属 | 费用、失败与验收 |
| --- | --- | --- |
| `GET/POST /api/auth/[...nextauth]`、登录/退出 Server Action | Google OAuth、Auth.js 回调状态与签名会话，回跳限同站路径。HTTPS 上检查 Secure/HttpOnly 等属性。由托管入口限制请求和滥用。 | HTTP、CPU 与 Google 登录依赖。离线只验证本地签名会话、过期和登录入口。真实 Google 回调与生产 Cookie 待验收。 |
| `HEAD /api/data` | 验证会话与 scope。无请求体，不查询数据库。 | HTTP/会话解密。账号切换返回受控错误。 |
| `GET /api/data` | 仅查询该 owner 的房屋和维修。运行时 schema 隔离损坏数据。 | DB 与流量，完整快照才可删除缓存缺失项。空缓存和 A/B 实测。 |
| `POST`、`DELETE /api/data` | owner、对象 ID、属性关系、CAS、操作 UUID。分别在 128 KiB、4 KiB 内解析。 | DB 更新与同步队列。冲突与失败可见，旧记录不重建。Node 和真实 PostgreSQL。 |
| `POST /api/uploads` | ACL 后核验私有草稿和文件声明。JSON 上限 4 KiB，事务预留数量、账号和站点字节，随机路径，仅签发限时上传凭证。 | DB、签名、Storage 预留。暂停或超额拒绝。真实 Supabase 验证。 |
| `PUT`、`PATCH`、`DELETE /api/uploads` | 4 KiB JSON 前置约束。完成核验实际格式、大小、像素和预约；签读检查 owner、请求路径与限频；取消最多两个已知路径。 | Storage 读取与解码、签名/传输、清理。失败保留记录。真实 Supabase、Chromium、文件和失败回归。 |
| `POST /api/problem-brief`、`/api/clarify`、`/api/confirm`、`/api/analyse` | 65,536 字节前置上限及字段/数组 schema。Live 读取已保存的 owner/阶段/revision，确认绑定 brief。状态重取与新模型操作分别限频。 | 可能产生 DB、图片处理与 Qwen 输入/输出费用。确认与复用无新付费调用。额度、并发、未知状态与迟到写入通过 SQL/模拟服务验证。 |
| `GET`、`POST /api/internal/cleanup` | 独立 Bearer 凭证，固定 50 条工作批次。使用仅服务端私有 RPC。 | 调度、DB 和 Storage 删除。失败保留待清理条目。谁可调用及实际托管调度需在所选平台复核。 |
| Supabase PostgREST、RPC | 私有表和内部 RPC 仅服务端。公开视图仅当前已核实报价范围可读。原 owner 请求头无权提升权限。 | DB、公开目录读取流量。真实 Postgres 与 PostgREST 权限断言。 |
| Supabase Storage | 私有 bucket。只认可服务端签发的上传/读取凭证。原生上传 token 独立有效约两小时，读取签名最多十分钟。 | 文件、写入、URL 读取与 CDN 流量。实际直传、大小、MIME、过期和 A/B 测试。Hosted CDN 与既有长期链接待处理。 |

## 证据与问题状态

优先级 P0–P3 表示本项目发布优先级。`CONFIRMED_CODE` 表示可从本次代码确认，`REPRODUCED_LOCAL` 表示本地实测，`VERIFIED_ISOLATED` 表示实际隔离服务实测，`UNVERIFIED` 表示未验证。表中发布阻塞针对小规模公开 Beta，托管验证单独列出。

触发可能性按代码流程判断。R03、R04、R06、R09–R11、R14、R18 和 N05 可在常规用户流程出现，R05、R07、R08、R12、N01、N03、N07、N08 需要并发、多标签、失效或故障条件。R01、R02、R13、R15、R16、R17、N02、N04、N06 的影响取决于历史配置、产品输入或发布流程。这些判断未用作生产发生率统计。原始高危权限的后果包括跨账号数据访问，普通流程错误主要影响记录可靠性、用户判断和操作成本。

| ID 与优先级 | 原因、触发和影响 | 本次状态与证据 |
| --- | --- | --- |
| R01 · P0 · 私人数据权限 | 基线以原始 owner header 作为凭证。公开角色触达数据库或对象会暴露私人记录。 | 进入本轮时已解决。owner 从服务器会话确定，私有 grants/RPC 和 bucket 规则保持关闭。隔离 SQL、真实 PostgREST、Storage 和 A/B 浏览器通过。低改动。若托管授予宽松策略则阻塞发布。 [`account.ts`](../src/server/account.ts#L44) · [004](../supabase/migrations/202608290004_renoai_private_evidence.sql) |
| R02 · P1 · 依赖和解析边界 | 旧版本组件有官方公告，超大请求若先解析会消耗内存与 CPU。 | 当前 Next 16.4.6、Sharp 0.35.6、source-map-js 1.2.4、Zod 4.6.7 锁定与 npm 公告复核通过。维持解析前上限，另固定 CI 引用与凭证策略。低改动。部署版本偏移或命中未处理公告时阻塞。 [`bounded-body.ts`](../src/server/http/bounded-body.ts) · [CI](../.github/workflows/checks.yml) |
| R03 · P1 · 危险判断和来源 | 普通维修词、追加回答或不完整模型结果可能掩盖电气风险。 | 本轮补边缘危险判断和不可信输出验证，并记录规则对 Live 结果的贡献。Demo 与 Live 模拟回归覆盖，真实质量 `UNVERIFIED`。中等改动。已知危险例回归则阻塞对应功能。 [`demo.ts`](../src/server/repair/demo.ts) · [`workflow.ts`](../src/server/repair/workflow.ts) |
| R04 · P1 · 报价适用范围 | 隐蔽/结构、否定、子型、目标或数量不符可造成误导。 | 既有反例保留，本轮再约束连写数量和明确的多件信息。无法匹配拒绝。价格断言 `REPRODUCED_LOCAL`。低改动。反例失败阻塞带数值的报价。 [`matcher.ts`](../src/server/pricing/matcher.ts#L125) |
| R05 · P1 · 保存和删除 | 远端删除与旧保存回执交错可使记录在本机再次出现，短分页也可能误判为删除。 | 本轮保留删除版本信息并校验完整度。失败写入仍可重试。503、短页、迟到与跨标签回归。中等改动。数据丢失或回滚阻塞。 [`store.ts`](../src/features/account-data/store.ts#L108) · [`repository.ts`](../src/server/account-data/repository.ts#L71) |
| R06 · P1 · 房屋关系 | 当前房屋选择不能改变旧维修的既定归属。 | 既有 `property_id` 关联、删除约束与缺房屋提示保留，编辑使用打开时版本。隔离数据库和浏览器回归。低改动。错绑阻塞。 [005](../supabase/migrations/202608290005_renoai_record_sync.sql) |
| R07 · P0 · 账号交换 | 旧标签页在新 cookie 下继续操作可能跨账号或消耗他人额度。旧 Auth.js 响应也可在登录切换后刷新旧 Cookie。 | 统一 scope 校验保持，焦点用轻量 HEAD 并补查被并发吞掉的事件。应用授权与会话读取只验证身份，阻止迟到响应恢复旧登录。成功登录和显式退出仍由 Auth.js 管理。中等改动。跨账号触达阻塞。 [`account.ts`](../src/server/account.ts#L44) · [`data/route.ts`](../src/app/api/data/route.ts) · [`proxy.ts`](../src/proxy.ts#L16) |
| R08 · P1 · 分析阶段与幂等 | 重放或晚到结果会重复消耗额度、覆盖新版本或复活删除。 | 既有阶段、操作和 CAS 保留。本轮增加派发前检查与状态重取限频。隔离 SQL 和 HTTP 验证。中等改动。重放引起新派发阻塞。 [009](../supabase/migrations/202611290009_ai_dispatch_and_rate_limit.sql) |
| R09 · P1 · 云端深链接 | 新设备无缓存时可能误报不存在或重复建立房屋。 | 保留统一 hydration，本轮缩短会话复核路径。四个深链接用空缓存和真实本地 API 验证。低改动。已有记录无法恢复阻塞核心流程。 [`context.tsx`](../src/features/account-data/context.tsx#L75) |
| R10 · P1 · 编辑取消 | 草稿残留可使用户确认从未保存的内容。 | 进入本轮时已解决，保留确认过程，Cancel 与 Save 两支均验证。低改动。版本不符阻塞。 [`ReviewBrief.tsx`](../src/features/repair/brief/ReviewBrief.tsx) |
| R11 · P1 · 报告附件与建议 | 截断建议或不安全导出会失去安全信息或暴露照片能力。 | 维持两种报告全文、两图和打印安全。历史视频保留元数据，新视频关闭。本轮减少不必要签读。Chromium PDF 实测。低改动。裁切或签名进入导出阻塞。 [`EvidencePhoto.tsx`](../src/features/repair/evidence/EvidencePhoto.tsx) |
| R12 · P0 · 文件许可及清理 | 持有长期签名、超量上传或清理丢失预约会造成暴露和成本。 | 保留两张/5 MiB、原子预约、短签名与失败清理，本轮新增签读窗口。真实隔离服务通过。中等改动。托管旧长期 URL、CDN 和调度待处理，影响生产数据时阻塞。 [`evidence.ts`](../src/server/storage/evidence.ts#L61) · [008](../supabase/migrations/202611290008_media_link_rate_limit.sql) |
| R13 · P0 · 永久账号映射 | 旧 owner 随 AUTH_SECRET，非 Gmail 的已验证地址可能被重新分配给另一 subject。 | 稳定映射保留。本轮限制首次自动认领，既有绑定不改，受管理邮箱独立核验。函数单测和隔离历史升级测试。中等改动。有旧生产记录时先验绑定。 [`account.ts`](../src/server/account.ts) · [`legacy-google-email.ts`](../src/lib/legacy-google-email.ts) |
| R14 · P1 · 校验和确认 | 漏校验阶段、关联或输出可能损坏记录，确认字段可能误代表用户提交。 | 共享 schema、迁移和版本化确认保留。本轮拒绝空模型字段并强化历史确认处理。SQL、Node 与浏览器。低改动。版本绕过阻塞。 [`repair-request.schema.ts`](../src/schemas/repair-request.schema.ts) · [`repair-result.schema.ts`](../src/schemas/repair-result.schema.ts) |
| R15 · P1 · 目录版本和来源 | Demo-only 值可以绕开只关注 Live SQL 的版本检查。 | 本轮加入完整目录一致性检查，范围无证据时仍不估价。历史 51 条留档。版本退役和价格校验。低改动。重新启用无来源价格阻塞。 [`validate-pricing.mjs`](../scripts/validate-pricing.mjs) |
| R16 · P1 · 有效验收 | 仅输出价格差异、仅假造权限或未验证成本边界会产生假绿。 | 保留价格非零失败门，新加版本、签读、重放与迟到失败回归，执行真实隔离数据库。中等改动。关键失败阻塞。 [测试运行](BETA_RELEASE_CHECKLIST.md) |
| R17 · P2 · 环境与许可 | 凭证进入代码、可变 CI 依赖和授权不清影响公开。 | 环境 ignore 与 private 包设置保留，Actions 锁到官方提交，checkout 凭证不持久化。无自动许可变更。低改动。授权或泄漏确认阻塞公开仓库。 [环境模板](../.env.example) · [CI](../.github/workflows/checks.yml) |
| R18 · P1 · 页面说明和可访问 | 短屏、焦点和遗漏浏览器语音供应商可能影响知情使用。 | 保持既有布局并补语音开始前披露。Chromium 350 px 高度、键盘、A4/Letter 通过。真机和正式隐私页面 `UNVERIFIED`。低改动。生产告知缺失阻塞。 [`RepairComposer.tsx`](../src/features/repair/input/RepairComposer.tsx) |

### 补充发现

| ID 与优先级 | 前提与影响 | 处理、证据与剩余事项 |
| --- | --- | --- |
| N01 · P1 · 并发写入与完整快照 | 编辑表单打开后另一个窗口写入，新提交若借用最新版本会覆盖修改。服务限页可能使命中项误被当作已删除。 | 保留打开版本，对服务返回完整度和迟到回执分别处理。测试复现相关交错。中等改动。CAS 或删除回归则阻塞。 [`store.ts`](../src/features/account-data/store.ts) · [`repository.ts`](../src/server/account-data/repository.ts) |
| N02 · P0 · 可重分配的历史邮箱 | 已验证外部或 Workspace 邮箱与原主人的 Google subject 缺少永久对应，首次自动迁移会跨账号认领历史。 | 自动关联收窄到 Google 消费者邮箱，已保存稳定映射保留。受管理的旧账号需独立核验和预演，当前无生产数据迁移。低改动。无法证明历史归属时阻塞对应账号的迁移。 [`legacy-google-email.ts`](../src/lib/legacy-google-email.ts) |
| N03 · P1 · 状态查询与模型派发 | 已有操作状态可重复查询，预约之后外部请求和账单边界原先难以查证。 | 共享分钟窗，派发前再查活动版本与 lease，分别记录预约、尝试、成功/未知和供应商返回的 token。费用以账单为准。中等改动。重复派发阻塞。 [009](../supabase/migrations/202611290009_ai_dispatch_and_rate_limit.sql) |
| N04 · P1 · 已退役默认模型 | 托管工作区若采用原默认，则使用官方已宣布退役的视觉型号。 | 默认改为 `qwen3.7-flash`，保留显式 override。合成 HTTP 验证派发、请求格式和错误边界。中等改动。真实账号的模型、区域和费用配置未验证，启用 Live 前阻塞。 [Model Studio 模型退役公告](https://www.alibabacloud.com/en/notice/model_studio_notice_on_the_postponed_retirement_of_selected_legacy_models_7d0) |
| N05 · P1 · 媒体读取放大 | 历史列表和进行中页面同时请求相同首图，闲置页反复续签。 | 减少重复签名，历史图按可见性加载，每账号共享签读上限。新签读限制不能限制旧能力凭证或已缓存字节的下载。中等改动。至少先配托管流量告警。 [`EvidencePhoto.tsx`](../src/features/repair/evidence/EvidencePhoto.tsx) · [008](../supabase/migrations/202611290008_media_link_rate_limit.sql) |
| N06 · P2 · 响应头与 CI 供应链 | 可变 tag、持久 checkout token 和没有 frame 限制会增加依赖与界面风险。 | 官方 Actions 固定 SHA，CI 跳过 lifecycle 脚本，安全响应头与 Playwright 断言通过。OAuth 域名与 WAF 在实际托管验。低改动。 [`next.config.ts`](../next.config.ts#L3) · [CI](../.github/workflows/checks.yml) |
| N07 · P0 · 已切换会话被重复刷新 | Auth.js 的包装器在业务响应上追加滚动 JWT cookie，A 的长操作可能晚于 B 登录，导致浏览器写回 A。生产构建的合成切换测试捕获了竞态。 | 业务请求只读取会话，Proxy 及会话 GET 去除滚动响应 Cookie。剩余 OAuth 和退出操作由 Auth.js 处理。补发一次并发焦点检查。中等改动，重新应用旧会话则阻塞。 [回归](../tests/browser/demo.spec.mjs) · [`repair/route-handler.ts`](../src/server/repair/route-handler.ts) |
| N08 · P1 · 会话错误日志含身份资料 | 过期 JWT 的默认错误日志带解码后的 subject、邮箱和 profile。已用合成过期登录在本地生产构建中复现。 | 预期过期不写错误日志，其余只记录 Auth.js 错误类别。隔离 HTTP 测试检查过期合成邮箱不出现在子进程日志。低改动。真实平台的访问和经由代理的日志仍待核对。 [`auth.ts`](../src/auth.ts#L35) · [HTTP 回归](../tests/integration/live-ai.mjs) |
| N09 · P1 · 带照片的窄屏发送 | 文本区失去焦点时底栏可在指针松开前恢复固定布局，遮住发送按钮。隔离 Chromium 使用两张照片复现。 | 将移动布局绑定到编辑卡片的 `focus-within`，直到焦点移出卡片。隔离两图直传恢复。低改动。真机验证仍需在暂存完成。 [`home.css`](../src/app/%28account%29/home/home.css#L24) · [云流程回归](../tests/browser/cloud.spec.mjs) |

## 评价与发布条件

| 领域 | 评价 | 依据与剩余边界 |
| --- | --- | --- |
| Security | Conditional Pass | 隔离权限、最小请求边界、安全响应头和供应链检查已做。托管会话、WAF、secret 和遗留 URL 按正式配置验收。 |
| Cost | Conditional Pass | 证据容量、Live 调用及重取有应用边界。托管 CPU、请求数、出站流量和供应商实际账单按套餐计量。 |
| Functionality | Conditional Pass | Demo 与隔离云流程可用，真实 Qwen、Google 和模型质量待验收。 |
| Database | Pass | 隔离版本验证历史升级、应用 owner/CAS、私有 grants/RPC 和累计额度。线上备份恢复有独立步骤。 |
| Performance | Conditional Pass | 降低重复签名与快照。只测本机构建和 Chrome，托管冷启动、延迟尾部和容量未测。 |
| UX | Conditional Pass | 刷新恢复、编辑取消、历史关联、窄屏和双格式打印有回归。真机系统键盘待验。 |
| Maintainability | Pass | 保留 Next/Auth.js/Supabase/Qwen，版本化迁移、目录和回归可复现。 |
| Infrastructure | Unverified | 未知托管平台、套餐、URL、恢复、备份和调度设置。 |
| Privacy | Conditional Pass | 按账号隔离与签名读取。身份、维修材料、可选语音按实际功能发送外部服务，保留期、调度和旧签名链接分别管理。正式地区和条款未验收。 |
| 公开仓库 | Conditional Pass | 历史/构建定向扫描、配置模板与 CI 可用，资产授权和许可证由作者确认。 |

| 发布目标 | 判断 | 条件 |
| --- | --- | --- |
| Local | GO | 合成资料，文字 Demo 配置自己 Google OAuth。 |
| Private Testing | CONDITIONAL GO | 独立 Supabase 和 OAuth，使用合成账户及资料。 |
| Internal Alpha | CONDITIONAL GO | 启用托管告警和清理，先跑真实 OAuth 与权限矩阵。若要启用真实模型，另获费用授权。 |
| Limited Public Beta | CONDITIONAL GO | 两账号托管验收、旧 URL 处理、隐私页面、额度、预算和清理调度就绪。 |
| Unrestricted Public Demo | NO-GO | 产品要求认证，公网滥用防控未按无约束规模设计。 |
| Production | NO-GO | 真实服务和运维恢复未验收，报价范围仍为试用范围。 |
| Public GitHub | CONDITIONAL GO | 完成作者许可与第三方资产授权决定，保留私人密钥和部署设置在仓库外。 |

## 本轮测试与剩余证据

业务代码在提交 `b30fb16` 验证，发布清单和报告随后提交。本轮在独立 Git worktree 安装，清除了应用测试继承的环境变量。Node 使用 24.22.3。只有浏览器云套件、权限和模拟 HTTP 读取临时 localhost Supabase 的夹具配置。PostgreSQL 17.6、PostgREST 14.18 和 Storage 1.98.7 使用合成账号与文件。审计命令使用允许访问 npm 注册表的网络环境。未执行生产操作、真实模型调用、压测或带计费的创建工作。

| 验收 | 运行方式与证据 |
| --- | --- |
| 静态与标准回归 | `npm ci --ignore-scripts`、`npm run lint`、`npm run build` 和 `git diff --check` 通过，TypeScript 由构建执行。`npm test` 95 通过、0 失败、0 跳过。审查时锁文件的 428 个解析项均指向 npm 官方注册表。完整和仅生产的 `npm audit` 均报告 0 项漏洞。 |
| R04/R15/T19–T21 | `node scripts/validate-pricing.mjs`、`npm run evaluate:pricing`。34 条均符合预期，含 10 次正确匹配、24 次拒绝。临时修改 Demo-only 目录且保持同版本时校验失败。未修改既有负例预期。 |
| T02–T04/T08–T10/T24–T25 | 实际隔离服务应用 001–009 和 012，运行 `supabase/tests/*.sql` 五套及 `node scripts/check-staging-supabase.mjs`。验证公开与私有权限、媒体最后一签并发、大小与路径、原始签名到期及再签。分别注入第二张文件实际格式错误和 Storage 删除 503，观察队列在失败和重试后的状态。以合成个人 Gmail 和受管理邮箱验证历史关联与密钥更换。 |
| T01/T03/T05–T07/T16–T17/T25 | `node --test tests/integration/live-ai.mjs` 1 通过、0 失败、0 跳过。5 次 HTTP Qwen 替身派发验证 30 秒超时、两个应用实例的最后一个站点名额、响应未知经重启保持、取消等待后的已有派发、两张图缩放、各类暂停与限额。UTC 日切换、派发前取消和累计保留再由 SQL 验证。 |
| T01/T03–T05/T11–T18/T22–T23 | `npm run test:browser` 的 Chromium Demo 10 通过、隔离云套件 1 通过，两套各 0 失败、0 跳过。验证两张照片直传及四个空缓存深链接。Node 与浏览器覆盖 503 保留、迟到回执、会话过期、双账号、打开表单并发、追问/审核和按可见性签读。普通及承包商报告各生成 A4 和 Letter，四份 PDF 均保留五段建议及两张照片，无照片签名链接。隔离云导航的服务日志曾记录一般性证据操作错误，套件结果和图片检查通过。上线前在实际日志中复核频率和来源。 |

真实 Google 登录/会话、真实 Qwen 能力和账单、托管 WAF、CDN 缓存及已有长期签名、平台清理调度、备份恢复演练和真机系统键盘仍未运行。GitHub Actions 的远端 job 未运行。试用前用各自授权的暂存账号补跑，用户认可之后再单独部署。 [逐项验收与命令](BETA_RELEASE_CHECKLIST.md#acceptance-matrix)

### 本机性能样本

生产构建、loopback、Chromium，390 × 520 视口，每条路由 5 个独立浏览器上下文，服务器已启动。数值为中位数，网络和 CPU 未限速。JS 与 CSS 来自已加载的 `/_next/static` 压缩响应字节。合成账号的 Home web 流程采用文字 Demo。

| 页面 | TTFB | 首次内容绘制 | DOMContentLoaded | JS / CSS |
| --- | ---: | ---: | ---: | ---: |
| 登录 | 57 ms | 228 ms | 202 ms | 176 / 9 KiB |
| Home | 46 ms | 224 ms | 135 ms | 246 / 9 KiB |

本轮优先减少实际重复签名和账户快照读取。模型替身延迟含人为故障，托管冷启动、内存峰值、并发容量和真实 Qwen 延迟均未测量。

## 部署与使用边界

保留历史迁移，按文件名顺序应用新增迁移至隔离暂存。迁移前分别备份数据库与对象，检查旧 owner、路径、额度及任务。若回退应用，选择仍兼容私有 grants 与 RPC 的版本，故障期间暂停写入并按发布清单恢复。先验真实 Google OAuth 和托管 Storage，再按另行授权的预算联调模型。由运营设置平台入口限频、预算告警或支出暂停、Cron/清理频率、日志保留和备份。 [发布验收与回退](BETA_RELEASE_CHECKLIST.md)

作者需决定托管套餐、额度、阶段参与人数、Google 发布状态、公开隐私链接和联系方式、数据地区和供应商条款、历史对象能力撤销方案及代码许可。复杂协作、视频处理、独立任务队列、完整价格研究、订阅和后台属于 V2。

参考时区为 America/Winnipeg，额度按 UTC 日切换。审查参考当前 OWASP API Security Top 10 和 LLM 应用指南，依赖基于实际锁定版本和供应商公告判断。 [OWASP API](https://owasp.org/API-Security/editions/2023/en/0x11-t10/) · [OWASP LLM](https://genai.owasp.org/llm-top-10/) · [Next.js advisories](https://github.com/vercel/next.js/security/advisories) · [GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use)
