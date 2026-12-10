import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [home, endpoint] = process.argv.slice(2);
const profile = path.join(home, '.ondra/dsh/profiles/ondra');
const stock = fileURLToPath(new URL('../../plugin-profile/', import.meta.url));
fs.cpSync(stock, profile, { recursive: true });

const file = path.join(profile, 'cordis.patch.yml');
const magpie = "      name: '@ondra/cordis-plugin-ondra-magpie'\n";
const yaml = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
if (!yaml.includes(magpie)) throw new Error('无法定位 Magpie 装配条目');
fs.writeFileSync(file, yaml.replaceAll('http://127.0.0.1:3425/v1', endpoint).replace(magpie,
    magpie + `      config:\n        mode: external\n        externalBaseUrl: ${endpoint}\n`));
