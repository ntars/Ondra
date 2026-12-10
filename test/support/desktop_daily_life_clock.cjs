const realNow = Date.now.bind(Date);
const offset = Date.parse('2026-12-08T05:00:00Z') - realNow();
Date.now = () => realNow() + offset;

const fetch = global.fetch;
global.fetch = (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== process.env.ONDRA_TEST_MODEL_ORIGIN) {
        throw new Error('日程测试只能连接本地模型替身');
    }
    return fetch(input, options);
};
