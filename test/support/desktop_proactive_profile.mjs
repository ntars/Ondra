import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const [home, endpoint, mode, installedProfile] = process.argv.slice(2);
const profile = path.join(home, '.ondra/dsh/profiles/ondra');
const stock = installedProfile ?? fileURLToPath(new URL('../../plugin-profile/', import.meta.url));
fs.cpSync(stock, profile, { recursive: true });
const config = path.join(profile, 'cordis.patch.yml');
let yaml = fs.readFileSync(config, 'utf8').replaceAll('\r\n', '\n');
function configure(plugin, values) {
    const name = "      name: '@ondra/cordis-plugin-ondra-" + plugin + "'\n";
    yaml = yaml.replace(name, name + '      config:\n' + values.map(v => '        ' + v + '\n').join(''));
}
configure('proactive-gate', ['idleMinutes: 0']);
configure('proactive-quota', ['giveUpRate: 0']);
if (mode === 'daily-extension-off') {
    const line = "      name: '@ondra/cordis-plugin-ondra-daily-life'\n";
    yaml = yaml.replace(line, line + '      disabled: true\n');
}
fs.writeFileSync(config, yaml.replaceAll('http://127.0.0.1:3425/v1', endpoint));
// This fixture keeps the supplied loopback adapter active for both inference and warmup.
fs.writeFileSync(path.join(profile, 'desktop-model.patch.yml'), '[]\n');
const user = path.join(home, '.ondra/user');
fs.mkdirSync(user, { recursive: true });
const now = Date.parse(mode === 'quiet' ? '2026-12-07T18:00:00Z' : '2026-12-08T05:00:00Z');
if (mode === 'cooling') {
    fs.writeFileSync(path.join(user, 'proactive-reason.json'), JSON.stringify({
        version: 1, entries: ['local-ticket', 'local-hardware'].map(id =>
            ({ topic: 'recent:' + id, until: now + 72*3600000 })),
    }));
}
const db = new DatabaseSync(path.join(user, 'ondra.db'));
db.exec("CREATE TABLE relationship (peer_id TEXT PRIMARY KEY NOT NULL, trust REAL NOT NULL DEFAULT 0.05, stage INTEGER NOT NULL DEFAULT 1, known_days INTEGER NOT NULL DEFAULT 0, stage_since INTEGER NOT NULL DEFAULT 0, first_seen_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0) STRICT");
db.prepare('INSERT INTO relationship VALUES(?, ?, ?, 12, ?, ?, ?)').run('owner', 0.3, mode === 'stranger' ? 1 : 2, now-8*86400000, now-12*86400000, now-86400000);
db.close();
const notes = ['empty', 'daily-life', 'daily-flow', 'daily-share', 'daily-extension-off', 'paused-reminder'].includes(mode) ? [] : [
    { id: 'local-hardware', kind: 'read', label: '旧硬件', at: now-3600000, text: '翻过旧硬件的资料。' },
    { id: 'local-ticket', kind: 'read', label: '旧书', at: now-60000, text: '收旧书时掉出一张蓝色车票，背面画了一只没画完的鸭子。' },
    { id: 'local-tomorrow', kind: 'read', label: '还书', at: now+86400000, text: '明天准备还书。' }];
fs.writeFileSync(path.join(user,'life-rhythm.json'), JSON.stringify({version:1, notes}));
