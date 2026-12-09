# 技术债与待核实事项

## 已由源码确认的技术债

- **外部页面抓取没有把 DNS 校验绑定到实际连接。** [`fetchPublicPage`](../src/lib/url-guard.ts) 在首次请求和每次跳转前校验目标，实际请求另行建立连接。若考虑开放给不可信用户，先重评连接级防护；当前不预设额外依赖。

## 产品取舍与验证限制

- **焦点与训练量是两项决策。** [`priority-engine.ts`](../src/server/services/priority-engine.ts) 用六维加权分与每日时长推荐训练规格，并影响引擎复习候选数；技能焦点由[焦点策略](../src/lib/focus-policy.ts)按实测弱项及近期表现选择，[今日计划](../src/server/services/mission.ts)可按就绪度差距调整主技能。只有产品明确要求权重也决定主技能时，才重新评估。
- **重定向网络探针可能无结论。** [`test:security`](../scripts/verify-security.ts) 在无法判定是否明确拒绝跳转时报告 `indeterminate`，不计为通过，也不阻断门禁；确定性失败仍阻断。需要确定性结果时使用可控探针环境。
- **Windows SSH 推送退出 141 是历史故障。** 现有 [README](../README.md#development-workflow) 记录 SSH 保活处理；仅在长钩子通过后仍发生传输失败时核实原因。[pre-push 钩子](../.githooks/pre-push)仍提示可跳过门禁，与现行流程冲突，应在后续钩子维护时校正提示。本地门禁失败须修复，不用远端 CI 替代。
