import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  GripVertical,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  RefreshCw,
  SwitchCamera,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  formatCallLifecycleLabel,
  formatVoiceAudioPipelineLabel,
  useMeeting,
} from '../context/MeetingContext';

interface FloatingMeetingBarProps {
  currentUserId: string;
  isAdmin: boolean;
  onOpenMeeting: () => void;
}

const POS_STORAGE_KEY = 'ah_floating_call_bar_pos_v1';

function clampBarPosition(x: number, y: number, barW: number, barH: number) {
  if (typeof window === 'undefined') return { x: 12, y: 12 };
  const margin = 8;
  const maxX = Math.max(margin, window.innerWidth - barW - margin);
  const maxY = Math.max(56, window.innerHeight - barH - margin);
  return {
    x: Math.min(maxX, Math.max(margin, x)),
    y: Math.min(maxY, Math.max(56, y)),
  };
}

export default function FloatingMeetingBar({
  currentUserId,
  isAdmin,
  onOpenMeeting,
}: FloatingMeetingBarProps) {
  const {
    meeting,
    activeMeetingType,
    inMeeting,
    isMuted,
    isVideoMuted,
    canSwitchCamera,
    micTrackReady,
    micActive,
    remoteAudioBlocked,
    roomConnectionStatus,
    callLifecycleStage,
    rtcStats,
    speakerVolume,
    setSpeakerVolume,
    enableRemoteAudioPlayback,
    retryPeerConnections,
    toggleMute,
    toggleCamera,
    switchCamera,
    leaveMeeting,
    endMeeting,
  } = useMeeting();

  const barRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(() => {
    try {
      const saved = localStorage.getItem(POS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { x?: number; y?: number };
        if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
          return { x: parsed.x, y: parsed.y };
        }
      }
    } catch {
      // ignore storage errors
    }
    return null;
  });

  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickUntilRef = useRef<number>(0);

  const syncBoundsToViewport = useCallback(() => {
    const el = barRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    setPosition((prev) => {
      if (!prev) {
        const isMobile = window.innerWidth < 768;
        const defaultBottomOffset = isMobile ? 84 : 16;
        return clampBarPosition(
          window.innerWidth - rect.width - 12,
          window.innerHeight - rect.height - defaultBottomOffset,
          rect.width,
          rect.height
        );
      }
      return clampBarPosition(prev.x, prev.y, rect.width, rect.height);
    });
  }, []);

  useEffect(() => {
    if (!inMeeting) return;
    const raf = requestAnimationFrame(() => syncBoundsToViewport());
    const onResize = () => syncBoundsToViewport();
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, [inMeeting, activeMeetingType, syncBoundsToViewport]);

  if (!inMeeting || !meeting || (meeting.status !== 'LIVE' && meeting.status !== 'LOCKED')) return null;

  const isHost = meeting.hostTraderId === currentUserId;
  const isAudioFailed =
    roomConnectionStatus === 'FAILED' || callLifecycleStage === 'FAILED' || !micTrackReady;
  const isAudioConnecting =
    !isAudioFailed && callLifecycleStage !== 'CONNECTED';

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if ((e.target as HTMLElement | null)?.closest('button, a, input, select, textarea')) return;
    const el = barRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: rect.left,
      originY: rect.top,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragStateRef.current;
    const el = barRef.current;
    if (!d || d.pointerId !== e.pointerId || !el) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 6) return;
      d.moved = true;
      try {
        el.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore unsupported capture
      }
    }
    const rect = el.getBoundingClientRect();
    const clamped = clampBarPosition(d.originX + dx, d.originY + dy, rect.width, rect.height);
    setPosition(clamped);
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragStateRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    try {
      if (barRef.current?.hasPointerCapture?.(e.pointerId)) {
        barRef.current.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (d.moved) {
      suppressClickUntilRef.current = Date.now() + 260;
      const el = barRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const saved = clampBarPosition(rect.left, rect.top, rect.width, rect.height);
        setPosition(saved);
        try {
          localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(saved));
        } catch {
          // ignore
        }
      }
    }
  };

  const handleClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (Date.now() < suppressClickUntilRef.current) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return (
    <div
      ref={barRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onClickCapture={handleClickCapture}
      style={
        position
          ? { left: `${position.x}px`, top: `${position.y}px`, touchAction: 'none' }
          : { touchAction: 'none' }
      }
      className={`fixed ${
        position ? '' : 'bottom-20 md:bottom-4 right-3'
      } z-40 max-w-[calc(100vw-1rem)] rounded-xl border bg-[#0D0D0D]/95 backdrop-blur-md shadow-2xl px-3 py-2 flex flex-wrap items-center gap-2 text-xs font-mono select-none cursor-grab active:cursor-grabbing ${
        isAudioFailed ? 'border-[#FF4D5A]' : 'border-[#D4AF37]'
      }`}
    >
      <span
        title="Drag call controls anywhere"
        className="text-[#8C836F] hover:text-[#F5D76E] flex items-center shrink-0 py-1"
      >
        <GripVertical className="w-4 h-4" />
      </span>

      <button
        type="button"
        onClick={onOpenMeeting}
        className="flex items-center gap-2 text-left cursor-pointer hover:opacity-90"
      >
        <span className="relative flex h-2.5 w-2.5 shrink-0">
          {!isAudioFailed && (
            <span
              className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                isAudioConnecting ? 'bg-[#F5D76E]' : 'bg-[#00D68F]'
              }`}
            />
          )}
          <span
            className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
              isAudioFailed
                ? 'bg-[#FF4D5A]'
                : isAudioConnecting
                ? 'bg-[#F5D76E]'
                : 'bg-[#00D68F]'
            }`}
          />
        </span>
        <div>
          <div className="flex items-center gap-1.5 text-[#F5D76E] font-bold">
            <Radio
              className={`w-3.5 h-3.5 ${
                isAudioFailed
                  ? 'text-[#FF4D5A]'
                  : isAudioConnecting
                  ? 'text-[#F5D76E]'
                  : 'text-[#00D68F]'
              }`}
            />
            <span>
              {activeMeetingType} · {formatCallLifecycleLabel(callLifecycleStage)}
            </span>
            {!isAudioFailed && micActive && (
              <span
                className={`text-[10px] ${
                  rtcStats.voiceAudioPipelineState === 'AUDIO_PLAYING'
                    ? 'text-[#00D68F]'
                    : 'text-[#F5D76E]'
                }`}
              >
                · {formatVoiceAudioPipelineLabel(rtcStats.voiceAudioPipelineState)}
              </span>
            )}
          </div>
          <div className="text-[10px] text-[#A6A6A6] flex items-center gap-1.5">
            <Users className="w-3 h-3 text-[#D4AF37]" />
            <span>{meeting.totalActiveCount} active</span>
            <span>·</span>
            <span className="truncate max-w-[110px]">Host: {meeting.hostName || 'AH Host'}</span>
          </div>
        </div>
      </button>

      <div className="flex flex-wrap items-center gap-1.5">
        {isAudioFailed && (
          <button
            type="button"
            onClick={() => void retryPeerConnections()}
            className="min-h-[36px] px-2.5 rounded-lg bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry</span>
          </button>
        )}

        {remoteAudioBlocked && (
          <button
            type="button"
            onClick={() => void enableRemoteAudioPlayback()}
            className="min-h-[36px] px-2.5 rounded-lg bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-bold inline-flex items-center gap-1 cursor-pointer"
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>Enable Audio</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => void toggleMute()}
          className={`min-h-[36px] px-2.5 rounded-lg border inline-flex items-center gap-1 cursor-pointer ${
            isMuted || !micTrackReady
              ? 'border-[#FF4D5A]/60 bg-[#FF4D5A]/15 text-[#FF4D5A]'
              : 'border-[#00D68F]/60 bg-[#00D68F]/15 text-[#00D68F]'
          }`}
        >
          {isMuted || !micTrackReady ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
          <span>{isMuted || !micTrackReady ? 'UNMUTE' : 'MUTE'}</span>
        </button>

        {activeMeetingType === 'VIDEO' && (
          <>
            <button
              type="button"
              onClick={() => void toggleCamera()}
              title={isVideoMuted ? 'Turn Camera On' : 'Turn Camera Off'}
              className={`min-h-[36px] px-2.5 rounded-lg border inline-flex items-center gap-1 cursor-pointer ${
                isVideoMuted
                  ? 'border-[#FF4D5A]/60 bg-[#FF4D5A]/15 text-[#FF4D5A]'
                  : 'border-[#00D68F]/60 bg-[#00D68F]/15 text-[#00D68F]'
              }`}
            >
              {isVideoMuted ? <CameraOff className="w-3.5 h-3.5" /> : <Camera className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{isVideoMuted ? 'Cam Off' : 'Cam'}</span>
            </button>
            {canSwitchCamera && (
              <button
                type="button"
                onClick={() => void switchCamera()}
                title="Switch Front / Back Camera"
                className="min-h-[36px] px-2 rounded-lg border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center cursor-pointer"
              >
                <SwitchCamera className="w-3.5 h-3.5" />
              </button>
            )}
          </>
        )}

        <button
          type="button"
          onClick={() => setSpeakerVolume(speakerVolume > 0 ? 0 : 0.9)}
          title={speakerVolume > 0 ? 'Mute speaker output' : 'Unmute speaker output'}
          className="min-h-[36px] px-2 rounded-lg border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5D76E] inline-flex items-center cursor-pointer"
        >
          {speakerVolume <= 0 ? (
            <VolumeX className="w-3.5 h-3.5 text-[#FF4D5A]" />
          ) : (
            <Volume2 className="w-3.5 h-3.5 text-[#00D68F]" />
          )}
        </button>

        <button
          type="button"
          onClick={onOpenMeeting}
          className="min-h-[36px] px-2.5 rounded-lg border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#F5F5F5] cursor-pointer"
        >
          Room
        </button>

        <button
          type="button"
          onClick={() => void leaveMeeting()}
          title="Leave Meeting"
          className="min-h-[36px] px-2.5 rounded-lg border border-[#FF4D5A]/50 bg-[#1B0D10] hover:bg-[#FF4D5A]/20 text-[#FF4D5A] inline-flex items-center gap-1 cursor-pointer"
        >
          <PhoneOff className="w-3.5 h-3.5" />
          <span>Leave</span>
        </button>

        {(isHost || isAdmin) && (
          <button
            type="button"
            onClick={() => void endMeeting()}
            className="min-h-[36px] px-2.5 rounded-lg bg-[#FF4D5A] hover:bg-[#FF6B76] text-[#050505] font-bold cursor-pointer"
          >
            End
          </button>
        )}
      </div>
    </div>
  );
}
