# 技术债与待核实事项

## 产品取舍与验证限制

- **焦点与训练量是两项决策。** [`priority-engine.ts`](../src/server/services/priority-engine.ts) 用六维加权分与每日时长推荐训练规格，并影响引擎复习候选数；技能焦点由[焦点策略](../src/lib/focus-policy.ts)按实测弱项及近期表现选择，[今日计划](../src/server/services/mission.ts)可按就绪度差距调整主技能。只有产品明确要求权重也决定主技能时，才重新评估。
- **外部请求直连并拒绝重定向。** 普通文章用粘贴或文件导入；IELTSCB 只请求固定报告端点。报告与在线 AI 共用[出站边界](../src/lib/url-guard.ts)，在建立连接时只使用通过公网地址校验的本次解析结果。需要出站代理或以公有地址路由到内部服务的部署，还须在网络层配置出站限制。
- **Windows SSH 推送退出 141 是历史故障。** 现有 [README](../README.md#development-workflow) 记录 SSH 保活处理；仅在长钩子通过后仍发生传输失败时核实原因。[pre-push 钩子](../.githooks/pre-push)仍提示可跳过门禁，与现行流程冲突，应在后续钩子维护时校正提示。本地门禁失败须修复，不用远端 CI 替代。
