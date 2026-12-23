declare const sampleRate: number;
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  ctor: new (options: WorkletOptions) => unknown,
): void;

interface WorkletOptions {
  processorOptions: { bytes: ArrayBuffer };
}
