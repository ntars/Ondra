/**
 * 语音服务：把一段回答切成「念哪几段、怎么念」，以及识别端的状态。
 *
 * 只产出计划，不真的调用 TTS——发声是平台能力（ondra-flutter 的 system 服务），
 * 这里管的是「念什么、按什么参数念」。
 */
export interface Utterance {
    text: string;
    timbre: string;
    rate: number;
    /** 段落在原文中的序号，方便界面高亮。 */
    index: number;
}
export declare class VoiceService {
    private readonly tts;
    private readonly timbre;
    private readonly rate;
    private listening;
    constructor(tts: boolean, timbre: string, rate: number);
    /** 长回答只念前两段：念完一整屏没人听，中途打断又很怪。 */
    plan(answer: string): Utterance[];
    startListening(): void;
    stopListening(): void;
    isListening(): boolean;
    /** 识别结束后交回文本与耗时，供上层决定是否当作一次发言。 */
    heard(text: string, elapsedMs: number): {
        text: string;
        accept: boolean;
    };
}
