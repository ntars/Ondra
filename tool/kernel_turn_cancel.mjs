import fs from 'node:fs';
import path from 'node:path';

// The shipped DSH rc.1 has no message-scoped cancellation RPC. Refuse to
// package an unknown SDK layout on upgrades until its contract is verified.
function edit(file, changes) {
  let source = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  for (const [before, after] of changes) {
    if (source.split(before).length !== 2) throw new Error(`Unsupported DSH cancellation contract in ${file}: ${before}`);
    source = source.replace(before, () => after);
  }
  fs.writeFileSync(file, source);
}

export function installTurnCancellation(nodeModules) {
  const moduleFile = (name) => path.join(nodeModules, '@deepseek-ai', name, 'lib', 'index.js');
  edit(moduleFile('dsh-agent-loop'), [
    ['\trunMaintenance(job) {', `	async cancelTurn(id) {
		const queued = this.inbox.nextTurn.findIndex(message => message.id === id);
		if (queued !== -1) {
			this.inbox.splice("next-turn", queued, 1, []);
			return true;
		}
		const phase = this.phase;
		if (phase.kind !== "running" || phase.promptId !== id || phase.abort.signal.aborted) return false;
		const ended = Promise.withResolvers();
		phase.cancelledTurn = ended;
		phase.wakeRequested ||= this.inbox.nextTurn.length > 0;
		this.cancel({ kind: "user" }, { keepInbox: true });
		await ended.promise;
		return true;
	}
	runMaintenance(job) {`],
    ['this.session.append("turn/start", { turn });',
     'this.session.append("turn/start", { turn, messageId: this.inbox.nextTurn[0]?.id });'],
    ['const claimed = this.inbox.claim(target, position.turn);',
     'if (target === "next-turn") this.phase.promptId = this.inbox.nextTurn[0]?.id;\n\t\tconst claimed = this.inbox.claim(target, position.turn);'],
    ['reason: turnEnds\n', 'reason: turnEnds,\n\t\t\t\t\tmessageId: phase.promptId\n'],
    ['this.throwError(error);\n\t\t\t}\n\t\t}\n\t\tif (!this.inbox.hasPending)', 'this.throwError(error);\n\t\t\t} finally {\n\t\t\t\tphase.promptId = undefined;\n\t\t\t\tphase.cancelledTurn?.resolve();\n\t\t\t\tphase.cancelledTurn = undefined;\n\t\t\t}\n\t\t}\n\t\tif (!this.inbox.hasPending)'],
  ]);
  edit(moduleFile('dsh-sdk-jsonrpc-server'), [
    ['return { serverInfo: {', 'return { capabilities: { identifiedTurns: true, scheduledReceipts: true }, serverInfo: {'],
    ['case "session/prompt": return this.prompt(params);', `case "session/cancel": {
				const { sessionId, messageId } = params ?? {};
				if (!this.initialized || typeof sessionId !== "string" || typeof messageId !== "string" || !messageId) throw new TypeError("session/cancel requires sessionId and messageId");
				const rec = this.sessions.get(sessionId);
				if (!rec) throw new Error("unknown SDK session");
				this.assertLiveAgent(rec, sessionId);
				return { status: await rec.handle.agent.cancelTurn(messageId) ? "cancelled" : "not-current" };
			}
			case "session/prompt": return this.prompt(params);`],
  ]);
}
