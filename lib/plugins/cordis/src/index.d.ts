// 类型声明文件：提供 @deepseek-ai/cordis 的最小 API 表面
// 用于插件编译链的类型检查，不依赖完整 cordis 源码

export interface Context {
  get<T>(key: string): T | undefined;
  provide(key: string, value: any): void;
  inject<T>(key: string): T;
  on(event: string, handler: (...args: any[]) => void): void;
  effect(fn: () => void | (() => void)): void;
}

export class Service {
  constructor(ctx: Context, serviceKey: string);
}

export class Fiber {
  constructor(config: any);
  start(): Promise<void>;
  stop(): Promise<void>;
}
