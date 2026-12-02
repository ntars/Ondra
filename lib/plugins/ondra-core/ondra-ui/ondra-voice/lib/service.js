export class VoiceService {
    tts;
    timbre;
    rate;
    listening = false;
    constructor(tts, timbre, rate) {
        this.tts = tts;
        this.timbre = timbre;
        this.rate = rate;
    }
    /** 长回答只念前两段：念完一整屏没人听，中途打断又很怪。 */
    plan(answer) {
        if (!this.tts)
            return [];
        const paragraphs = answer.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
        return paragraphs.slice(0, 2).map((text, index) => ({
            text, timbre: this.timbre, rate: this.rate, index,
        }));
    }
    startListening() { this.listening = true; }
    stopListening() { this.listening = false; }
    isListening() { return this.listening; }
    /** 识别结束后交回文本与耗时，供上层决定是否当作一次发言。 */
    heard(text, elapsedMs) {
        const clean = text.trim();
        return { text: clean, accept: clean.length > 0 && elapsedMs < 60_000 };
    }
}
