import assert from 'node:assert/strict';
import test from 'node:test';
import { Rhythm } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-rhythm/lib/service.js';
import { completeConfig } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-rhythm/lib/settings.js';

function rhythm(config = {}) {
    return new Rhythm({
        settings: completeConfig(config), now: () => 0,
        clock: () => undefined, express: () => undefined, log: {},
    });
}

test('short sentences form separate bubbles and the original text survives the cap', () => {
    const planner = rhythm();
    assert.deepEqual(planner.chatBubbles('到啦。你在哪？'), ['到啦。', '你在哪？']);
    const text = '“到了！”\r\n  嗯？\n🍞在这。还有咖啡。  等等我。';
    const parts = planner.chatBubbles(text);
    assert.equal(parts.length, 4);
    assert.equal(parts.join(''), text);
});

test('single replies, disabled rhythm and fenced code keep their text', () => {
    assert.deepEqual(rhythm().chatBubbles('在呢'), ['在呢']);
    assert.deepEqual(rhythm({enable: false}).chatBubbles('好。走吧。'), ['好。走吧。']);
    const text = '可以这样写。\n```js\n  greet();\n```';
    assert.deepEqual(rhythm().chatBubbles(text), [text]);
});
