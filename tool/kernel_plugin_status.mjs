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
