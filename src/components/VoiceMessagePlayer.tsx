import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Download, Mic, Pause, Play, RotateCcw } from 'lucide-react';
import { formatAudioDuration } from '../lib/voiceRecorder';

interface VoiceMessagePlayerProps {
  src: string;
  durationSec?: number;
  sizeLabel?: string;
  downloadName?: string;
  compact?: boolean;
}

export default function VoiceMessagePlayer({
  src,
  durationSec,
  sizeLabel,
  downloadName,
  compact = false,
}: VoiceMessagePlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [resolvedDuration, setResolvedDuration] = useState<number>(
    typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0
  );
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    setPlaying(false);
    setEnded(false);
    setCurrentTime(0);
    setLoadError(null);
    if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
      setResolvedDuration(durationSec);
    } else {
      setResolvedDuration(0);
    }
  }, [src, durationSec]);

  const syncFiniteDuration = (el: HTMLAudioElement) => {
    const raw = el.duration;
    if (Number.isFinite(raw) && raw > 0 && raw < 86400) {
      // Only overwrite stored server duration if stored duration is missing or significantly inaccurate
      setResolvedDuration((prev) => (prev <= 0 || Math.abs(raw - prev) > 0.75 ? raw : prev));
    }
  };

  const handleTogglePlay = async () => {
    const el = audioRef.current;
    if (!el) return;
    setLoadError(null);

    if (playing) {
      el.pause();
      setPlaying(false);
      return;
    }

    try {
      if (el.readyState === 0) {
        el.load();
      }
      if (ended || (resolvedDuration > 0 && el.currentTime >= resolvedDuration - 0.1)) {
        el.currentTime = 0;
        setCurrentTime(0);
        setEnded(false);
      }
      await el.play();
      setPlaying(true);
    } catch (err) {
      setPlaying(false);
      setLoadError(err instanceof Error ? err.message : 'Unable to play voice message.');
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const el = audioRef.current;
    const next = Number(e.target.value);
    if (!el || !Number.isFinite(next)) return;
    try {
      el.currentTime = next;
    } catch {
      // ignore if browser stream not yet seekable
    }
    setCurrentTime(next);
    if (ended && next < resolvedDuration) setEnded(false);
  };

  const handleRetry = () => {
    setLoadError(null);
    const el = audioRef.current;
    if (el) {
      el.load();
    }
  };

  const safeMax = resolvedDuration > 0 ? resolvedDuration : 1;
  const safeVal = Math.min(safeMax, Math.max(0, currentTime));
  const downloadHref = downloadName ? `${src}${src.includes('?') ? '&' : '?'}download=1` : '';

  return (
    <div className={`space-y-1 w-full min-w-0 ${compact ? 'sm:min-w-[180px]' : 'sm:min-w-[215px]'}`}>
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        playsInline
        onLoadedMetadata={(e) => syncFiniteDuration(e.currentTarget)}
        onDurationChange={(e) => syncFiniteDuration(e.currentTarget)}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          if (Number.isFinite(t)) setCurrentTime(t);
          syncFiniteDuration(e.currentTarget);
        }}
        onEnded={() => {
          setPlaying(false);
          setEnded(true);
          if (resolvedDuration > 0) setCurrentTime(resolvedDuration);
        }}
        onPause={() => setPlaying(false)}
        onPlay={() => {
          setPlaying(true);
          setEnded(false);
        }}
        onError={() => {
          setPlaying(false);
          setLoadError('Voice audio could not be loaded or decoded.');
        }}
        className="hidden"
      />

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void handleTogglePlay()}
          title={playing ? 'Pause voice message' : ended ? 'Replay voice message' : 'Play voice message'}
          className="h-8 w-8 rounded-full border border-[#D4AF37]/70 bg-[#1A1710] hover:bg-[#D4AF37] text-[#F5D76E] hover:text-[#050505] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
        >
          {playing ? (
            <Pause className="w-3.5 h-3.5 fill-current" />
          ) : ended ? (
            <RotateCcw className="w-3.5 h-3.5" />
          ) : (
            <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
          )}
        </button>

        <div className="flex-1 min-w-0 space-y-1">
          <input
            type="range"
            min={0}
            max={safeMax}
            step={0.1}
            value={safeVal}
            disabled={resolvedDuration <= 0}
            onChange={handleSeek}
            aria-label="Voice message playback position"
            className="w-full h-1.5 accent-[#D4AF37] cursor-pointer disabled:opacity-40"
          />
          <div className="flex items-center justify-between text-[10px] font-mono text-[#A6A6A6]">
            <span className="inline-flex items-center gap-1 text-[#F5D76E]">
              <Mic className="w-2.5 h-2.5 text-[#D4AF37]" />
              <span>
                {formatAudioDuration(currentTime)} / {resolvedDuration > 0 ? formatAudioDuration(resolvedDuration) : '--:--'}
              </span>
            </span>
            <span className="flex items-center gap-1.5">
              {sizeLabel && <span>{sizeLabel}</span>}
              {downloadName && (
                <a
                  href={downloadHref}
                  download={downloadName}
                  title="Download voice message"
                  className="text-[#F5D76E] hover:underline inline-flex items-center"
                >
                  <Download className="w-3 h-3" />
                </a>
              )}
            </span>
          </div>
        </div>
      </div>

      {loadError && (
        <div className="flex items-center justify-between gap-2 text-[9px] font-mono text-[#FF8A92] px-1">
          <span className="inline-flex items-center gap-1 truncate">
            <AlertTriangle className="w-3 h-3 shrink-0 text-[#FF4D5A]" />
            {loadError}
          </span>
          <button type="button" onClick={handleRetry} className="text-[#F5D76E] hover:underline shrink-0 cursor-pointer">
            Retry
          </button>
        </div>
      )}
    </div>
  );
}
