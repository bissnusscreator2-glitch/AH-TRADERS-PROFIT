import React, { useEffect, useRef, useState } from 'react';
import { Mic, Pause, Play, RotateCcw, Square, Trash2, Upload } from 'lucide-react';
import {
  finalizeRecordedVoiceBlob,
  formatAudioDuration,
  selectSupportedAudioMime,
  type RecordedVoiceResult,
} from '../lib/voiceRecorder';
import VoiceMessagePlayer from './VoiceMessagePlayer';

export interface UploadedVoiceMedia {
  id: string;
  url: string;
  kind: 'audio';
  mimeType: string;
  filename: string;
  sizeBytes: number;
  durationSec?: number;
}

interface TradersVoiceRecorderProps {
  disabled?: boolean;
  onAttachVoice: (file: Blob, mimeType: string, extension: string, durationSec: number) => Promise<void>;
  onCancel?: () => void;
}

type RecorderPhase = 'idle' | 'recording' | 'paused' | 'preview';

export default function TradersVoiceRecorder({
  disabled = false,
  onAttachVoice,
  onCancel,
}: TradersVoiceRecorderProps) {
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [bars, setBars] = useState<number[]>(() => Array(24).fill(12));
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [recorded, setRecorded] = useState<RecordedVoiceResult | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const elapsedMsRef = useRef(0);
  const segmentStartRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animRef = useRef<number | null>(null);
  const mimeRef = useRef('');

  const stopMeter = () => {
    if (animRef.current !== null) {
      cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    analyserRef.current = null;
    setBars(Array(24).fill(12));
  };

  const stopStream = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    stopMeter();
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopStream();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startMeter = (stream: MediaStream) => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      const data = new Uint8Array(analyser.frequencyBinCount);

      const render = () => {
        if (!analyserRef.current) return;
        analyserRef.current.getByteFrequencyData(data);
        const nextBars: number[] = [];
        for (let i = 0; i < 24; i++) {
          const val = data[i % data.length] || 0;
          nextBars.push(Math.max(12, Math.min(100, Math.round((val / 255) * 100))));
        }
        setBars(nextBars);
        animRef.current = requestAnimationFrame(render);
      };
      animRef.current = requestAnimationFrame(render);
    } catch {
      // Waveform visualizer optional; timer still updates
    }
  };

  const startTimer = () => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    segmentStartRef.current = Date.now();
    timerRef.current = window.setInterval(() => {
      const totalMs = elapsedMsRef.current + (Date.now() - segmentStartRef.current);
      setElapsedSec(totalMs / 1000);
    }, 150);
  };

  const handleStartRecording = async () => {
    if (disabled) return;
    setError('');
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('Microphone recording is not supported in this browser.');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setError('Voice recorder API is unavailable in this browser.');
      return;
    }
    try {
      // Strictly audio-only microphone permission requested on explicit user action
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      elapsedMsRef.current = 0;
      setElapsedSec(0);

      const chosen = selectSupportedAudioMime();
      const recorder = chosen.mimeType
        ? new MediaRecorder(stream, { mimeType: chosen.mimeType })
        : new MediaRecorder(stream);
      mimeRef.current = recorder.mimeType || chosen.mimeType || 'audio/webm';
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.start(250);
      startMeter(stream);
      startTimer();
      setPhase('recording');
    } catch (err) {
      stopStream();
      const msg = err instanceof Error ? err.message : 'Microphone permission denied.';
      setError(`Microphone access failed: ${msg}`);
    }
  };

  const handlePause = () => {
    const rec = mediaRecorderRef.current;
    if (!rec || rec.state !== 'recording') return;
    try {
      rec.pause();
      elapsedMsRef.current += Date.now() - segmentStartRef.current;
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setPhase('paused');
    } catch {
      // ignore if browser lacks pause support
    }
  };

  const handleResume = () => {
    const rec = mediaRecorderRef.current;
    if (!rec || rec.state !== 'paused') return;
    try {
      rec.resume();
      startTimer();
      setPhase('recording');
    } catch {
      // ignore
    }
  };

  const handleStop = async () => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    if (phase === 'recording') {
      elapsedMsRef.current += Date.now() - segmentStartRef.current;
    }
    const finalElapsed = Math.max(0.5, elapsedMsRef.current / 1000);

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const fallbackTimer = window.setTimeout(done, 1500);
      rec.onstop = () => {
        window.clearTimeout(fallbackTimer);
        done();
      };
      try {
        if (rec.state === 'recording') {
          try {
            rec.requestData?.();
          } catch {
            // ignore browsers lacking requestData
          }
        }
        rec.stop();
      } catch {
        window.clearTimeout(fallbackTimer);
        done();
      }
    });

    stopStream();

    try {
      const result = await finalizeRecordedVoiceBlob(
        chunksRef.current,
        mimeRef.current || rec.mimeType || 'audio/webm',
        finalElapsed
      );
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      const url = URL.createObjectURL(result.blob);
      setRecorded(result);
      setPreviewUrl(url);
      setPhase('preview');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to finalize voice recording.');
      setPhase('idle');
    }
  };

  const handleReset = () => {
    stopStream();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl('');
    setRecorded(null);
    setElapsedSec(0);
    setError('');
    setPhase('idle');
  };

  const handleUploadVoice = async () => {
    if (!recorded || uploading) return;
    setUploading(true);
    setError('');
    try {
      await onAttachVoice(recorded.blob, recorded.mimeType, recorded.extension, recorded.durationSec);
      handleReset();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Voice upload failed');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="rounded-lg border border-[#D4AF37]/40 bg-[#050505] p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-mono text-[#F5D76E]">
          <Mic className="w-3.5 h-3.5 text-[#D4AF37]" />
          <span className="font-bold">VOICE RECORDER</span>
          {(phase === 'recording' || phase === 'paused') && (
            <span
              className={`px-2 py-0.5 rounded border text-[10px] font-bold ${
                phase === 'recording'
                  ? 'border-[#FF4D5A]/60 bg-[#FF4D5A]/15 text-[#FF4D5A]'
                  : 'border-[#D4AF37]/60 bg-[#D4AF37]/15 text-[#F5D76E]'
              }`}
            >
              {phase === 'recording' ? 'REC' : 'PAUSED'} · {formatAudioDuration(elapsedSec)}
            </span>
          )}
        </div>
        {onCancel && phase === 'idle' && (
          <button
            type="button"
            onClick={onCancel}
            className="text-[11px] font-mono text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
          >
            Hide
          </button>
        )}
      </div>

      {error && (
        <div className="p-2 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 text-[11px] text-[#FF4D5A]">
          {error}
        </div>
      )}

      {phase === 'idle' && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-[#A6A6A6]">
            Record voice commentary using your microphone (audio-only, no camera access).
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => void handleStartRecording()}
            className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            <Mic className="w-3.5 h-3.5" />
            <span>Start Voice Recording</span>
          </button>
        </div>
      )}

      {(phase === 'recording' || phase === 'paused') && (
        <div className="space-y-2.5">
          {/* Audio Level Visualizer */}
          <div className="h-10 rounded border border-[#302719] bg-[#0D0D0D] px-3 flex items-center gap-1">
            {bars.map((height, idx) => (
              <div
                key={idx}
                className="flex-1 rounded-full transition-all duration-75"
                style={{
                  height: `${phase === 'paused' ? 18 : height}%`,
                  backgroundColor: phase === 'recording' ? '#D4AF37' : '#666666',
                }}
              />
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {phase === 'recording' ? (
              <button
                type="button"
                onClick={handlePause}
                className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-xs text-[#F5F5F5] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Pause className="w-3.5 h-3.5 text-[#F5D76E]" />
                <span>Pause</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleResume}
                className="h-8 px-3 rounded border border-[#00D68F]/60 bg-[#07140F] text-xs text-[#00D68F] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Resume</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleStop()}
              className="h-8 px-3 rounded bg-[#FF4D5A] hover:bg-[#FF6B76] text-[#050505] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Stop &amp; Preview</span>
            </button>

            <button
              type="button"
              onClick={handleReset}
              className="h-8 px-3 rounded border border-[#302719] text-xs text-[#A6A6A6] hover:text-[#FF4D5A] inline-flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Discard</span>
            </button>
          </div>
        </div>
      )}

      {phase === 'preview' && recorded && previewUrl && (
        <div className="space-y-2.5">
          <div className="p-2.5 rounded border border-[#302719] bg-[#0D0D0D]">
            <VoiceMessagePlayer
              src={previewUrl}
              durationSec={recorded.durationSec}
              sizeLabel={`${Math.max(1, Math.round(recorded.sizeBytes / 1024))} KB`}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleReset}
              disabled={uploading}
              className="h-8 px-3 rounded border border-[#302719] bg-[#141414] hover:border-[#FF4D5A] text-xs text-[#A6A6A6] hover:text-[#FF4D5A] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Delete &amp; Re-record</span>
            </button>

            <button
              type="button"
              onClick={() => void handleUploadVoice()}
              disabled={uploading}
              className="h-8 px-4 rounded bg-[#00D68F] hover:bg-[#19E8A4] text-[#050505] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{uploading ? 'Uploading Voice...' : 'Attach Voice to Post'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
