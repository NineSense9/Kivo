/**
 * Low-latency incremental sentence chunker for cascaded TTS pipelines.
 * Emits the first speakable phrase after ~10 chars at natural punctuation so
 * standard text APIs like DeepSeek (`deepseek-chat`) achieve ~0.8-1.5s TTFA.
 */
export class StreamingSentenceChunker {
  private buffer = "";
  private readonly minSoftBreakChars: number;
  private readonly maxForceFlushChars: number;

  constructor(options?: { minSoftBreakChars?: number; maxForceFlushChars?: number }) {
    this.minSoftBreakChars = options?.minSoftBreakChars ?? 10;
    this.maxForceFlushChars = options?.maxForceFlushChars ?? 60;
  }

  push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += delta;
    const emitted: string[] = [];

    while (this.buffer.length > 0) {
      const hardMatch = this.buffer.match(/[。！？!?;\n]/);
      if (hardMatch && hardMatch.index !== undefined) {
        const end = hardMatch.index + 1;
        const phrase = this.cleanForSpeech(this.buffer.slice(0, end));
        this.buffer = this.buffer.slice(end);
        if (phrase) emitted.push(phrase);
        continue;
      }

      if (this.buffer.length >= this.minSoftBreakChars) {
        const softMatch = this.buffer.slice(this.minSoftBreakChars - 1).match(/[，,、：:]/);
        if (softMatch && softMatch.index !== undefined) {
          const end = this.minSoftBreakChars - 1 + softMatch.index + 1;
          const phrase = this.cleanForSpeech(this.buffer.slice(0, end));
          this.buffer = this.buffer.slice(end);
          if (phrase) emitted.push(phrase);
          continue;
        }
      }

      if (this.buffer.length >= this.maxForceFlushChars) {
        const spaceIdx = this.buffer.lastIndexOf(" ", this.maxForceFlushChars);
        const cut = spaceIdx > this.minSoftBreakChars ? spaceIdx : this.maxForceFlushChars;
        const phrase = this.cleanForSpeech(this.buffer.slice(0, cut));
        this.buffer = this.buffer.slice(cut);
        if (phrase) emitted.push(phrase);
        continue;
      }

      break;
    }

    return emitted;
  }

  flush(): string[] {
    const phrase = this.cleanForSpeech(this.buffer);
    this.buffer = "";
    return phrase ? [phrase] : [];
  }

  reset(): void {
    this.buffer = "";
  }

  private cleanForSpeech(text: string): string {
    return text
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[*#`_~>[\]]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }
}
