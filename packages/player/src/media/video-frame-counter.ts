/** Counts video frames submitted to the compositor, rather than MP4 appends. */
export class VideoFrameCounter {
  private handle: number | null = null;

  private frames = 0;

  private previousPresented: number | null = null;

  private previousQuality: number;

  private stopped = false;

  private readonly useCallback: boolean;

  constructor(private readonly video: HTMLVideoElement) {
    this.useCallback = typeof video.requestVideoFrameCallback === 'function';
    this.previousQuality = this.qualityCount() ?? 0;
    if (this.useCallback) this.schedule();
  }

  private schedule(): void {
    this.handle = this.video.requestVideoFrameCallback((_now, metadata) => {
      if (this.stopped) return;
      const count = metadata.presentedFrames;
      this.frames += this.previousPresented === null ? 1 : Math.max(0, count - this.previousPresented);
      this.previousPresented = count;
      this.schedule();
    });
  }

  private qualityCount(): number | null {
    if (typeof this.video.getVideoPlaybackQuality !== 'function') return null;
    const quality = this.video.getVideoPlaybackQuality();
    return Math.max(0, quality.totalVideoFrames - quality.droppedVideoFrames);
  }

  count(): number | null {
    if (this.useCallback) return this.frames;
    const count = this.qualityCount();
    if (count === null) return null;
    // The browser may reset its counters when a new MediaSource is attached.
    this.frames += Math.max(0, count - this.previousQuality);
    this.previousQuality = count;
    return this.frames;
  }

  destroy(): void {
    this.stopped = true;
    if (this.handle !== null) this.video.cancelVideoFrameCallback?.(this.handle);
    this.handle = null;
  }
}
