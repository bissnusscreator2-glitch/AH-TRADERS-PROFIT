import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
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

interface DirectCallOverlayProps {
  currentUserId: string;
  sendWsMessage: (msg: { type: string; payload?: unknown }) => boolean;
}

const DEFAULT_ICE: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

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
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const ringTimerRef = useRef<number | null>(null);
  const endClearTimerRef = useRef<number | null>(null);
  const connectedSinceRef = useRef<number | null>(null);
  const speakerVolRef = useRef(1);

  useEffect(() => {
    callRef.current = call;
    const isActive = Boolean(call && call.phase !== 'IDLE' && call.phase !== 'ENDED');
    if (typeof window !== 'undefined') {
      (window as unknown as { __ahActiveCall?: boolean }).__ahActiveCall = isActive;
    }
  }, [call]);

  useEffect(() => {
    speakerVolRef.current = speakerVol;
    if (remoteAudioRef.current) {
      remoteAudioRef.current.volume = speakerVol;
      remoteAudioRef.current.muted = speakerVol <= 0;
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
    if (remoteVideoElRef.current) {
      remoteVideoElRef.current.srcObject = remoteVideoStream;
    }
  }, [remoteVideoStream, minimized]);

  useEffect(() => {
    if (localVideoElRef.current) {
      localVideoElRef.current.srcObject = localVideoStream;
    }
  }, [localVideoStream, minimized]);

  const unlockDirectAudio = useCallback(() => {
    unlockRingtoneAudio();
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
        const buf = audioCtxRef.current.createBuffer(1, 1, 22050);
        const src = audioCtxRef.current.createBufferSource();
        src.buffer = buf;
        src.connect(audioCtxRef.current.destination);
        src.start(0);
      }
    } catch {
      // ignore AudioContext unlock failure
    }
    const el = remoteAudioRef.current;
    if (el) {
      try {
        el.setAttribute('playsinline', 'true');
        el.setAttribute('webkit-playsinline', 'true');
        el.volume = speakerVolRef.current;
        el.muted = false;
        // Synchronous play gesture priming on mobile Safari / Android Chrome
        if (!el.srcObject) {
          void el.play().catch(() => undefined);
        }
      } catch {
        // ignore
      }
    }
  }, []);

  const refreshIceConfig = useCallback(async () => {
    try {
      const res = await apiFetch<{ iceServers?: RTCIceServer[] }>('/api/meeting/ice-config');
      if (Array.isArray(res.iceServers) && res.iceServers.length > 0) {
        iceConfigRef.current = res.iceServers;
      }
    } catch {
      // keep default STUN servers
    }
  }, []);

  const teardownMediaAndPeer = useCallback(() => {
    stopRinging();
    if (ringTimerRef.current !== null) {
      window.clearTimeout(ringTimerRef.current);
      ringTimerRef.current = null;
    }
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
    }
    pendingIceRef.current = [];
    setRemoteVideoStream(null);
    setLocalVideoStream(null);
    setAudioBlocked(false);
    setMicMuted(false);
    setCamOff(false);
    setMinimized(false);
  }, []);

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
      }, 2200);
    },
    [teardownMediaAndPeer]
  );

  const attachRemoteAudioStream = useCallback((track: MediaStreamTrack) => {
    const stream = new MediaStream([track]);
    const el = remoteAudioRef.current;
    if (el) {
      el.srcObject = stream;
      el.volume = speakerVolRef.current;
      el.muted = speakerVolRef.current <= 0;
      el.play()
        .then(() => {
          setAudioBlocked(false);
          if (backupGainRef.current && audioCtxRef.current) {
            backupGainRef.current.gain.setValueAtTime(0, audioCtxRef.current.currentTime);
          }
        })
        .catch(() => {
          // Engage WebAudio fallback routing immediately when mobile HTMLAudioElement autoplay blocks
          setAudioBlocked(true);
          try {
            const ctx = audioCtxRef.current;
            if (ctx) {
              if (ctx.state === 'suspended') {
                void ctx.resume().catch(() => undefined);
              }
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
  }, []);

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
        iceCandidatePoolSize: 2,
      });
      pcRef.current = pc;

      for (const track of localStream.getTracks()) {
        pc.addTrack(track, localStream);
      }

      pc.onicecandidate = (ev) => {
        if (!ev.candidate) return;
        const cur = callRef.current;
        if (!cur) return;
        sendWsMessage({
          type: 'call:rtc_ice',
          payload: {
            callId: cur.callId,
            targetTraderId: cur.peer.traderId,
            candidate: ev.candidate.toJSON(),
          },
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

      pc.onconnectionstatechange = () => {
        const st = pc.connectionState;
        if (st === 'connected') {
          setCall((prev) =>
            prev && prev.callId === activeCall.callId ? { ...prev, phase: 'CONNECTED', statusNote: 'Connected' } : prev
          );
        } else if (st === 'failed') {
          finishCallWithNotice('Connection lost');
          sendWsMessage({
            type: 'call:end',
            payload: { callId: activeCall.callId, targetTraderId: activeCall.peer.traderId },
          });
        }
      };

      return pc;
    },
    [attachRemoteAudioStream, finishCallWithNotice, sendWsMessage]
  );

  const acquireCallMedia = useCallback(async (mode: 'VOICE' | 'VIDEO', facing: 'user' | 'environment' = 'user') => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video:
        mode === 'VIDEO'
          ? {
              width: { ideal: 640 },
              height: { ideal: 480 },
              facingMode: facing,
            }
          : false,
    });
    localStreamRef.current = stream;
    if (mode === 'VIDEO' && stream.getVideoTracks().length > 0) {
      setLocalVideoStream(new MediaStream(stream.getVideoTracks()));
      setCamOff(false);
    } else {
      setLocalVideoStream(null);
      setCamOff(true);
    }
    return stream;
  }, []);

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
        statusNote: 'Calling...',
      };
      setCall(nextCall);

      try {
        const stream = await acquireCallMedia(mode, 'user');
        createPeerForCall(nextCall, stream);
        sendWsMessage({
          type: 'call:invite',
          payload: {
            callId,
            targetTraderId: peer.traderId,
            mode,
          },
        });
        ringTimerRef.current = window.setTimeout(() => {
          const cur = callRef.current;
          if (cur && cur.callId === callId && cur.phase === 'OUTGOING') {
            sendWsMessage({
              type: 'call:cancel',
              payload: { callId, targetTraderId: cur.peer.traderId },
            });
            finishCallWithNotice('No answer');
          }
        }, 45_000);
      } catch (err) {
        finishCallWithNotice(err instanceof Error ? err.message : 'Microphone/camera access denied');
      }
    },
    [acquireCallMedia, createPeerForCall, currentUserId, finishCallWithNotice, refreshIceConfig, sendWsMessage, unlockDirectAudio]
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

      const finalMode: 'VOICE' | 'VIDEO' = asVideo ? 'VIDEO' : cur.mode === 'VIDEO' && asVideo !== false ? 'VIDEO' : 'VOICE';
      const updatedCall: DirectCallSession = {
        ...cur,
        mode: finalMode,
        phase: 'CONNECTING',
        statusNote: 'Connecting...',
      };
      setCall(updatedCall);

      try {
        const stream = await acquireCallMedia(finalMode, 'user');
        createPeerForCall(updatedCall, stream);
        sendWsMessage({
          type: 'call:accept',
          payload: {
            callId: cur.callId,
            targetTraderId: cur.peer.traderId,
            mode: finalMode,
          },
        });
      } catch (err) {
        sendWsMessage({
          type: 'call:reject',
          payload: { callId: cur.callId, targetTraderId: cur.peer.traderId, reason: 'media_error' },
        });
        finishCallWithNotice(err instanceof Error ? err.message : 'Unable to start call media');
      }
    },
    [acquireCallMedia, createPeerForCall, finishCallWithNotice, refreshIceConfig, sendWsMessage, unlockDirectAudio]
  );

  const declineIncomingCall = useCallback(() => {
    const cur = callRef.current;
    if (!cur) return;
    stopRinging();
    sendWsMessage({
      type: 'call:reject',
      payload: { callId: cur.callId, targetTraderId: cur.peer.traderId, reason: 'declined' },
    });
    finishCallWithNotice('Declined');
  }, [finishCallWithNotice, sendWsMessage]);

  const hangupCall = useCallback(() => {
    const cur = callRef.current;
    if (!cur) return;
    stopRinging();
    const msgType = cur.phase === 'OUTGOING' ? 'call:cancel' : 'call:end';
    sendWsMessage({
      type: msgType,
      payload: { callId: cur.callId, targetTraderId: cur.peer.traderId },
    });
    finishCallWithNotice('Call ended');
  }, [finishCallWithNotice, sendWsMessage]);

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
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: nextFacing },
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
      if (!detail?.type) return;
      const p = detail.payload || {};
      const cur = callRef.current;

      switch (detail.type) {
        case 'call:invite': {
          if (cur && cur.phase !== 'IDLE' && cur.phase !== 'ENDED') {
            sendWsMessage({
              type: 'call:reject',
              payload: { callId: p.callId, targetTraderId: p.fromTraderId, reason: 'busy' },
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
          setCall(incoming);
          const rtCfg = loadRingtoneSettings();
          startRinging(rtCfg.callRingtoneId);
          ringTimerRef.current = window.setTimeout(() => {
            const latest = callRef.current;
            if (latest && latest.callId === incoming.callId && latest.phase === 'INCOMING') {
              finishCallWithNotice('Missed call');
            }
          }, 45_000);
          break;
        }
        case 'call:accept': {
          if (!cur || cur.callId !== p.callId || !cur.isCaller) return;
          stopRinging();
          if (ringTimerRef.current !== null) {
            window.clearTimeout(ringTimerRef.current);
            ringTimerRef.current = null;
          }
          setCall((prev) => (prev ? { ...prev, phase: 'CONNECTING', statusNote: 'Connecting...' } : prev));
          const pc = pcRef.current;
          if (pc) {
            try {
              const offer = await pc.createOffer({
                offerToReceiveAudio: true,
                offerToReceiveVideo: cur.mode === 'VIDEO',
              });
              await pc.setLocalDescription(offer);
              sendWsMessage({
                type: 'call:rtc_offer',
                payload: {
                  callId: cur.callId,
                  targetTraderId: cur.peer.traderId,
                  sdp: pc.localDescription || offer,
                },
              });
            } catch {
              finishCallWithNotice('Handshake failed');
            }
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
          if (!cur || cur.callId !== p.callId || !pcRef.current) return;
          const pc = pcRef.current;
          if (p.sdp) {
            await pc.setRemoteDescription(new RTCSessionDescription(p.sdp));
            await flushIce(pc);
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            sendWsMessage({
              type: 'call:rtc_answer',
              payload: {
                callId: cur.callId,
                targetTraderId: cur.peer.traderId,
                sdp: pc.localDescription || answer,
              },
            });
          }
          break;
        }
        case 'call:rtc_answer': {
          if (!cur || cur.callId !== p.callId || !pcRef.current) return;
          const pc = pcRef.current;
          if (p.sdp) {
            await pc.setRemoteDescription(new RTCSessionDescription(p.sdp));
            await flushIce(pc);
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
    return () => {
      window.removeEventListener('ah-direct-call-ws', onWsEvent as EventListener);
    };
  }, [finishCallWithNotice, sendWsMessage]);

  useEffect(() => {
    return () => {
      teardownMediaAndPeer();
    };
  }, [teardownMediaAndPeer]);

  const fmtTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return (
    <>
      {/* Persistent mobile-unlocked remote audio sink */}
      <audio ref={remoteAudioRef} playsInline autoPlay className="hidden" />

      {call && minimized && call.phase !== 'INCOMING' && (
        <div
          className={`fixed bottom-20 right-4 z-[85] rounded-2xl border px-3.5 py-2.5 shadow-2xl flex items-center gap-3 ${
            isLight
              ? 'bg-[#FFFDF6] border-[#D4AF37] text-[#1A160B]'
              : 'bg-[#12100B] border-[#D4AF37]/70 text-[#F5F5F5]'
          }`}
        >
          <span className="w-2.5 h-2.5 rounded-full bg-[#00D68F] animate-pulse shrink-0" />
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
        <div className="fixed inset-0 z-[85] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div
            className={`w-full max-w-md rounded-2xl border overflow-hidden shadow-2xl ${
              isLight
                ? 'bg-[#FFFDF6] border-[#D4AF37] text-[#1A160B]'
                : 'bg-[#0D0D0D] border-[#D4AF37]/60 text-[#F5F5F5]'
            }`}
          >
            <div className="px-4 py-3 border-b border-[#302719]/40 flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-mono text-[#D4AF37] font-bold">
                <PhoneIncoming className="w-4 h-4" />
                <span>{call.mode === 'VIDEO' ? '1-ON-1 VIDEO CALL' : '1-ON-1 VOICE CALL'}</span>
              </div>
              {call.phase !== 'INCOMING' && call.phase !== 'ENDED' && (
                <button
                  type="button"
                  onClick={() => setMinimized(true)}
                  className="p-1.5 rounded hover:bg-[#D4AF37]/15 cursor-pointer"
                  title="Minimize"
                >
                  <Minimize2 className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="p-5 space-y-4">
              {call.mode === 'VIDEO' && (remoteVideoStream || localVideoStream) && call.phase !== 'INCOMING' ? (
                <div className="relative rounded-xl overflow-hidden bg-black aspect-video border border-[#302719]">
                  {remoteVideoStream ? (
                    <video
                      ref={remoteVideoElRef}
                      autoPlay
                      playsInline
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-xs text-[#A6A6A6] font-mono">
                      Waiting for {call.peer.displayName}&apos;s video...
                    </div>
                  )}
                  {localVideoStream && !camOff && (
                    <video
                      ref={localVideoElRef}
                      autoPlay
                      playsInline
                      muted
                      className="absolute bottom-2.5 right-2.5 w-28 aspect-video rounded-lg object-cover border border-[#D4AF37]"
                    />
                  )}
                </div>
              ) : (
                <div className="flex flex-col items-center text-center py-4 space-y-2.5">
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

              <div className="text-center text-xs font-mono">
                {call.phase === 'CONNECTED' ? (
                  <span className="px-3 py-1 rounded-full bg-[#00D68F]/15 text-[#00D68F] font-bold">
                    CONNECTED · {fmtTimer(elapsedSec)}
                  </span>
                ) : (
                  <span className="px-3 py-1 rounded-full bg-[#D4AF37]/15 text-[#D4AF37] font-bold">
                    {call.statusNote || call.phase}
                  </span>
                )}
              </div>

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
                  Tap to Enable Call Audio on This Device
                </button>
              )}

              {call.phase === 'INCOMING' ? (
                <div className="flex items-center justify-center gap-4 pt-2">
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
                  <div className="space-y-3 pt-1">
                    <div className="flex items-center justify-center gap-3 flex-wrap">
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

                    <div className="flex items-center gap-2 px-3">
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
      )}
    </>
  );
}
