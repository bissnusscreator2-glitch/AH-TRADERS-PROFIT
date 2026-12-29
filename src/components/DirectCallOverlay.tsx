import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Camera,
  CameraOff,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneIncoming,
  PhoneOff,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  SILENT_PRIMING_WAV_URI,
  loadRingtoneSettings,
  startRinging,
  stopRinging,
  unlockRingtoneAudio,
} from '../lib/ringtoneEngine';
import { APP_THEME_CHANGE_EVENT, loadAppThemeMode, type AppThemeMode } from '../lib/appTheme';

export interface DirectCallPeer {
  traderId: string;
  displayName: string;
  ahUid?: string;
  avatarUrl?: string;
}

type CallPhase = 'IDLE' | 'OUTGOING' | 'INCOMING' | 'CONNECTING' | 'CONNECTED' | 'ENDED';

interface DirectCallSession {
  callId: string;
  mode: 'VOICE' | 'VIDEO';
  peer: DirectCallPeer;
  isCaller: boolean;
  phase: CallPhase;
  statusNote?: string;
}

interface CallStatsSnapshot {
  iceState: string;
  connState: string;
  candidateType: string;
  rttMs: number | null;
  packetsSent: number;
  packetsReceived: number;
  turnConfigured: boolean;
}

interface DirectCallOverlayProps {
  currentUserId: string;
  sendWsMessage: (msg: { type: string; payload?: unknown }) => boolean;
}

const DEFAULT_ICE: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

function formatMediaError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone/Camera permission blocked. Browser lock icon se Allow karein aur retry karein.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Koi microphone device nahi mila. Headset ya mic connect karein.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone kisi aur app mein use ho raha hai. Close karke retry karein.';
  }
  return err instanceof Error ? err.message : 'Microphone/camera access failed.';
}

export default function DirectCallOverlay({ currentUserId, sendWsMessage }: DirectCallOverlayProps) {
  const [themeMode, setThemeMode] = useState<AppThemeMode>(() => loadAppThemeMode());
  const isLight = themeMode === 'light';

  useEffect(() => {
    const onTheme = () => setThemeMode(loadAppThemeMode());
    window.addEventListener(APP_THEME_CHANGE_EVENT, onTheme);
    window.addEventListener('ah-user-theme-applied', onTheme);
    return () => {
      window.removeEventListener(APP_THEME_CHANGE_EVENT, onTheme);
      window.removeEventListener('ah-user-theme-applied', onTheme);
    };
  }, []);

  const [call, setCall] = useState<DirectCallSession | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [camOff, setCamOff] = useState(false);
  const [speakerVol, setSpeakerVol] = useState(1);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [remoteVideoStream, setRemoteVideoStream] = useState<MediaStream | null>(null);
  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [txLevel, setTxLevel] = useState(0);
  const [rxLevel, setRxLevel] = useState(0);
  const [callStats, setCallStats] = useState<CallStatsSnapshot>({
    iceState: 'new',
    connState: 'new',
    candidateType: 'pending',
    rttMs: null,
    packetsSent: 0,
    packetsReceived: 0,
    turnConfigured: false,
  });

  const callRef = useRef<DirectCallSession | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const remoteVideoElRef = useRef<HTMLVideoElement | null>(null);
  const localVideoElRef = useRef<HTMLVideoElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const backupGainRef = useRef<GainNode | null>(null);
  const backupSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const iceConfigRef = useRef<RTCIceServer[]>(DEFAULT_ICE);
  const turnConfiguredRef = useRef(false);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const ringTimerRef = useRef<number | null>(null);
  const iceRecoveryTimerRef = useRef<number | null>(null);
  const handshakeTimeoutRef = useRef<number | null>(null);
  const iceRetryCountRef = useRef(0);
  const endClearTimerRef = useRef<number | null>(null);
  const connectedSinceRef = useRef<number | null>(null);
  const speakerVolRef = useRef(1);
  const meterTimerRef = useRef<number | null>(null);
  const localAnalyserRef = useRef<AnalyserNode | null>(null);
  const remoteAnalyserRef = useRef<AnalyserNode | null>(null);
  const audioPrimedRef = useRef(false);
  const seenCallSigIdsRef = useRef<Set<string>>(new Set());
  const pendingOfferRef = useRef<{ callId: string; sdp: RTCSessionDescriptionInit } | null>(null);
  const lastIceRestartAtRef = useRef(0);
  const offerRetryTimerRef = useRef<number | null>(null);
  const handledPushCallIdsRef = useRef<Set<string>>(new Set());

  const sendCallSignal = useCallback(
    async (
      type:
        | 'call:invite'
        | 'call:accept'
        | 'call:reject'
        | 'call:cancel'
        | 'call:end'
        | 'call:rtc_offer'
        | 'call:rtc_answer'
        | 'call:rtc_ice',
      payload: Record<string, unknown>
    ): Promise<{ ok: boolean; busy?: boolean; wsDelivered?: number; pushSubsCount?: number }> => {
      const normalized: Record<string, unknown> = { ...payload };
      if ((type === 'call:rtc_offer' || type === 'call:rtc_answer') && normalized.sdp) {
        const s = normalized.sdp as RTCSessionDescription | RTCSessionDescriptionInit | string;
        if (typeof s === 'object' && s && typeof s.type === 'string' && typeof s.sdp === 'string') {
          normalized.sdp = { type: s.type, sdp: s.sdp };
        }
      }
      const wsSent = sendWsMessage({ type, payload: normalized });
      const activePhase = callRef.current?.phase;
      // Mirror ICE candidates over HTTPS while call isn't connected so silent proxy WS stalls never break audio/video
      if (type === 'call:rtc_ice' && wsSent && activePhase === 'CONNECTED') {
        return { ok: true, wsDelivered: 1 };
      }
      try {
        const res = await apiFetch<{ ok?: boolean; busy?: boolean; wsDelivered?: number; pushSubsCount?: number }>(
          '/api/direct-call/signal',
          {
            method: 'POST',
            body: JSON.stringify({ type, payload: normalized }),
          }
        );
        return {
          ok: Boolean(res?.ok),
          busy: Boolean(res?.busy),
          wsDelivered: res?.wsDelivered,
          pushSubsCount: res?.pushSubsCount,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (/busy/i.test(msg)) return { ok: false, busy: true };
        return { ok: wsSent };
      }
    },
    [sendWsMessage]
  );

  useEffect(() => {
    callRef.current = call;
    const isActive = Boolean(call && call.phase !== 'IDLE' && call.phase !== 'ENDED');
    if (typeof window !== 'undefined') {
      (window as unknown as { __ahActiveCall?: boolean }).__ahActiveCall = isActive;
    }
  }, [call]);

  useEffect(() => {
    speakerVolRef.current = speakerVol;
    const el = remoteAudioRef.current;
    if (el) {
      el.volume = speakerVol;
      el.muted = speakerVol <= 0;
    }
    if (backupGainRef.current && audioCtxRef.current && backupGainRef.current.gain.value > 0) {
      backupGainRef.current.gain.setValueAtTime(speakerVol, audioCtxRef.current.currentTime);
    }
  }, [speakerVol]);

  // Call duration clock
  useEffect(() => {
    if (!call || call.phase !== 'CONNECTED') {
      setElapsedSec(0);
      connectedSinceRef.current = null;
      return;
    }
    if (!connectedSinceRef.current) {
      connectedSinceRef.current = Date.now();
    }
    const id = window.setInterval(() => {
      if (connectedSinceRef.current) {
        setElapsedSec(Math.max(0, Math.floor((Date.now() - connectedSinceRef.current) / 1000)));
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [call?.phase, call?.callId]);

  useEffect(() => {
    const el = remoteVideoElRef.current;
    if (el) {
      el.srcObject = remoteVideoStream;
      if (remoteVideoStream) {
        void el.play().catch(() => undefined);
      }
    }
  }, [remoteVideoStream, minimized, call?.phase]);

  useEffect(() => {
    const el = localVideoElRef.current;
    if (el) {
      el.srcObject = localVideoStream;
      if (localVideoStream) {
        void el.play().catch(() => undefined);
      }
    }
  }, [localVideoStream, minimized, call?.phase]);

  const ensureAudioContext = useCallback(() => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioCtx();
        }
        if (audioCtxRef.current.state === 'suspended') {
          void audioCtxRef.current.resume().catch(() => undefined);
        }
        return audioCtxRef.current;
      }
    } catch {
      // ignore
    }
    return null;
  }, []);

  const unlockDirectAudio = useCallback(() => {
    void unlockRingtoneAudio();
    const ctx = ensureAudioContext();
    if (ctx) {
      try {
        const buf = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
      } catch {
        // ignore AudioContext unlock failure
      }
    }
    const el = remoteAudioRef.current as
      | (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> })
      | null;
    if (el) {
      try {
        el.setAttribute('playsinline', 'true');
        el.setAttribute('webkit-playsinline', 'true');
        el.volume = speakerVolRef.current;
        el.muted = false;
        const prefSpeaker = loadRingtoneSettings().preferredSpeakerDeviceId;
        if (prefSpeaker && typeof el.setSinkId === 'function') {
          void el.setSinkId(prefSpeaker).catch(() => undefined);
        }
        // Synchronously prime HTMLAudioElement inside user gesture with valid silent WAV
        if (!el.srcObject && !audioPrimedRef.current) {
          audioPrimedRef.current = true;
          el.src = SILENT_PRIMING_WAV_URI;
          void el.play().catch(() => undefined);
        } else if (el.srcObject) {
          void el.play().then(() => setAudioBlocked(false)).catch(() => undefined);
        }
      } catch {
        // ignore
      }
    }
  }, [ensureAudioContext]);

  const refreshIceConfig = useCallback(async () => {
    try {
      const res = await apiFetch<{ iceServers?: RTCIceServer[]; turnConfigured?: boolean }>('/api/meeting/ice-config');
      if (Array.isArray(res.iceServers) && res.iceServers.length > 0) {
        iceConfigRef.current = res.iceServers;
      }
      turnConfiguredRef.current = Boolean(res.turnConfigured);
      setCallStats((prev) => ({ ...prev, turnConfigured: Boolean(res.turnConfigured) }));
    } catch {
      turnConfiguredRef.current = false;
    }
  }, []);

  const clearRecoveryTimers = useCallback(() => {
    if (ringTimerRef.current !== null) {
      window.clearTimeout(ringTimerRef.current);
      ringTimerRef.current = null;
    }
    if (iceRecoveryTimerRef.current !== null) {
      window.clearTimeout(iceRecoveryTimerRef.current);
      iceRecoveryTimerRef.current = null;
    }
    if (handshakeTimeoutRef.current !== null) {
      window.clearTimeout(handshakeTimeoutRef.current);
      handshakeTimeoutRef.current = null;
    }
  }, []);

  const teardownMediaAndPeer = useCallback(() => {
    stopRinging();
    clearRecoveryTimers();
    if (meterTimerRef.current !== null) {
      window.clearInterval(meterTimerRef.current);
      meterTimerRef.current = null;
    }
    localAnalyserRef.current = null;
    remoteAnalyserRef.current = null;
    iceRetryCountRef.current = 0;

    if (backupSourceRef.current) {
      try {
        backupSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      backupSourceRef.current = null;
    }
    if (backupGainRef.current) {
      try {
        backupGainRef.current.disconnect();
      } catch {
        // ignore
      }
      backupGainRef.current = null;
    }
    if (pcRef.current) {
      try {
        pcRef.current.onicecandidate = null;
        pcRef.current.ontrack = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.oniceconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // ignore
      }
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      localStreamRef.current = null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
      remoteAudioRef.current.removeAttribute('src');
      audioPrimedRef.current = false;
    }
    if (offerRetryTimerRef.current !== null) {
      window.clearTimeout(offerRetryTimerRef.current);
      offerRetryTimerRef.current = null;
    }
    pendingIceRef.current = [];
    pendingOfferRef.current = null;
    lastIceRestartAtRef.current = 0;
    setRemoteVideoStream(null);
    setLocalVideoStream(null);
    setAudioBlocked(false);
    setMicMuted(false);
    setCamOff(false);
    setMinimized(false);
    setTxLevel(0);
    setRxLevel(0);
    setShowDiagnostics(false);
  }, [clearRecoveryTimers]);

  const finishCallWithNotice = useCallback(
    (note: string) => {
      teardownMediaAndPeer();
      if (endClearTimerRef.current !== null) {
        window.clearTimeout(endClearTimerRef.current);
      }
      setCall((prev) => (prev ? { ...prev, phase: 'ENDED', statusNote: note } : null));
      endClearTimerRef.current = window.setTimeout(() => {
        endClearTimerRef.current = null;
        setCall(null);
      }, 2400);
    },
    [teardownMediaAndPeer]
  );

  const attachAnalyser = useCallback(
    (stream: MediaStream, targetRef: React.MutableRefObject<AnalyserNode | null>) => {
      const ctx = ensureAudioContext();
      if (!ctx || stream.getAudioTracks().length === 0) return;
      try {
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        src.connect(analyser);
        targetRef.current = analyser;
      } catch {
        // ignore meter failures
      }
    },
    [ensureAudioContext]
  );

  const attachRemoteAudioStream = useCallback(
    (track: MediaStreamTrack) => {
      const stream = new MediaStream([track]);
      attachAnalyser(stream, remoteAnalyserRef);

      const el = remoteAudioRef.current as
        | (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> })
        | null;
      if (el) {
        el.removeAttribute('src');
        el.srcObject = stream;
        el.volume = speakerVolRef.current;
        el.muted = speakerVolRef.current <= 0;
        const prefSpeaker = loadRingtoneSettings().preferredSpeakerDeviceId;
        if (prefSpeaker && typeof el.setSinkId === 'function') {
          void el.setSinkId(prefSpeaker).catch(() => undefined);
        }
        el.play()
          .then(() => {
            setAudioBlocked(false);
            if (backupGainRef.current && audioCtxRef.current) {
              backupGainRef.current.gain.setValueAtTime(0, audioCtxRef.current.currentTime);
            }
          })
          .catch(() => {
            setAudioBlocked(true);
            try {
              const ctx = ensureAudioContext();
              if (ctx) {
                if (backupSourceRef.current) backupSourceRef.current.disconnect();
                if (backupGainRef.current) backupGainRef.current.disconnect();
                const src = ctx.createMediaStreamSource(stream);
                const gain = ctx.createGain();
                gain.gain.setValueAtTime(speakerVolRef.current, ctx.currentTime);
                src.connect(gain);
                gain.connect(ctx.destination);
                backupSourceRef.current = src;
                backupGainRef.current = gain;
              }
            } catch {
              // fallback unavailable
            }
          });
      }
    },
    [attachAnalyser, ensureAudioContext]
  );

  // Live audio level meter + real WebRTC getStats diagnostics polling during active calls
  useEffect(() => {
    if (!call || call.phase === 'IDLE' || call.phase === 'ENDED') return;
    const readPeak = (analyser: AnalyserNode | null): number => {
      if (!analyser) return 0;
      const arr = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(arr);
      let sum = 0;
      for (let i = 0; i < arr.length; i += 1) sum += arr[i];
      return Math.min(100, Math.round((sum / Math.max(1, arr.length) / 255) * 160));
    };

    const timer = window.setInterval(() => {
      setTxLevel(micMuted ? 0 : readPeak(localAnalyserRef.current));
      setRxLevel(readPeak(remoteAnalyserRef.current));

      const pc = pcRef.current;
      if (!pc) return;
      void pc
        .getStats()
        .then((report) => {
          let packetsSent = 0;
          let packetsReceived = 0;
          let candidateType = 'pending';
          let rttMs: number | null = null;
          let selectedPairId = '';

          report.forEach((stat) => {
            if (stat.type === 'transport' && typeof stat.selectedCandidatePairId === 'string') {
              selectedPairId = stat.selectedCandidatePairId;
            }
            if (stat.type === 'outbound-rtp' && (stat.kind === 'audio' || stat.mediaType === 'audio')) {
              packetsSent += Number(stat.packetsSent || 0);
            }
            if (stat.type === 'inbound-rtp' && (stat.kind === 'audio' || stat.mediaType === 'audio')) {
              packetsReceived += Number(stat.packetsReceived || 0);
            }
          });

          report.forEach((stat) => {
            if (
              stat.type === 'candidate-pair' &&
              ((selectedPairId && stat.id === selectedPairId) || stat.nominated || stat.state === 'succeeded')
            ) {
              if (typeof stat.currentRoundTripTime === 'number') {
                rttMs = Math.round(stat.currentRoundTripTime * 1000);
              }
              const remId = stat.remoteCandidateId as string | undefined;
              const locId = stat.localCandidateId as string | undefined;
              const rem = remId ? report.get(remId) : null;
              const loc = locId ? report.get(locId) : null;
              const ct = String(rem?.candidateType || loc?.candidateType || 'unknown');
              candidateType = ct;
            }
          });

          setCallStats({
            iceState: pc.iceConnectionState,
            connState: pc.connectionState,
            candidateType,
            rttMs,
            packetsSent,
            packetsReceived,
            turnConfigured: turnConfiguredRef.current,
          });
        })
        .catch(() => undefined);
    }, 1000);

    meterTimerRef.current = timer;
    return () => {
      window.clearInterval(timer);
      if (meterTimerRef.current === timer) meterTimerRef.current = null;
    };
  }, [call?.callId, call?.phase, micMuted]);

  const triggerIceRestart = useCallback(
    async (pc: RTCPeerConnection, activeCall: DirectCallSession) => {
      const nowMs = Date.now();
      if (nowMs - lastIceRestartAtRef.current < 4500 || pc.signalingState !== 'stable') return;
      lastIceRestartAtRef.current = nowMs;
      iceRetryCountRef.current += 1;
      setCall((prev) =>
        prev && prev.callId === activeCall.callId
          ? { ...prev, statusNote: 'Reconnecting audio...' }
          : prev
      );
      try {
        pc.restartIce?.();
        const offer = await pc.createOffer({ iceRestart: true });
        await pc.setLocalDescription(offer);
        void sendCallSignal('call:rtc_offer', {
          callId: activeCall.callId,
          targetTraderId: activeCall.peer.traderId,
          sdp: pc.localDescription || offer,
        });
      } catch {
        // ignore transient restart failure
      }
    },
    [sendCallSignal]
  );

  const createPeerForCall = useCallback(
    (activeCall: DirectCallSession, localStream: MediaStream): RTCPeerConnection => {
      if (pcRef.current) {
        try {
          pcRef.current.close();
        } catch {
          // ignore
        }
      }
      const pc = new RTCPeerConnection({
        iceServers: iceConfigRef.current,
        iceCandidatePoolSize: 3,
        bundlePolicy: 'max-bundle',
        rtcpMuxPolicy: 'require',
      });
      pcRef.current = pc;

      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream);
      }

      pc.onicecandidate = (ev) => {
        if (!ev.candidate) return;
        const cur = callRef.current;
        if (!cur) return;
        void sendCallSignal('call:rtc_ice', {
          callId: cur.callId,
          targetTraderId: cur.peer.traderId,
          candidate: ev.candidate.toJSON(),
        });
      };

      pc.ontrack = (ev) => {
        const track = ev.track;
        if (track.kind === 'audio') {
          attachRemoteAudioStream(track);
        } else if (track.kind === 'video') {
          const stream = ev.streams?.[0] || new MediaStream([track]);
          setRemoteVideoStream(stream);
          track.onended = () => setRemoteVideoStream(null);
        }
      };

      const evaluateConn = () => {
        const st = pc.connectionState;
        const ice = pc.iceConnectionState;
        if (st === 'connected' || ice === 'connected' || ice === 'completed') {
          if (iceRecoveryTimerRef.current !== null) {
            window.clearTimeout(iceRecoveryTimerRef.current);
            iceRecoveryTimerRef.current = null;
          }
          if (handshakeTimeoutRef.current !== null) {
            window.clearTimeout(handshakeTimeoutRef.current);
            handshakeTimeoutRef.current = null;
          }
          iceRetryCountRef.current = 0;
          setCall((prev) =>
            prev && prev.callId === activeCall.callId ? { ...prev, phase: 'CONNECTED', statusNote: 'Connected' } : prev
          );
        } else if (st === 'disconnected' || ice === 'disconnected') {
          setCall((prev) =>
            prev && prev.callId === activeCall.callId
              ? { ...prev, statusNote: 'Network interrupted — recovering...' }
              : prev
          );
          if (iceRecoveryTimerRef.current === null && activeCall.isCaller) {
            iceRecoveryTimerRef.current = window.setTimeout(() => {
              iceRecoveryTimerRef.current = null;
              if (pcRef.current === pc && (pc.connectionState === 'disconnected' || pc.iceConnectionState === 'disconnected')) {
                void triggerIceRestart(pc, activeCall);
              }
            }, 3000);
          }
        } else if (st === 'failed' || ice === 'failed') {
          setCall((prev) =>
            prev && prev.callId === activeCall.callId
              ? { ...prev, statusNote: 'Still negotiating network...' }
              : prev
          );
          if (iceRecoveryTimerRef.current === null && activeCall.isCaller) {
            const delayMs = Math.min(8000, 2000 + iceRetryCountRef.current * 1500);
            iceRecoveryTimerRef.current = window.setTimeout(() => {
              iceRecoveryTimerRef.current = null;
              if (
                pcRef.current === pc &&
                pc.connectionState !== 'connected' &&
                pc.iceConnectionState !== 'connected' &&
                pc.iceConnectionState !== 'completed'
              ) {
                void triggerIceRestart(pc, activeCall);
              }
            }, delayMs);
          }
        }
      };

      pc.onconnectionstatechange = evaluateConn;
      pc.oniceconnectionstatechange = evaluateConn;

      return pc;
    },
    [attachRemoteAudioStream, finishCallWithNotice, sendCallSignal, triggerIceRestart]
  );

  const acquireCallMedia = useCallback(
    async (mode: 'VOICE' | 'VIDEO', facing: 'user' | 'environment' = 'user') => {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Browser microphone API unsupported on this HTTP context. Use HTTPS.');
      }
      const prefMicId = loadRingtoneSettings().preferredMicDeviceId;
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(prefMicId ? { deviceId: { ideal: prefMicId } } : {}),
      };

      let stream: MediaStream;
      if (mode === 'VIDEO') {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraints,
            video: {
              width: { ideal: 960 },
              height: { ideal: 720 },
              facingMode: facing,
            },
          });
        } catch (err) {
          const name = err instanceof Error ? err.name : '';
          // Graceful camera-unavailable fallback to voice-only audio so user can still speak!
          if (name === 'NotFoundError' || name === 'OverconstrainedError') {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: audioConstraints,
              video: false,
            });
          } else {
            throw err;
          }
        }
      } else {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: false,
        });
      }

      localStreamRef.current = stream;
      attachAnalyser(stream, localAnalyserRef);

      if (stream.getVideoTracks().length > 0) {
        setLocalVideoStream(new MediaStream(stream.getVideoTracks()));
        setCamOff(false);
      } else {
        setLocalVideoStream(null);
        setCamOff(true);
      }
      return stream;
    },
    [attachAnalyser]
  );

  const startOutgoingCall = useCallback(
    async (peer: DirectCallPeer, mode: 'VOICE' | 'VIDEO') => {
      if (!peer.traderId || peer.traderId === currentUserId) return;
      if (callRef.current && callRef.current.phase !== 'ENDED') return;
      if (endClearTimerRef.current !== null) {
        window.clearTimeout(endClearTimerRef.current);
        endClearTimerRef.current = null;
      }

      unlockDirectAudio();
      await refreshIceConfig();

      const callId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const nextCall: DirectCallSession = {
        callId,
        mode,
        peer,
        isCaller: true,
        phase: 'OUTGOING',
        statusNote: 'Requesting mic & calling...',
      };
      callRef.current = nextCall;
      setCall(nextCall);

      try {
        const stream = await acquireCallMedia(mode, 'user');
        setCall((prev) => (prev && prev.callId === callId ? { ...prev, statusNote: 'Ringing...' } : prev));
        createPeerForCall(nextCall, stream);
        const invRes = await sendCallSignal('call:invite', {
          callId,
          targetTraderId: peer.traderId,
          mode,
        });
        if (!invRes.ok && invRes.busy) {
          finishCallWithNotice('Line busy');
          return;
        }
        if (invRes.wsDelivered === 0) {
          const note =
            invRes.pushSubsCount && invRes.pushSubsCount > 0
              ? 'Ringing (push alert sent to device)...'
              : 'User offline — unke device par Call Alerts OFF hain';
          setCall((prev) =>
            prev && prev.callId === callId && prev.phase === 'OUTGOING' ? { ...prev, statusNote: note } : prev
          );
        }
        ringTimerRef.current = window.setTimeout(() => {
          const cur = callRef.current;
          if (cur && cur.callId === callId && cur.phase === 'OUTGOING') {
            void sendCallSignal('call:cancel', { callId, targetTraderId: cur.peer.traderId });
            finishCallWithNotice('No answer');
          }
        }, 62_000);
      } catch (err) {
        finishCallWithNotice(formatMediaError(err));
      }
    },
    [
      acquireCallMedia,
      createPeerForCall,
      currentUserId,
      finishCallWithNotice,
      refreshIceConfig,
      sendCallSignal,
      unlockDirectAudio,
    ]
  );

  const acceptIncomingCall = useCallback(
    async (asVideo?: boolean) => {
      const cur = callRef.current;
      if (!cur || cur.phase !== 'INCOMING') return;
      stopRinging();
      if (ringTimerRef.current !== null) {
        window.clearTimeout(ringTimerRef.current);
        ringTimerRef.current = null;
      }
      unlockDirectAudio();
      await refreshIceConfig();

      const finalMode: 'VOICE' | 'VIDEO' =
        asVideo ? 'VIDEO' : cur.mode === 'VIDEO' && asVideo !== false ? 'VIDEO' : 'VOICE';
      const updatedCall: DirectCallSession = {
        ...cur,
        mode: finalMode,
        phase: 'CONNECTING',
        statusNote: 'Connecting audio...',
      };
      callRef.current = updatedCall;
      setCall(updatedCall);

      try {
        const stream = await acquireCallMedia(finalMode, 'user');
        const pc = createPeerForCall(updatedCall, stream);
        // Apply any early SDP offer that arrived while the mic permission / stream was opening
        if (pendingOfferRef.current && pendingOfferRef.current.callId === cur.callId) {
          const earlyOffer = pendingOfferRef.current.sdp;
          pendingOfferRef.current = null;
          try {
            await pc.setRemoteDescription(new RTCSessionDescription(earlyOffer));
            const queued = pendingIceRef.current.splice(0, pendingIceRef.current.length);
            for (const cand of queued) {
              await pc.addIceCandidate(cand).catch(() => undefined);
            }
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            void sendCallSignal('call:rtc_answer', {
              callId: cur.callId,
              targetTraderId: cur.peer.traderId,
              sdp: pc.localDescription || answer,
            });
          } catch {
            // Caller retry loop will resend a fresh offer automatically
          }
        }
        await sendCallSignal('call:accept', {
          callId: cur.callId,
          targetTraderId: cur.peer.traderId,
          mode: finalMode,
        });
        handshakeTimeoutRef.current = window.setTimeout(() => {
          const latest = callRef.current;
          if (latest && latest.callId === cur.callId && latest.phase === 'CONNECTING') {
            setCall((prev) =>
              prev && prev.callId === cur.callId
                ? {
                    ...prev,
                    statusNote: 'Still negotiating network...',
                  }
                : prev
            );
          }
        }, 12_000);
      } catch (err) {
        void sendCallSignal('call:reject', {
          callId: cur.callId,
          targetTraderId: cur.peer.traderId,
          reason: 'media_error',
        });
        finishCallWithNotice(formatMediaError(err));
      }
    },
    [
      acquireCallMedia,
      createPeerForCall,
      finishCallWithNotice,
      refreshIceConfig,
      sendCallSignal,
      unlockDirectAudio,
    ]
  );

  const declineIncomingCall = useCallback(() => {
    const cur = callRef.current;
    if (!cur) return;
    stopRinging();
    void sendCallSignal('call:reject', {
      callId: cur.callId,
      targetTraderId: cur.peer.traderId,
      reason: 'declined',
    });
    finishCallWithNotice('Declined');
  }, [finishCallWithNotice, sendCallSignal]);

  const hangupCall = useCallback(() => {
    const cur = callRef.current;
    if (!cur) return;
    stopRinging();
    const msgType = cur.phase === 'OUTGOING' ? 'call:cancel' : 'call:end';
    void sendCallSignal(msgType, { callId: cur.callId, targetTraderId: cur.peer.traderId });
    finishCallWithNotice('Call ended');
  }, [finishCallWithNotice, sendCallSignal]);

  const toggleMic = () => {
    const next = !micMuted;
    setMicMuted(next);
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getAudioTracks()) {
        track.enabled = !next;
      }
    }
  };

  const toggleCam = () => {
    const next = !camOff;
    setCamOff(next);
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getVideoTracks()) {
        track.enabled = !next;
      }
    }
  };

  const switchCamera = async () => {
    const cur = callRef.current;
    const pc = pcRef.current;
    if (!cur || cur.mode !== 'VIDEO' || !pc) return;
    const nextFacing: 'user' | 'environment' = facingMode === 'user' ? 'environment' : 'user';
    try {
      const nextVid = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 960 }, height: { ideal: 720 }, facingMode: nextFacing },
      });
      const newTrack = nextVid.getVideoTracks()[0];
      if (!newTrack) return;
      newTrack.enabled = !camOff;
      const oldTracks = localStreamRef.current?.getVideoTracks() || [];
      for (const t of oldTracks) {
        localStreamRef.current?.removeTrack(t);
        t.stop();
      }
      localStreamRef.current?.addTrack(newTrack);
      setLocalVideoStream(new MediaStream([newTrack]));
      const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) {
        await sender.replaceTrack(newTrack);
      }
      setFacingMode(nextFacing);
    } catch {
      // ignore camera switch error on single-cam devices
    }
  };

  // Start outgoing call listener from NormalChatView
  useEffect(() => {
    const onStart = (ev: Event) => {
      const detail = (ev as CustomEvent<{ peer?: DirectCallPeer; mode?: 'VOICE' | 'VIDEO' }>).detail;
      if (detail?.peer?.traderId) {
        void startOutgoingCall(detail.peer, detail.mode === 'VIDEO' ? 'VIDEO' : 'VOICE');
      }
    };
    window.addEventListener('ah:start-direct-call', onStart);
    return () => window.removeEventListener('ah:start-direct-call', onStart);
  }, [startOutgoingCall]);

  // Direct Call WebSocket signaling dispatcher
  useEffect(() => {
    const flushIce = async (pc: RTCPeerConnection) => {
      const queued = pendingIceRef.current.splice(0, pendingIceRef.current.length);
      for (const cand of queued) {
        try {
          await pc.addIceCandidate(cand);
        } catch {
          // ignore stale candidate
        }
      }
    };

    const onWsEvent = async (ev: Event) => {
      const detail = (ev as CustomEvent<{ type?: string; payload?: Record<string, any> }>).detail;
      if (!detail?.type || detail.type === 'call:noop') return;
      const p = detail.payload || {};
      if (typeof p.sigId === 'string' && p.sigId) {
        if (seenCallSigIdsRef.current.has(p.sigId)) return;
        seenCallSigIdsRef.current.add(p.sigId);
        if (seenCallSigIdsRef.current.size > 400) {
          const oldest = seenCallSigIdsRef.current.values().next().value;
          if (oldest) seenCallSigIdsRef.current.delete(oldest);
        }
      }
      const cur = callRef.current;

      switch (detail.type) {
        case 'call:invite': {
          if (cur && cur.phase !== 'IDLE' && cur.phase !== 'ENDED') {
            if (cur.callId === p.callId) return; // Ignore duplicate invite for the same call
            void sendCallSignal('call:reject', {
              callId: p.callId,
              targetTraderId: p.fromTraderId,
              reason: 'busy',
            });
            return;
          }
          if (endClearTimerRef.current !== null) {
            window.clearTimeout(endClearTimerRef.current);
            endClearTimerRef.current = null;
          }
          const incoming: DirectCallSession = {
            callId: String(p.callId || ''),
            mode: p.mode === 'VIDEO' ? 'VIDEO' : 'VOICE',
            peer: {
              traderId: String(p.fromTraderId || ''),
              displayName: String(p.fromDisplayName || 'Trader'),
              ahUid: p.fromAhUid ? String(p.fromAhUid) : undefined,
              avatarUrl: p.fromAvatarUrl ? String(p.fromAvatarUrl) : undefined,
            },
            isCaller: false,
            phase: 'INCOMING',
            statusNote: p.mode === 'VIDEO' ? 'Incoming video call' : 'Incoming voice call',
          };
          callRef.current = incoming;
          setCall(incoming);
          const rtCfg = loadRingtoneSettings();
          startRinging(rtCfg.callRingtoneId);
          ringTimerRef.current = window.setTimeout(() => {
            const latest = callRef.current;
            if (latest && latest.callId === incoming.callId && latest.phase === 'INCOMING') {
              finishCallWithNotice('Missed call');
            }
          }, 62_000);
          break;
        }
        case 'call:accept': {
          if (!cur || cur.callId !== p.callId || !cur.isCaller) return;
          stopRinging();
          if (ringTimerRef.current !== null) {
            window.clearTimeout(ringTimerRef.current);
            ringTimerRef.current = null;
          }
          const connecting: DirectCallSession = { ...cur, phase: 'CONNECTING', statusNote: 'Connecting audio...' };
          callRef.current = connecting;
          setCall(connecting);
          const pc = pcRef.current;
          if (pc) {
            const sendOfferWithRetry = async () => {
              if (!pcRef.current || pcRef.current !== pc) return;
              if (pc.remoteDescription && (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected')) {
                return;
              }
              if (pc.signalingState === 'have-local-offer' && pc.localDescription && !pc.remoteDescription) {
                void sendCallSignal('call:rtc_offer', {
                  callId: cur.callId,
                  targetTraderId: cur.peer.traderId,
                  sdp: pc.localDescription,
                });
              } else if (pc.signalingState === 'stable') {
                try {
                  let offer: RTCSessionDescriptionInit;
                  try {
                    offer = await pc.createOffer({
                      offerToReceiveAudio: true,
                      offerToReceiveVideo: cur.mode === 'VIDEO',
                    });
                  } catch {
                    offer = await pc.createOffer();
                  }
                  await pc.setLocalDescription(offer);
                  void sendCallSignal('call:rtc_offer', {
                    callId: cur.callId,
                    targetTraderId: cur.peer.traderId,
                    sdp: pc.localDescription || offer,
                  });
                } catch {
                  // Keep retrying instead of killing the call
                }
              }
              if (offerRetryTimerRef.current !== null) window.clearTimeout(offerRetryTimerRef.current);
              offerRetryTimerRef.current = window.setTimeout(() => {
                offerRetryTimerRef.current = null;
                const latest = callRef.current;
                if (
                  latest &&
                  latest.callId === cur.callId &&
                  latest.phase === 'CONNECTING' &&
                  pcRef.current === pc &&
                  !pc.remoteDescription
                ) {
                  void sendOfferWithRetry();
                }
              }, 2600);
            };
            void sendOfferWithRetry();
          }
          break;
        }
        case 'call:reject': {
          if (!cur || cur.callId !== p.callId) return;
          const reason = p.reason === 'busy' ? 'User is in another call' : 'Call declined';
          finishCallWithNotice(reason);
          break;
        }
        case 'call:cancel':
        case 'call:end': {
          if (!cur || cur.callId !== p.callId) return;
          finishCallWithNotice(detail.type === 'call:cancel' ? 'Caller cancelled' : 'Call ended');
          break;
        }
        case 'call:busy': {
          if (!cur || cur.callId !== p.callId) return;
          finishCallWithNotice('Line busy');
          break;
        }
        case 'call:rtc_offer': {
          if (!cur || cur.callId !== p.callId || !p.sdp) return;
          const pc = pcRef.current;
          if (!pc) {
            // Buffer offer arriving while callee's mic/camera is still opening after clicking Answer
            pendingOfferRef.current = { callId: String(p.callId), sdp: p.sdp as RTCSessionDescriptionInit };
            return;
          }
          if (
            cur.phase === 'CONNECTED' &&
            (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed')
          ) {
            return;
          }
          try {
            if (pc.signalingState === 'have-local-offer') {
              await pc.setLocalDescription({ type: 'rollback' }).catch(() => undefined);
            }
            await pc.setRemoteDescription(new RTCSessionDescription(p.sdp));
            await flushIce(pc);
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            void sendCallSignal('call:rtc_answer', {
              callId: cur.callId,
              targetTraderId: cur.peer.traderId,
              sdp: pc.localDescription || answer,
            });
          } catch {
            // ignore duplicate/stale offer race
          }
          break;
        }
        case 'call:rtc_answer': {
          if (!cur || cur.callId !== p.callId || !pcRef.current) return;
          const pc = pcRef.current;
          if (p.sdp && pc.signalingState === 'have-local-offer') {
            try {
              await pc.setRemoteDescription(new RTCSessionDescription(p.sdp));
              await flushIce(pc);
            } catch {
              // ignore duplicate answer
            }
          }
          break;
        }
        case 'call:rtc_ice': {
          if (!cur || cur.callId !== p.callId || !pcRef.current || !p.candidate) return;
          const pc = pcRef.current;
          if (pc.remoteDescription) {
            try {
              await pc.addIceCandidate(p.candidate);
            } catch {
              // ignore candidate error
            }
          } else {
            pendingIceRef.current.push(p.candidate);
          }
          break;
        }
      }
    };

    window.addEventListener('ah-direct-call-ws', onWsEvent as EventListener);
    // Adaptive HTTP mailbox poller so incoming calls & WebRTC offers still arrive if WS blips on PC/mobile
    let active = true;
    let timer = 0;
    const poll = async () => {
      if (!active || !currentUserId) return;
      try {
        const res = await apiFetch<{ signals?: Array<{ sigId?: string; type: string; payload: Record<string, unknown> }> }>(
          '/api/direct-call/signals'
        );
        if (active && Array.isArray(res?.signals)) {
          for (const pkt of res.signals) {
            if (pkt?.type && pkt?.payload) {
              window.dispatchEvent(
                new CustomEvent('ah-direct-call-ws', {
                  detail: { type: pkt.type, payload: { ...pkt.payload, sigId: pkt.sigId || pkt.payload.sigId } },
                })
              );
            }
          }
        }
      } catch {
        // ignore transient poll failure
      } finally {
        if (active) {
          const phase = callRef.current?.phase;
          const delayMs = phase === 'OUTGOING' || phase === 'INCOMING' || phase === 'CONNECTING' ? 900 : 2500;
          timer = window.setTimeout(() => void poll(), delayMs);
        }
      }
    };
    timer = window.setTimeout(() => void poll(), 1200);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener('ah-direct-call-ws', onWsEvent as EventListener);
    };
  }, [currentUserId, finishCallWithNotice, sendCallSignal]);

  useEffect(() => {
    return () => {
      teardownMediaAndPeer();
    };
  }, [teardownMediaAndPeer]);

  // Wake up / auto-answer / decline incoming calls when opened from an OS Push Notification
  useEffect(() => {
    if (!currentUserId) return;

    const handlePendingCall = async (targetCallId?: string, action?: string) => {
      try {
        const res = await apiFetch<{
          pending?: {
            callId: string;
            mode: 'VOICE' | 'VIDEO';
            fromTraderId: string;
            fromDisplayName: string;
            fromAhUid?: string;
            fromAvatarUrl?: string;
          } | null;
        }>('/api/direct-call/pending');
        const pending = res?.pending;
        if (!pending) return;
        if (targetCallId && pending.callId !== targetCallId) return;
        if (action === 'decline') {
          void sendCallSignal('call:reject', {
            callId: pending.callId,
            targetTraderId: pending.fromTraderId,
            reason: 'declined',
          });
          if (callRef.current?.callId === pending.callId) {
            finishCallWithNotice('Declined');
          }
          return;
        }
        const cur = callRef.current;
        if (!cur || cur.phase === 'IDLE' || cur.phase === 'ENDED') {
          const incoming: DirectCallSession = {
            callId: pending.callId,
            mode: pending.mode === 'VIDEO' ? 'VIDEO' : 'VOICE',
            peer: {
              traderId: pending.fromTraderId,
              displayName: pending.fromDisplayName || 'Trader',
              ahUid: pending.fromAhUid || undefined,
              avatarUrl: pending.fromAvatarUrl || undefined,
            },
            isCaller: false,
            phase: 'INCOMING',
            statusNote: pending.mode === 'VIDEO' ? 'Incoming video call' : 'Incoming voice call',
          };
          callRef.current = incoming;
          setCall(incoming);
          if (action === 'accept') {
            if (!handledPushCallIdsRef.current.has(pending.callId)) {
              handledPushCallIdsRef.current.add(pending.callId);
              void acceptIncomingCall(pending.mode === 'VIDEO');
            }
          } else {
            const rtCfg = loadRingtoneSettings();
            startRinging(rtCfg.callRingtoneId);
          }
        } else if (cur.callId === pending.callId && cur.phase === 'INCOMING' && action === 'accept') {
          if (!handledPushCallIdsRef.current.has(pending.callId)) {
            handledPushCallIdsRef.current.add(pending.callId);
            void acceptIncomingCall(cur.mode === 'VIDEO');
          }
        }
      } catch {
        // ignore transient pending call check failure
      }
    };

    try {
      const url = new URL(window.location.href);
      const qCallId = url.searchParams.get('callId') || '';
      const qAction = url.searchParams.get('callAction') || '';
      if (qCallId) {
        url.searchParams.delete('callId');
        url.searchParams.delete('callAction');
        url.searchParams.delete('callMode');
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
        void handlePendingCall(qCallId, qAction || 'accept');
      } else {
        void handlePendingCall();
      }
    } catch {
      void handlePendingCall();
    }

    const onPushAction = (ev: Event) => {
      const detail = (ev as CustomEvent<{ callId?: string; action?: string }>).detail;
      if (detail?.callId) {
        void handlePendingCall(detail.callId, detail.action || 'accept');
      }
    };
    const onVis = () => {
      if (!document.hidden) {
        void handlePendingCall();
      }
    };
    window.addEventListener('ah:push-call-action', onPushAction);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('ah:push-call-action', onPushAction);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [acceptIncomingCall, currentUserId, finishCallWithNotice, sendCallSignal]);

  const fmtTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const isLargeVideoStage = Boolean(
    call && call.mode === 'VIDEO' && call.phase !== 'INCOMING' && call.phase !== 'ENDED'
  );

  return (
    <>
      {/* Persistent mobile-unlocked remote audio sink (never display:none so Safari/Android keeps decoding!) */}
      <audio
        ref={remoteAudioRef}
        playsInline
        autoPlay
        style={{
          position: 'fixed',
          width: 1,
          height: 1,
          opacity: 0.001,
          pointerEvents: 'none',
          bottom: 0,
          left: 0,
        }}
      />

      {call && minimized && call.phase !== 'INCOMING' && (
        <div
          className={`fixed bottom-20 right-4 z-[85] rounded-2xl border px-3.5 py-2.5 shadow-2xl flex items-center gap-3 ${
            isLight
              ? 'bg-[#FFFDF6] border-[#D4AF37] text-[#1A160B]'
              : 'bg-[#12100B] border-[#D4AF37]/70 text-[#F5F5F5]'
          }`}
        >
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              call.phase === 'CONNECTED' ? 'bg-[#00D68F] animate-pulse' : 'bg-[#D4AF37] animate-pulse'
            }`}
          />
          <div className="min-w-0">
            <div className="text-xs font-bold truncate max-w-[140px]">{call.peer.displayName}</div>
            <div className="text-[10px] font-mono text-[#D4AF37]">
              {call.phase === 'CONNECTED' ? fmtTimer(elapsedSec) : call.statusNote || call.phase}
            </div>
          </div>
          <button
            type="button"
            onClick={toggleMic}
            title={micMuted ? 'Unmute mic' : 'Mute mic'}
            className="w-8 h-8 rounded-full border border-[#D4AF37]/40 flex items-center justify-center cursor-pointer"
          >
            {micMuted ? <MicOff className="w-3.5 h-3.5 text-[#FF4D5A]" /> : <Mic className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => setMinimized(false)}
            title="Expand call"
            className="w-8 h-8 rounded-full border border-[#D4AF37]/40 flex items-center justify-center cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={hangupCall}
            title="End call"
            className="w-8 h-8 rounded-full bg-[#FF4D5A] text-white flex items-center justify-center cursor-pointer"
          >
            <PhoneOff className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {call && (!minimized || call.phase === 'INCOMING') && (
        <div className="fixed inset-0 z-[85] bg-black/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
          <div
            className={`rounded-2xl border overflow-hidden shadow-2xl flex flex-col ${
              isLargeVideoStage
                ? 'w-[96vw] sm:w-[84vw] max-w-5xl h-[86dvh] sm:h-[84dvh]'
                : 'w-full max-w-md'
            } ${
              isLight
                ? 'bg-[#FFFDF6] border-[#D4AF37] text-[#1A160B]'
                : 'bg-[#0D0D0D] border-[#D4AF37]/60 text-[#F5F5F5]'
            }`}
          >
            {/* Header Bar */}
            <div className="px-4 py-2.5 border-b border-[#302719]/40 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 text-xs font-mono text-[#D4AF37] font-bold min-w-0">
                <PhoneIncoming className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  {call.mode === 'VIDEO' ? '1-ON-1 VIDEO CALL' : '1-ON-1 VOICE CALL'} · {call.peer.displayName}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {call.phase !== 'INCOMING' && call.phase !== 'ENDED' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowDiagnostics((v) => !v)}
                      className="p-1.5 rounded hover:bg-[#D4AF37]/15 cursor-pointer text-[#D4AF37]"
                      title="Connection diagnostics"
                    >
                      <Activity className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setMinimized(true)}
                      className="p-1.5 rounded hover:bg-[#D4AF37]/15 cursor-pointer"
                      title="Minimize to terminal"
                    >
                      <Minimize2 className="w-4 h-4" />
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Body */}
            <div className={`p-3 sm:p-5 flex-1 min-h-0 flex flex-col justify-between gap-3 ${isLargeVideoStage ? 'overflow-hidden' : ''}`}>
              {isLargeVideoStage ? (
                <div className="relative flex-1 min-h-0 rounded-xl overflow-hidden bg-black border border-[#302719]">
                  {remoteVideoStream ? (
                    <video
                      ref={remoteVideoElRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-xs text-[#A6A6A6] font-mono p-4 text-center">
                      <div className="w-16 h-16 rounded-full border-2 border-[#D4AF37] bg-[#1A1710] overflow-hidden flex items-center justify-center text-xl font-bold text-[#F5D76E]">
                        {call.peer.avatarUrl ? (
                          <img src={call.peer.avatarUrl} alt={call.peer.displayName} className="w-full h-full object-cover" />
                        ) : (
                          call.peer.displayName.slice(0, 1).toUpperCase()
                        )}
                      </div>
                      <span>Waiting for {call.peer.displayName}&apos;s live video...</span>
                    </div>
                  )}

                  {localVideoStream && !camOff && (
                    <video
                      ref={localVideoElRef}
                      autoPlay
                      playsInline
                      muted
                      className="absolute bottom-3 right-3 w-28 sm:w-44 aspect-[3/4] sm:aspect-video rounded-xl object-cover border-2 border-[#D4AF37] shadow-xl bg-[#050505]"
                    />
                  )}
                </div>
              ) : (
                <div className="flex flex-col items-center text-center py-3 space-y-2.5">
                  <div className="w-20 h-20 rounded-full border-2 border-[#D4AF37] bg-[#1A1710] overflow-hidden flex items-center justify-center text-2xl font-bold text-[#F5D76E]">
                    {call.peer.avatarUrl ? (
                      <img src={call.peer.avatarUrl} alt={call.peer.displayName} className="w-full h-full object-cover" />
                    ) : (
                      call.peer.displayName.slice(0, 1).toUpperCase()
                    )}
                  </div>
                  <div className="text-lg font-bold">{call.peer.displayName}</div>
                  {call.peer.ahUid && <div className="text-[11px] font-mono text-[#D4AF37]">{call.peer.ahUid}</div>}
                </div>
              )}

              {/* Live Connection State + TX/RX Audio Meters */}
              <div className="space-y-2 shrink-0">
                <div className="flex flex-wrap items-center justify-center gap-2 text-xs font-mono">
                  {call.phase === 'CONNECTED' ? (
                    <span className="px-3 py-1 rounded-full bg-[#00D68F]/15 text-[#00D68F] font-bold">
                      CONNECTED · {fmtTimer(elapsedSec)}
                    </span>
                  ) : (
                    <span className="px-3 py-1 rounded-full bg-[#D4AF37]/15 text-[#D4AF37] font-bold">
                      {call.statusNote || call.phase}
                    </span>
                  )}

                  {call.phase !== 'INCOMING' && call.phase !== 'ENDED' && (
                    <div className="flex items-center gap-2 text-[10px] text-[#A6A6A6]">
                      <span className="inline-flex items-center gap-1">
                        MIC
                        <span className="w-10 h-1.5 rounded-full bg-[#222] overflow-hidden inline-block">
                          <span
                            className="block h-full bg-[#00D68F] transition-all duration-75"
                            style={{ width: `${Math.max(4, txLevel)}%` }}
                          />
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        RX
                        <span className="w-10 h-1.5 rounded-full bg-[#222] overflow-hidden inline-block">
                          <span
                            className="block h-full bg-[#D4AF37] transition-all duration-75"
                            style={{ width: `${Math.max(4, rxLevel)}%` }}
                          />
                        </span>
                      </span>
                    </div>
                  )}
                </div>

                {showDiagnostics && (
                  <div className="p-2.5 rounded-lg border border-[#302719] bg-[#080808] text-[10px] font-mono text-[#C8C8C8] grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                    <div>ICE: <span className="text-[#F5D76E]">{callStats.iceState}</span></div>
                    <div>Path: <span className="text-[#F5D76E]">{callStats.candidateType}</span></div>
                    <div>Relay: <span className={callStats.turnConfigured ? 'text-[#00D68F]' : 'text-[#F5D76E]'}>{callStats.turnConfigured ? 'TURN READY' : 'STUN ONLY'}</span></div>
                    <div>TX/RX: <span className="text-[#F5D76E]">{callStats.packetsSent}/{callStats.packetsReceived}</span></div>
                  </div>
                )}

                {audioBlocked && (
                  <button
                    type="button"
                    onClick={() => {
                      unlockDirectAudio();
                      if (remoteAudioRef.current?.srcObject) {
                        void remoteAudioRef.current.play().then(() => setAudioBlocked(false)).catch(() => undefined);
                      }
                    }}
                    className="w-full py-2 rounded-lg bg-[#D4AF37] text-[#050505] text-xs font-bold cursor-pointer"
                  >
                    Tap Here to Unmute Remote Voice / Call Audio
                  </button>
                )}

                {call.phase === 'INCOMING' ? (
                  <div className="flex items-center justify-center gap-4 pt-1">
                    <button
                      type="button"
                      onClick={declineIncomingCall}
                      className="h-12 px-5 rounded-full bg-[#FF4D5A] hover:bg-[#FF6470] text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                    >
                      <PhoneOff className="w-4 h-4" />
                      <span>Decline</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void acceptIncomingCall(call.mode === 'VIDEO')}
                      className="h-12 px-6 rounded-full bg-[#00D68F] hover:bg-[#19E8A4] text-[#050505] text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                    >
                      <Phone className="w-4 h-4" />
                      <span>{call.mode === 'VIDEO' ? 'Answer Video' : 'Answer Audio'}</span>
                    </button>
                  </div>
                ) : (
                  call.phase !== 'ENDED' && (
                    <div className="space-y-2.5 pt-1">
                      <div className="flex items-center justify-center gap-2.5 flex-wrap">
                        <button
                          type="button"
                          onClick={toggleMic}
                          className={`h-11 px-4 rounded-full border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                            micMuted
                              ? 'border-[#FF4D5A] bg-[#FF4D5A]/15 text-[#FF4D5A]'
                              : 'border-[#D4AF37]/50 hover:border-[#D4AF37]'
                          }`}
                        >
                          {micMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                          <span>{micMuted ? 'Unmute' : 'Mute'}</span>
                        </button>

                        {call.mode === 'VIDEO' && (
                          <>
                            <button
                              type="button"
                              onClick={toggleCam}
                              className={`h-11 px-4 rounded-full border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                                camOff
                                  ? 'border-[#FF4D5A] bg-[#FF4D5A]/15 text-[#FF4D5A]'
                                  : 'border-[#D4AF37]/50 hover:border-[#D4AF37]'
                              }`}
                            >
                              {camOff ? <CameraOff className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
                              <span>{camOff ? 'Cam Off' : 'Cam On'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void switchCamera()}
                              className="h-11 px-3 rounded-full border border-[#D4AF37]/50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                              title="Switch front/back camera"
                            >
                              <RefreshCw className="w-4 h-4" />
                              <span>Flip</span>
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          onClick={hangupCall}
                          className="h-11 px-5 rounded-full bg-[#FF4D5A] hover:bg-[#FF6470] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <PhoneOff className="w-4 h-4" />
                          <span>End</span>
                        </button>
                      </div>

                      <div className="flex items-center gap-2 px-3 max-w-md mx-auto">
                        <button
                          type="button"
                          onClick={() => setSpeakerVol((v) => (v > 0 ? 0 : 1))}
                          className="p-1 cursor-pointer"
                          title={speakerVol > 0 ? 'Mute speaker' : 'Unmute speaker'}
                        >
                          {speakerVol > 0 ? (
                            <Volume2 className="w-4 h-4 text-[#D4AF37]" />
                          ) : (
                            <VolumeX className="w-4 h-4 text-[#FF4D5A]" />
                          )}
                        </button>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          value={speakerVol}
                          onChange={(e) => setSpeakerVol(Number(e.target.value))}
                          aria-label="Speaker volume"
                          className="flex-1 accent-[#D4AF37]"
                        />
                      </div>
                    </div>
                  )
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
