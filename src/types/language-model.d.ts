// Minimal typing for Chrome's built-in Prompt API (desktop Chrome 148+). Only what DEAD AIR uses.
interface LanguageModelLanguages {
  type: 'text';
  languages: string[];
}
interface LanguageModelOptions {
  expectedInputs?: LanguageModelLanguages[];
  expectedOutputs?: LanguageModelLanguages[];
}
interface LanguageModelSession {
  prompt(input: string, options?: { responseConstraint?: object; signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}
declare const LanguageModel:
  | {
      availability(options?: LanguageModelOptions): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>;
      create(options?: LanguageModelOptions): Promise<LanguageModelSession>;
    }
  | undefined;
