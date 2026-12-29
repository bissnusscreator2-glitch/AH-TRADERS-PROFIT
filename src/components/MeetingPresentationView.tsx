import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  Grid,
  KeyRound,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  PhoneOff,
  Radio,
  RefreshCw,
  Send,
  SwitchCamera,
  Users,
  Video,
  Volume2,
} from 'lucide-react';
import {
  formatCallLifecycleLabel,
  formatVoiceAudioPipelineLabel,
  useMeeting,
} from '../context/MeetingContext';
import { apiFetch } from '../lib/api';
import type { MeetingType } from '../types/trading';

function StreamVideo({
  stream,
  className,
  onFrameReady,
}: {
  stream: MediaStream | null;
  muted?: boolean;
  className?: string;
  onFrameReady?: (ready: boolean) => void;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const onFrameReadyRef = useRef(onFrameReady);
  onFrameReadyRef.current = onFrameReady;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!stream) {
      el.srcObject = null;
      onFrameReadyRef.current?.(false);
      return;
    }

    if (el.srcObject !== stream) {
      el.srcObject = stream;
      onFrameReadyRef.current?.(false);
    }
    el.muted = true;
    el.defaultMuted = true;
    el.playsInline = true;
    el.autoplay = true;

    const reportFrameState = () => {
      const ready = el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0;
      onFrameReadyRef.current?.(ready);
    };

    const tryPlay = () => {
      el.play().catch(() => undefined);
      reportFrameState();
    };

    tryPlay();

    const onMeta = () => tryPlay();
    const onCanPlay = () => tryPlay();
    const onLoadedData = () => reportFrameState();
    const onPlaying = () => reportFrameState();
    const onResize = () => reportFrameState();
    const onUserInteract = () => {
      if (el.paused) tryPlay();
    };
    const onVisibility = () => {
      if (!document.hidden && el.srcObject && el.paused) {
        tryPlay();
      }
    };

    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('loadeddata', onLoadedData);
    el.addEventListener('canplay', onCanPlay);
    el.addEventListener('playing', onPlaying);
    el.addEventListener('resize', onResize);
    document.addEventListener('pointerdown', onUserInteract, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);

    const tracks = stream.getVideoTracks();
    const onTrackEnded = () => reportFrameState();
    for (const t of tracks) {
      t.addEventListener('unmute', onCanPlay);
      t.addEventListener('ended', onTrackEnded);
    }

    return () => {
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('loadeddata', onLoadedData);
      el.removeEventListener('canplay', onCanPlay);
      el.removeEventListener('playing', onPlaying);
      el.removeEventListener('resize', onResize);
      document.removeEventListener('pointerdown', onUserInteract);
      document.removeEventListener('visibilitychange', onVisibility);
      for (const t of tracks) {
        t.removeEventListener('unmute', onCanPlay);
        t.removeEventListener('ended', onTrackEnded);
      }
    };
  }, [stream]);

  if (!stream) return null;
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      className={className}
    />
  );
}

interface MeetingPresentationViewProps {
  currentUserId: string;
  isAdmin: boolean;
}

export default function MeetingPresentationView({
  currentUserId,
  isAdmin,
}: MeetingPresentationViewProps) {
  const {
    meeting,
    slots,
    activeMeetingType,
    accessByType,
    inMeeting,
    joining,
    isMuted,
    isSpeaking,
    isVideoMuted,
    cameraPermissionState,
    cameraError,
    cameraFacing,
    canSwitchCamera,
    micDiagnostics,
    remoteAudioBlocked,
    audioPlaybackState,
    roomConnectionStatus,
    callLifecycleStage,
    rtcStats,
    actionError,
    localVideoStream,
    remoteVideoStreams,
    startMeeting,
    joinMeeting,
    leaveMeeting,
    endMeeting,
    retryPeerConnections,
    toggleMute,
    toggleCamera,
    switchCamera,
    retryCameraPermission,
    enableRemoteAudioPlayback,
    retryMicrophonePermission,
  } = useMeeting();

  const [layoutMode, setLayoutMode] = useState<'STAGE_PIP' | 'GALLERY'>('STAGE_PIP');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [inviteMsg, setInviteMsg] = useState('');
  const [retryingCamera, setRetryingCamera] = useState(false);
  const [retryingConnection, setRetryingConnection] = useState(false);
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const [remoteFrameReadyByTrader, setRemoteFrameReadyByTrader] = useState<Record<string, boolean>>({});
  const [slotPasswords, setSlotPasswords] = useState<Record<MeetingType, string>>({
    VOICE: '',
    VIDEO: '',
  });
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Draggable PiP offset relative to stage container
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pipRef = useRef<HTMLDivElement | null>(null);
  const [pipPos, setPipPos] = useState<{ x: number; y: number } | null>(null);
  const pipDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const suppressPipClickUntilRef = useRef<number>(0);

  const isHost = Boolean(meeting && meeting.hostTraderId === currentUserId);
  const voiceSlot = slots?.VOICE;
  const videoSlot = slots?.VIDEO;

  const hasLocalLiveVideo = Boolean(
    localVideoStream && localVideoStream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled)
  );

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      await containerRef.current.requestFullscreen?.().catch(() => undefined);
      setIsFullscreen(true);
    } else {
      await document.exitFullscreen?.().catch(() => undefined);
      setIsFullscreen(false);
    }
  };

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    if (!inMeeting) {
      setRemoteFrameReadyByTrader({});
    }
  }, [inMeeting]);

  const handleRemoteFrameReady = useCallback((traderId: string, ready: boolean) => {
    setRemoteFrameReadyByTrader((prev) => {
      if (Boolean(prev[traderId]) === ready) return prev;
      return { ...prev, [traderId]: ready };
    });
  }, []);

  const handleRetryConnection = async () => {
    if (retryingConnection) return;
    setRetryingConnection(true);
    try {
      await retryPeerConnections();
    } finally {
      setRetryingConnection(false);
    }
  };

  // Re-clamp corner PiP on orientation change / resize
  useEffect(() => {
    if (!pipPos) return;
    const onResize = () => {
      const stage = stageRef.current;
      const pip = pipRef.current;
      if (!stage || !pip) return;
      const maxX = Math.max(8, stage.clientWidth - pip.offsetWidth - 8);
      const maxY = Math.max(8, stage.clientHeight - pip.offsetHeight - 8);
      setPipPos((p) => (p ? { x: Math.min(maxX, Math.max(8, p.x)), y: Math.min(maxY, Math.max(8, p.y)) } : null));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [pipPos]);

  const handleSendInvite = async (mType: MeetingType) => {
    setInviteMsg('');
    try {
      const res = await apiFetch<{ invitedCount: number }>('/api/meeting/invite', {
        method: 'POST',
        body: JSON.stringify({ meetingType: mType, audience: 'ALL' }),
      });
      setInviteMsg(`Sent in-app ${mType === 'VIDEO' ? 'Video Call' : 'Voice Call'} invite to ${res.invitedCount} trader(s).`);
    } catch (e) {
      setInviteMsg(e instanceof Error ? e.message : 'Unable to send invite.');
    }
  };

  const handleRetryCameraAndJoin = async () => {
    setRetryingCamera(true);
    try {
      const videoSlotLive = Boolean(videoSlot && (videoSlot.status === 'LIVE' || videoSlot.status === 'LOCKED'));
      const pw = slotPasswords.VIDEO?.trim() || undefined;
      if (!inMeeting) {
        if (videoSlotLive) {
          await joinMeeting(pw, 'VIDEO');
        } else {
          await startMeeting({ meetingType: 'VIDEO', password: pw });
        }
      } else {
        await retryCameraPermission();
      }
    } finally {
      setRetryingCamera(false);
    }
  };

  const handleSwitchCamera = async () => {
    if (switchingCamera) return;
    setSwitchingCamera(true);
    try {
      await switchCamera();
    } finally {
      setSwitchingCamera(false);
    }
  };

  const handlePipPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if ((e.target as HTMLElement | null)?.closest('button, a, input, select, textarea')) return;
    const stage = stageRef.current;
    const pip = pipRef.current;
    if (!stage || !pip) return;
    const stageRect = stage.getBoundingClientRect();
    const pipRect = pip.getBoundingClientRect();
    pipDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: pipRect.left - stageRect.left,
      origY: pipRect.top - stageRect.top,
      moved: false,
    };
  };

  const handlePipPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = pipDragRef.current;
    const stage = stageRef.current;
    const pip = pipRef.current;
    if (!d || d.pointerId !== e.pointerId || !stage || !pip) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 6) return;
      d.moved = true;
      try {
        pip.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore
      }
    }
    const maxX = Math.max(8, stage.clientWidth - pip.offsetWidth - 8);
    const maxY = Math.max(8, stage.clientHeight - pip.offsetHeight - 8);
    setPipPos({
      x: Math.min(maxX, Math.max(8, d.origX + dx)),
      y: Math.min(maxY, Math.max(8, d.origY + dy)),
    });
  };

  const handlePipPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = pipDragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    pipDragRef.current = null;
    try {
      if (pipRef.current?.hasPointerCapture?.(e.pointerId)) {
        pipRef.current.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (d.moved) {
      suppressPipClickUntilRef.current = Date.now() + 250;
    }
  };

  const remoteAudioLabel = remoteAudioBlocked
    ? 'BLOCKED (AUTOPLAY)'
    : rtcStats.inboundAudioPackets > 0 || rtcStats.inboundAudioBytes > 0
    ? `${audioPlaybackState} (${rtcStats.inboundAudioPackets} pkt / ${rtcStats.inboundAudioBytes} B)`
    : rtcStats.remoteAudioTracks > 0
    ? `${audioPlaybackState} · 0 RX PKTS`
    : rtcStats.connectedPeers > 0
    ? `${audioPlaybackState} · NO TRACK`
    : 'WAITING';

  const remoteAudioTone = remoteAudioBlocked
    ? 'text-[#F5D76E] border-[#F5D76E]/50 bg-[#1A1508]'
    : audioPlaybackState === 'PLAYING' && (rtcStats.inboundAudioPackets > 0 || rtcStats.inboundAudioBytes > 0)
    ? 'text-[#00D68F] border-[#00D68F]/40 bg-[#07140F]'
    : rtcStats.inboundAudioPackets > 0 || rtcStats.remoteAudioTracks > 0
    ? 'text-[#F5D76E] border-[#302719] bg-[#080808]'
    : rtcStats.connectedPeers > 0
    ? 'text-[#FF4D5A] border-[#FF4D5A]/40 bg-[#1B0D10]'
    : 'text-[#A6A6A6] border-[#302719] bg-[#080808]';

  const voicePipelineLabel = formatVoiceAudioPipelineLabel(rtcStats.voiceAudioPipelineState);
  const voicePipelineTone =
    rtcStats.voiceAudioPipelineState === 'AUDIO_PLAYING'
      ? 'text-[#00D68F]'
      : rtcStats.voiceAudioPipelineState === 'FAILED'
      ? 'text-[#FF4D5A]'
      : rtcStats.voiceAudioPipelineState === 'MUTED'
      ? 'text-[#F5D76E]'
      : 'text-[#F5D76E]';

  const selfParticipant = meeting?.participants.find((p) => p.traderId === currentUserId) || null;
  const remoteParticipants = meeting?.participants.filter((p) => p.traderId !== currentUserId) || [];

  return (
    <div ref={containerRef} className="space-y-4">
      {/* Two Calling Options Only: Voice Call and Video Call */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {(['VOICE', 'VIDEO'] as MeetingType[]).map((slotType) => {
          const s = slotType === 'VOICE' ? voiceSlot : videoSlot;
          const isLive = s && (s.status === 'LIVE' || s.status === 'LOCKED');
          const isJoinedHere = inMeeting && activeMeetingType === slotType;
          const slotAccess = accessByType?.[slotType];
          const Icon = slotType === 'VIDEO' ? Video : Mic;
          const slotTitle = slotType === 'VIDEO' ? 'Video Call' : 'Voice Call';
          const slotPw = slotPasswords[slotType] || '';
          const requestingVideo = slotType === 'VIDEO' && cameraPermissionState === 'requesting';
          return (
            <div
              key={slotType}
              className={`rounded-lg border p-3.5 space-y-2.5 ${
                isJoinedHere
                  ? 'border-[#D4AF37] bg-[#14120B]'
                  : 'border-[#302719] bg-[#080808]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Icon className="w-4 h-4 text-[#D4AF37]" />
                  <span className="font-display font-bold text-sm text-[#F5F5F5]">
                    {slotTitle}
                  </span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold ${
                    s?.status === 'LOCKED'
                      ? 'border-[#F5D76E]/60 bg-[#F5D76E]/10 text-[#F5D76E]'
                      : isLive
                      ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                      : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                  }`}
                >
                  {s?.status || 'OFFLINE'}
                </span>
              </div>
              <div className="text-[11px] font-mono text-[#A6A6A6]">
                {isLive
                  ? `${s?.totalActiveCount || 0}/${s?.maxParticipants || 50} participants · Host: ${s?.hostName || 'AH Host'}`
                  : slotType === 'VIDEO'
                  ? 'Camera permission is requested first before opening Video Call.'
                  : 'Voice-only call using microphone audio.'}
              </div>

              {!inMeeting && slotAccess?.requiresPassword && (
                <div className="relative">
                  <KeyRound className="w-3.5 h-3.5 text-[#D4AF37] absolute left-2.5 top-2" />
                  <input
                    type="password"
                    value={slotPw}
                    onChange={(e) =>
                      setSlotPasswords((prev) => ({ ...prev, [slotType]: e.target.value }))
                    }
                    placeholder={
                      slotAccess.passwordType === 'STAFF_PASSWORD'
                        ? `Enter ${slotTitle} Staff Password...`
                        : `Enter ${slotTitle} Room Password...`
                    }
                    className="w-full h-8 pl-8 pr-2.5 rounded border border-[#302719] bg-[#050505] text-[11px] font-mono text-[#F5F5F5] focus:outline-none focus:border-[#D4AF37]"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {!inMeeting &&
                  (isLive ? (
                    <button
                      type="button"
                      disabled={
                        joining ||
                        (slotAccess && !slotAccess.allowed) ||
                        (s?.status === 'LOCKED' && !isAdmin)
                      }
                      onClick={() => void joinMeeting(slotPw || undefined, slotType)}
                      className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] font-mono text-xs font-bold disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{requestingVideo ? 'Requesting Camera...' : `Join ${slotTitle}`}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={joining || (slotAccess && !slotAccess.allowed)}
                      onClick={() =>
                        void startMeeting({
                          meetingType: slotType,
                          password: slotPw || undefined,
                        })
                      }
                      className="h-8 px-3 rounded border border-[#D4AF37]/60 bg-[#1A1710] hover:bg-[#D4AF37] hover:text-[#050505] text-[#F5D76E] font-mono text-xs font-bold disabled:opacity-40 cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{requestingVideo ? 'Requesting Camera...' : `Start ${slotTitle}`}</span>
                    </button>
                  ))}
                {isLive && (
                  <button
                    type="button"
                    onClick={() => void handleSendInvite(slotType)}
                    className="h-8 px-2.5 rounded border border-[#302719] bg-[#141414] hover:border-[#D4AF37] text-[#A6A6A6] hover:text-[#F5D76E] font-mono text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Send className="w-3 h-3" />
                    Invite All
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Camera Permission Required / Denied / Permanently Blocked Notice (Pre-Call & In-Call) */}
      {(cameraError || cameraPermissionState === 'denied' || cameraPermissionState === 'unavailable') && (
        <div className="rounded-lg border border-[#FF4D5A]/50 bg-[#1B0D10] p-3.5 text-xs font-mono space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="font-bold text-[#FF4D5A] flex items-center gap-1.5">
                <CameraOff className="w-4 h-4 shrink-0" />
                <span>
                  {cameraPermissionState === 'denied'
                    ? 'CAMERA PERMISSION REQUIRED FOR VIDEO CALL'
                    : 'CAMERA UNAVAILABLE'}
                </span>
              </div>
              <p className="text-[#F5F5F5]/90 leading-relaxed">
                {cameraError ||
                  'Camera permission was denied or blocked. Enable Camera permission in your browser site settings before opening Video Call.'}
              </p>
              {cameraPermissionState === 'denied' && (
                <ul className="text-[11px] text-[#F5D76E]/90 list-disc list-inside space-y-0.5 pt-0.5">
                  <li>Browser Site Settings: Click the lock/tune icon next to the URL → Permissions → Camera → Allow.</li>
                  <li>Mobile / App Settings: Settings → Apps → Browser → Permissions → Camera → Allow.</li>
                </ul>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              disabled={retryingCamera || joining}
              onClick={() => void handleRetryCameraAndJoin()}
              className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${retryingCamera ? 'animate-spin' : ''}`} />
              <span>{inMeeting ? 'Retry Camera Permission' : 'Retry Video Call'}</span>
            </button>
            <span className="text-[10px] text-[#A6A6A6]">
              Voice Call remains available anytime without camera access.
            </span>
          </div>
        </div>
      )}

      {inviteMsg && (
        <div className="text-[11px] font-mono text-[#00D68F] bg-[#00D68F]/10 border border-[#00D68F]/30 rounded px-3 py-1.5">
          {inviteMsg}
        </div>
      )}

      {!inMeeting && callLifecycleStage === 'ENDED' && (
        <div className="rounded-lg border border-[#302719] bg-[#0B0B0D] px-3.5 py-2.5 text-xs font-mono text-[#F5D76E] flex items-center justify-between gap-2">
          <span>Call Ended cleanly.</span>
          <span className="text-[10px] text-[#A6A6A6]">Select Voice Call or Video Call above to start a new call.</span>
        </div>
      )}

      {/* Active Voice Call or Video Call Stage */}
      {inMeeting && meeting && (
        <div className="rounded-lg border border-[#D4AF37]/40 bg-[#050505] p-3.5 space-y-3">
          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#302719] pb-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <span
                className={`px-2 py-0.5 rounded border font-bold inline-flex items-center gap-1 ${
                  callLifecycleStage === 'CONNECTED'
                    ? 'bg-[#00D68F]/15 border-[#00D68F]/40 text-[#00D68F]'
                    : callLifecycleStage === 'FAILED'
                    ? 'bg-[#FF4D5A]/15 border-[#FF4D5A]/50 text-[#FF4D5A]'
                    : callLifecycleStage === 'RECONNECTING'
                    ? 'bg-[#FBBF24]/15 border-[#FBBF24]/50 text-[#FBBF24]'
                    : 'bg-[#D4AF37]/15 border-[#D4AF37]/50 text-[#F5D76E]'
                }`}
              >
                <Radio className="w-3 h-3" />
                {activeMeetingType === 'VIDEO' ? 'VIDEO CALL' : 'VOICE CALL'} ·{' '}
                {formatCallLifecycleLabel(callLifecycleStage).toUpperCase()}
              </span>
              <span className="text-[#A6A6A6] inline-flex items-center gap-1">
                <Users className="w-3 h-3 text-[#D4AF37]" />
                {meeting.totalActiveCount} active
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(callLifecycleStage === 'FAILED' || roomConnectionStatus === 'FAILED') && (
                <button
                  type="button"
                  disabled={retryingConnection}
                  onClick={() => void handleRetryConnection()}
                  className="h-8 px-2.5 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[11px] font-mono font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${retryingConnection ? 'animate-spin' : ''}`} />
                  <span>{retryingConnection ? 'Retrying...' : 'Retry Connection'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void toggleMute()}
                className={`h-8 px-2.5 rounded border text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                  isMuted
                    ? 'border-[#FF4D5A]/60 text-[#FF4D5A]'
                    : 'border-[#00D68F]/60 text-[#00D68F]'
                }`}
              >
                {isMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                <span>{isMuted ? 'Unmute' : 'Mute'}</span>
              </button>

              {activeMeetingType === 'VIDEO' && (
                <>
                  <button
                    type="button"
                    onClick={() => void toggleCamera()}
                    className={`h-8 px-2.5 rounded border text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer ${
                      isVideoMuted
                        ? 'border-[#FF4D5A]/60 text-[#FF4D5A]'
                        : 'border-[#00D68F]/60 text-[#00D68F]'
                    }`}
                  >
                    {isVideoMuted ? (
                      <CameraOff className="w-3.5 h-3.5" />
                    ) : (
                      <Camera className="w-3.5 h-3.5" />
                    )}
                    <span>{isVideoMuted ? 'Cam Off' : 'Cam On'}</span>
                  </button>

                  {canSwitchCamera && (
                    <button
                      type="button"
                      disabled={switchingCamera}
                      onClick={() => void handleSwitchCamera()}
                      title="Switch Front / Back Camera"
                      className="h-8 px-2.5 rounded border border-[#302719] hover:border-[#D4AF37] text-[#F5D76E] text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <SwitchCamera className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Flip Cam</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      setLayoutMode((m) => (m === 'STAGE_PIP' ? 'GALLERY' : 'STAGE_PIP'))
                    }
                    className="h-8 px-2.5 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5D76E] text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Grid className="w-3.5 h-3.5" />
                    <span>{layoutMode === 'STAGE_PIP' ? 'Gallery View' : 'PiP Stage'}</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => void toggleFullscreen()}
                className="h-8 px-2 rounded border border-[#302719] text-[#A6A6A6] hover:text-[#F5F5F5] cursor-pointer"
                title="Toggle fullscreen"
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void leaveMeeting()}
                className="h-8 px-2.5 rounded border border-[#FF4D5A]/60 bg-[#1B0D10] hover:bg-[#FF4D5A]/20 text-[#FF4D5A] text-[11px] font-mono font-bold inline-flex items-center gap-1 cursor-pointer"
              >
                <PhoneOff className="w-3.5 h-3.5" />
                <span>Leave Call</span>
              </button>

              {(isHost || isAdmin) && (
                <button
                  type="button"
                  onClick={() => void endMeeting()}
                  className="h-8 px-2.5 rounded bg-[#FF4D5A] hover:bg-[#FF6B76] text-[#050505] text-[11px] font-mono font-bold cursor-pointer"
                >
                  End Call
                </button>
              )}
            </div>
          </div>

          {/* Live Real-Time WebRTC Diagnostics Grid */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2 text-[10px] font-mono">
            <div className="rounded border border-[#302719] bg-[#080808] px-2.5 py-2 space-y-1">
              <div className="text-[#8C836F]">VOICE PIPELINE</div>
              <div className={`font-bold ${voicePipelineTone}`}>{voicePipelineLabel}</div>
              <div className="text-[#A6A6A6] truncate">
                TX: {rtcStats.outboundAudioPackets} pkt / {rtcStats.outboundAudioBytes} B
              </div>
              <div className="text-[#A6A6A6] truncate">
                Dir: {rtcStats.audioTransceiverDirection || 'none'} · Lvl:{' '}
                {Math.round((rtcStats.localAudioLevel || 0) * 100)}%
              </div>
            </div>

            <div className="rounded border border-[#302719] bg-[#080808] px-2.5 py-2 space-y-1">
              <div className="text-[#8C836F]">LOCAL MIC / CAMERA</div>
              <div className="flex items-center justify-between gap-1">
                <span
                  className={
                    rtcStats.localMicStatus === 'LIVE'
                      ? 'text-[#00D68F] font-bold'
                      : rtcStats.localMicStatus === 'MUTED'
                      ? 'text-[#F5D76E] font-bold'
                      : 'text-[#FF4D5A] font-bold'
                  }
                >
                  MIC: {rtcStats.localMicStatus}
                  {activeMeetingType === 'VIDEO'
                    ? ` · CAM: ${rtcStats.localCameraStatus}`
                    : ''}
                </span>
                {micDiagnostics.permissionState !== 'granted' && (
                  <button
                    type="button"
                    onClick={() => void retryMicrophonePermission()}
                    className="px-1.5 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-bold inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    <RefreshCw className="w-2.5 h-2.5" />
                    Retry
                  </button>
                )}
              </div>
              <div className="text-[#A6A6A6] truncate">
                Track: {rtcStats.audioSenderTrackState || 'none'}
              </div>
              {activeMeetingType === 'VIDEO' &&
                (cameraPermissionState === 'denied' || cameraPermissionState === 'unavailable') && (
                  <button
                    type="button"
                    onClick={() => void retryCameraPermission()}
                    className="px-1.5 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-bold inline-flex items-center gap-0.5 cursor-pointer"
                  >
                    <RefreshCw className="w-2.5 h-2.5" />
                    Retry Cam
                  </button>
                )}
            </div>

            <div className="rounded border border-[#302719] bg-[#080808] px-2.5 py-2 space-y-1">
              <div className="text-[#8C836F]">REMOTE AUDIO / VIDEO</div>
              <div className="font-bold space-y-0.5">
                <div className={rtcStats.remoteAudioReceived ? 'text-[#00D68F]' : 'text-[#A6A6A6]'}>
                  Audio: {rtcStats.remoteAudioReceived ? 'RX OK' : '0 PKTS'} ({rtcStats.inboundAudioPackets} pkt)
                </div>
                <div className="text-[#A6A6A6] font-normal truncate">
                  Tracks: {rtcStats.remoteAudioTracks} · Lvl:{' '}
                  {Math.round((rtcStats.remoteAudioLevel || 0) * 100)}%
                </div>
                {activeMeetingType === 'VIDEO' && (
                  <div className={rtcStats.remoteVideoReceived ? 'text-[#00D68F]' : 'text-[#A6A6A6]'}>
                    Video: {rtcStats.remoteVideoReceived ? 'RX OK' : '0 FRAMES'} ({rtcStats.remoteVideoTracks})
                  </div>
                )}
              </div>
            </div>

            <div className={`rounded border px-2.5 py-2 space-y-1 ${remoteAudioTone}`}>
              <div className="text-[#8C836F]">AUDIO PLAYBACK</div>
              <div className="flex items-center justify-between gap-1">
                <span className="font-bold truncate">{remoteAudioLabel}</span>
                {remoteAudioBlocked && (
                  <button
                    type="button"
                    onClick={() => void enableRemoteAudioPlayback()}
                    className="px-1.5 py-0.5 rounded bg-[#D4AF37] text-[#050505] font-bold inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
                  >
                    <Volume2 className="w-2.5 h-2.5" />
                    Unlock
                  </button>
                )}
              </div>
              {rtcStats.lastAudioPlayError && (
                <div className="text-[#FF4D5A] truncate" title={rtcStats.lastAudioPlayError}>
                  {rtcStats.lastAudioPlayError}
                </div>
              )}
            </div>

            <div className="rounded border border-[#302719] bg-[#080808] px-2.5 py-2 space-y-1">
              <div className="text-[#8C836F]">CONNECTION TYPE / ICE</div>
              <div
                className="text-[#F5F5F5] font-bold truncate"
                title={rtcStats.iceCandidatePair || 'No candidate pair selected'}
              >
                {rtcStats.connectionType} · {rtcStats.webrtcConnectionState} / {rtcStats.iceConnectionState}
              </div>
              <div className="text-[#A6A6A6] truncate">
                {rtcStats.iceCandidatePair || 'NO PAIR'} · Frames: {rtcStats.inboundVideoFrames} ({rtcStats.inboundVideoFramesReceived} rx)
              </div>
            </div>

            <div className="rounded border border-[#302719] bg-[#080808] px-2.5 py-2 space-y-1 col-span-2 md:col-span-1">
              <div className="text-[#8C836F]">LAST ERROR / TURN</div>
              <div
                className={`font-bold truncate ${
                  rtcStats.lastConnectionError ? 'text-[#FF4D5A]' : 'text-[#00D68F]'
                }`}
                title={rtcStats.lastConnectionError || 'None'}
              >
                {rtcStats.lastConnectionError || 'NONE'}
              </div>
              <div className={rtcStats.turnConfigured ? 'text-[#00D68F]' : 'text-[#F5D76E]'}>
                TURN: {rtcStats.turnConfigured ? 'CONFIGURED' : 'NOT CONFIGURED'}
              </div>
            </div>
          </div>

          {!rtcStats.turnConfigured && (
            <div className="rounded-lg border border-[#D4AF37]/40 bg-[#1A1508] px-3 py-2 text-[11px] font-mono text-[#F5D76E] flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[#D4AF37]" />
              <span>
                STUN-only mode: no TURN relay server is configured on this deployment. Calls across mobile data / strict NAT may fail to transmit audio until TURN credentials are configured.
              </span>
            </div>
          )}

          {/* Explicit Failure / Diagnostic Banner with Retry */}
          {(callLifecycleStage === 'FAILED' || roomConnectionStatus === 'FAILED') && (
            <div className="rounded-lg border border-[#FF4D5A]/50 bg-[#1B0D10] p-3 flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
              <div className="space-y-0.5 min-w-0">
                <div className="font-bold text-[#FF4D5A] flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{formatCallLifecycleLabel(callLifecycleStage)}</span>
                </div>
                <div className="text-[11px] text-[#F5F5F5]/85 break-words">
                  {rtcStats.lastConnectionError ||
                    actionError ||
                    'Peer-to-peer connection timed out or ICE relay failed.'}
                </div>
              </div>
              <button
                type="button"
                disabled={retryingConnection}
                onClick={() => void handleRetryConnection()}
                className="h-8 px-3 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${retryingConnection ? 'animate-spin' : ''}`} />
                <span>Retry Connection</span>
              </button>
            </div>
          )}

          {/* VIDEO CALL STAGE: Main Remote Stage + Corner Draggable Own Video PiP (or Gallery View) */}
          {activeMeetingType === 'VIDEO' && (
            layoutMode === 'STAGE_PIP' ? (
              <div
                ref={stageRef}
                className="relative rounded-xl border border-[#302719] bg-[#070709] overflow-hidden min-h-[280px] sm:min-h-[380px] flex flex-col"
              >
                {/* Main Remote Participant Video Area */}
                {remoteParticipants.length === 0 ? (
                  <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3 min-h-[280px] sm:min-h-[380px]">
                    <div className="w-14 h-14 rounded-full border border-[#D4AF37]/40 bg-[#14110A] flex items-center justify-center">
                      <Video className="w-6 h-6 text-[#D4AF37]" />
                    </div>
                    <div className="space-y-1">
                      <div className="font-display text-sm font-bold text-[#F5D76E]">
                        Waiting for other traders to join
                      </div>
                      <div className="text-[11px] font-mono text-[#A6A6A6]">
                        Your live camera preview is visible in the draggable corner PiP window.
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    className={`flex-1 grid gap-2 p-2 min-h-[280px] sm:min-h-[380px] ${
                      remoteParticipants.length === 1
                        ? 'grid-cols-1'
                        : 'grid-cols-1 sm:grid-cols-2'
                    }`}
                  >
                    {remoteParticipants.map((p) => {
                      const stream = remoteVideoStreams[p.traderId] || null;
                      const hasRemoteLiveTrack = Boolean(
                        stream && stream.getVideoTracks().some((t) => t.readyState === 'live')
                      );
                      const remoteFrameReady = Boolean(remoteFrameReadyByTrader[p.traderId]);
                      const showVideo = hasRemoteLiveTrack && remoteFrameReady && !p.videoMuted;
                      return (
                        <div
                          key={p.traderId}
                          className={`relative rounded-lg border overflow-hidden min-h-[240px] sm:min-h-[320px] bg-[#0B0B0D] flex items-center justify-center ${
                            p.speaking ? 'border-[#00D68F]' : 'border-[#302719]'
                          }`}
                        >
                          {hasRemoteLiveTrack && (
                            <StreamVideo
                              stream={stream}
                              muted={true}
                              onFrameReady={(ready) => handleRemoteFrameReady(p.traderId, ready)}
                              className="w-full h-full object-cover"
                            />
                          )}
                          {!showVideo && (
                            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 text-[#A6A6A6] bg-[#0B0B0D] pointer-events-none">
                              {p.avatarUrl ? (
                                <img
                                  src={p.avatarUrl}
                                  alt={p.displayName}
                                  className="w-16 h-16 rounded-full object-cover border border-[#D4AF37]/60"
                                />
                              ) : (
                                <div className="w-16 h-16 rounded-full bg-[#1A1710] border border-[#D4AF37]/40 flex items-center justify-center font-display text-lg font-bold text-[#F5D76E]">
                                  {(p.displayName || 'AH').slice(0, 2).toUpperCase()}
                                </div>
                              )}
                              <span className="text-xs font-mono">
                                {p.videoMuted
                                  ? 'Remote Camera Off'
                                  : callLifecycleStage === 'FAILED'
                                  ? 'Connection Failed'
                                  : 'Establishing remote video...'}
                              </span>
                            </div>
                          )}
                          <div className="absolute top-2 left-2 right-2 flex items-center justify-between text-[10px] font-mono pointer-events-none">
                            <span className="px-2 py-0.5 rounded bg-[#050505]/80 text-[#D4AF37] border border-[#302719]">
                              {p.ahUid}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded bg-[#050505]/80 border border-[#302719] ${
                                p.connectionStatus === 'CONNECTED'
                                  ? 'text-[#00D68F]'
                                  : p.connectionStatus === 'FAILED'
                                  ? 'text-[#FF4D5A]'
                                  : 'text-[#F5D76E]'
                              }`}
                            >
                              {p.connectionStatus}
                            </span>
                          </div>
                          <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between text-[11px] font-mono bg-[#050505]/80 rounded px-2.5 py-1">
                            <span className="text-[#F5F5F5] truncate">
                              {p.displayName} {p.isHost ? '· HOST' : ''}
                            </span>
                            <span
                              className={
                                p.micState === 'MIC_ON' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                              }
                            >
                              {p.micState === 'MIC_ON' ? 'MIC ON' : 'MUTED'}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Corner Draggable Self-Preview PiP Window */}
                <div
                  ref={pipRef}
                  onPointerDown={handlePipPointerDown}
                  onPointerMove={handlePipPointerMove}
                  onPointerUp={handlePipPointerEnd}
                  onPointerCancel={handlePipPointerEnd}
                  onClickCapture={(e) => {
                    if (Date.now() < suppressPipClickUntilRef.current) {
                      e.preventDefault();
                      e.stopPropagation();
                    }
                  }}
                  style={
                    pipPos
                      ? { left: `${pipPos.x}px`, top: `${pipPos.y}px`, touchAction: 'none' }
                      : { right: '12px', bottom: '12px', touchAction: 'none' }
                  }
                  className={`absolute z-20 w-32 sm:w-44 aspect-video rounded-xl border-2 shadow-2xl overflow-hidden bg-[#0E0D0A] select-none cursor-grab active:cursor-grabbing ${
                    isSpeaking && !isMuted ? 'border-[#00D68F]' : 'border-[#D4AF37]/80'
                  }`}
                >
                  {hasLocalLiveVideo ? (
                    <StreamVideo
                      stream={localVideoStream}
                      muted={true}
                      className={`w-full h-full object-cover ${cameraFacing === 'user' ? '-scale-x-100' : ''}`}
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-1 p-2 text-center bg-[#0D0D0D]">
                      <CameraOff className="w-5 h-5 text-[#FF4D5A]" />
                      <span className="text-[9px] font-mono text-[#A6A6A6] leading-tight">
                        {cameraPermissionState === 'denied'
                          ? 'Permission Denied'
                          : isVideoMuted
                          ? 'Camera Off'
                          : 'No Camera'}
                      </span>
                    </div>
                  )}

                  <div className="absolute top-1 left-1 right-1 flex items-center justify-between gap-1 pointer-events-none">
                    <span className="px-1.5 py-0.5 rounded bg-[#050505]/80 text-[9px] font-mono font-bold text-[#F5D76E]">
                      YOU {selfParticipant?.isHost ? '· HOST' : ''}
                    </span>
                    <span
                      className={`px-1 py-0.5 rounded bg-[#050505]/80 text-[8px] font-mono font-bold ${
                        hasLocalLiveVideo ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                      }`}
                    >
                      {hasLocalLiveVideo ? 'LIVE' : 'OFF'}
                    </span>
                  </div>

                  {canSwitchCamera && (
                    <button
                      type="button"
                      disabled={switchingCamera}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleSwitchCamera();
                      }}
                      title="Flip Camera"
                      className="absolute bottom-1 right-1 w-6 h-6 rounded-full bg-[#050505]/85 border border-[#D4AF37]/60 text-[#F5D76E] flex items-center justify-center cursor-pointer"
                    >
                      <SwitchCamera className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {meeting.participants.map((p) => {
                  const isMe = p.traderId === currentUserId;
                  const stream = isMe ? localVideoStream : remoteVideoStreams[p.traderId] || null;
                  const hasRemoteLiveTrack = Boolean(
                    stream && stream.getVideoTracks().some((t) => t.readyState === 'live')
                  );
                  const remoteFrameReady = Boolean(remoteFrameReadyByTrader[p.traderId]);
                  const showVideo = isMe
                    ? hasLocalLiveVideo
                    : hasRemoteLiveTrack && remoteFrameReady && !p.videoMuted;
                  return (
                    <div
                      key={p.traderId}
                      className={`relative rounded-lg border overflow-hidden aspect-video bg-[#0B0B0B] flex items-center justify-center ${
                        p.speaking ? 'border-[#00D68F]' : 'border-[#302719]'
                      }`}
                    >
                      {(isMe ? hasLocalLiveVideo : hasRemoteLiveTrack) && (
                        <StreamVideo
                          stream={stream}
                          muted={true}
                          onFrameReady={
                            isMe ? undefined : (ready) => handleRemoteFrameReady(p.traderId, ready)
                          }
                          className={`w-full h-full object-cover ${
                            isMe && cameraFacing === 'user' ? '-scale-x-100' : ''
                          }`}
                        />
                      )}
                      {!showVideo && (
                        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 text-[#A6A6A6] bg-[#0B0B0B] pointer-events-none">
                          {p.avatarUrl ? (
                            <img
                              src={p.avatarUrl}
                              alt={p.displayName}
                              className="w-12 h-12 rounded-full object-cover border border-[#D4AF37]/60"
                            />
                          ) : (
                            <div className="w-12 h-12 rounded-full bg-[#1A1710] border border-[#D4AF37]/40 flex items-center justify-center font-display font-bold text-[#F5D76E]">
                              {(p.displayName || 'AH').slice(0, 2).toUpperCase()}
                            </div>
                          )}
                          <span className="text-[10px] font-mono">
                            {isMe && cameraPermissionState === 'denied'
                              ? 'Camera Permission Denied'
                              : isMe || p.videoMuted
                              ? 'Camera Off'
                              : callLifecycleStage === 'FAILED'
                              ? 'Connection Failed'
                              : 'Establishing remote video...'}
                          </span>
                        </div>
                      )}
                      <div className="absolute top-2 left-2 right-2 flex items-center justify-between text-[9px] font-mono pointer-events-none">
                        <span className="px-1.5 py-0.5 rounded bg-[#050505]/75 text-[#D4AF37] border border-[#302719]">
                          {p.ahUid}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded bg-[#050505]/75 border border-[#302719] ${
                            p.connectionStatus === 'CONNECTED'
                              ? 'text-[#00D68F]'
                              : p.connectionStatus === 'FAILED'
                              ? 'text-[#FF4D5A]'
                              : 'text-[#F5D76E]'
                          }`}
                        >
                          {p.connectionStatus}
                        </span>
                      </div>
                      <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between text-[10px] font-mono bg-[#050505]/75 rounded px-2 py-1">
                        <span className="text-[#F5F5F5] truncate">
                          {p.displayName} {isMe ? '(You)' : ''} {p.isHost ? '· HOST' : ''}
                        </span>
                        <span
                          className={
                            p.micState === 'MIC_ON' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'
                          }
                        >
                          {p.micState === 'MIC_ON' ? 'MIC ON' : 'MUTED'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}
