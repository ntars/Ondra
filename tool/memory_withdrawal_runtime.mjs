import fs from 'node:fs';
import path from 'node:path';

export function applyMemoryWithdrawalRuntime(nodeModules) {
    const file = path.join(nodeModules, '@deepseek-ai/dsh-llm/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    const dispatch = 'iterator = dispatch(this.forAdapter(projectedOptions, adapter))[Symbol.asyncIterator]();';
    const patched = [
        'const memoryCore = this.ctx.get("ondra-memory-core");',
        'if (typeof memoryCore?.projectModelRequest !== "function") throw new Error("本机记忆撤回服务尚未就绪，本次请求未发送");',
        'const forRecipient = memoryCore.projectModelRequest(projectedOptions);',
        'iterator = dispatch(this.forAdapter(forRecipient, adapter))[Symbol.asyncIterator]();',
    ].join('\n\t\t\t\t');
    if (source.includes(patched)) return;
    if (source.split(dispatch).length !== 2) throw new Error('DSH model dispatch changed. Review the withdrawal projection before packaging.');
    fs.writeFileSync(file, source.replace(dispatch, patched));
}
