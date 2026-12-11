import fs from 'node:fs';
import path from 'node:path';

// Reuse the loader's diagnostic projection. The SDK response deliberately
// leaves out configuration, source paths, prompts and service records.
export function installPluginStatus(root) {
  const module = name => path.join(root, '@deepseek-ai', name, 'lib', 'index.js');
  function replace(file, marker, patch) {
    const text = fs.readFileSync(file, 'utf8');
    if (text.split(marker).length !== 2) throw new Error('Unsupported DSH plugin diagnostics layout: ' + file);
    fs.writeFileSync(file, text.replace(marker, () => patch + marker));
  }
  const boot = module('dsh-app-boot');
  replace(boot, 'export { FAIL_LOUD_RELEASE_TIMEOUT_MS,', 'export { pluginState as ondraPluginState };\n');
  // Construct a local, unregistered wire adapter with the SDK's own
  // validation. Registering a second complete pi-ai plugin would duplicate
  // its catalog and prevent GGUF fallback while a user API is configured.
  const piAi = module('dsh-llm-pi-ai');
  replace(piAi, 'export { Config, PiAiAdapter,',
      'export { resolveProfiles as ondraResolveProfiles };\n');
  const server = module('dsh-sdk-jsonrpc-server');
  replace(server, 'case "initialize": return this.initialize(params);', `case "ondra/reminders/receipts": {
                if (!this.initialized) throw new Error("Initialize the SDK first");
                const schedule = this.ctx.get("schedule");
                if (!schedule) return { receipts: [] };
                const receipts = [];
                for (const task of await schedule.entries()) {
                    const latest = task.lastDelivery;
                    if (!latest || params?.seen?.[task.id] === latest.messageId) continue;
                    const history = [];
                    let before;
                    do {
                        const page = await schedule.history({id: task.id, limit: 100, before});
                        if (!page.records) break;
                        history.push(...page.records);
                        before = page.nextBefore;
                    } while (before);
                    for (const delivery of history.reverse()) {
                        if (delivery.targetSessionId?.startsWith("ondra-")) receipts.push({
                            id: task.id, title: delivery.title ?? task.title,
                            messageId: delivery.messageId, at: delivery.deliveredAt
                        });
                    }
                }
                return {receipts};
            }
            case "ondra/model/warmup": {
                if (!this.initialized) throw new Error("Initialize the SDK first");
                const llm = this.ctx.get("llm");
                const signal = AbortSignal.timeout(45000);
                let received = false;
                let outputTokens = 0;
                let finish;
                for await (const chunk of llm.adapterStream({
                    provider: this.provider, model: this.model, signal, system: "", tools: [],
                    messages: [{ role: "user", content: [{ type: "text", text: "." }] }],
                    maxTokens: 1
                })) {
                    if (["text-delta", "reasoning-delta"].includes(chunk.type) && chunk.text) received = true;
                    if (chunk.type === "usage") outputTokens = chunk.usage?.outputTokens ?? 0;
                    if (chunk.type === "finish") {
                        finish = chunk.reason?.kind;
                        if (["error", "aborted"].includes(finish))
                            throw new Error(chunk.reason.failure?.message ?? "模型预热失败");
                    }
                }
                if (!received && !(finish === "length" && outputTokens > 0))
                    throw new Error("模型预热没有返回正文");
                return { ready: true };
            }
            case "ondra/plugins/status": {
                if (!this.initialized) throw new Error("Initialize the SDK first");
                const { ondraPluginState, getDshRuntimeVersion } = await import("@deepseek-ai/dsh-app-boot");
                const plugins = Array.from(this.ctx.get("loader").entries(), entry => {
                    const { id, state, version } = ondraPluginState(this.ctx, entry);
                    return { id, state, version };
                });
                return { version: getDshRuntimeVersion(), plugins };
            }
            `);
}
