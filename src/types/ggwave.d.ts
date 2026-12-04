// Minimal typings for the ggwave Emscripten module (https://github.com/ggerganov/ggwave).
declare module 'ggwave' {
  export interface GgwaveParameters {
    payloadLength: number;
    sampleRateInp: number;
    sampleRateOut: number;
    sampleRate: number;
    samplesPerFrame: number;
    soundMarkerThreshold: number;
    sampleFormatInp: unknown;
    sampleFormatOut: unknown;
    operatingMode: number;
  }

  export interface GgwaveModule {
    getDefaultParameters(): GgwaveParameters;
    init(parameters: GgwaveParameters): number;
    free(instance: number): void;
    /** Returns a view into WASM memory (raw float32 bytes). Copy it before the next call. */
    encode(instance: number, payload: Uint8Array | string, protocolId: unknown, volume: number): Int8Array;
    /** Feed raw float32 sample bytes. Returns a view of the decoded payload (empty if none). */
    decode(instance: number, samples: Int8Array): Int8Array;
    disableLog(): void;
    enableLog(): void;
    ProtocolId: Record<string, unknown>;
  }

  const factory: (moduleOverrides?: Record<string, unknown>) => Promise<GgwaveModule>;
  export default factory;
}
