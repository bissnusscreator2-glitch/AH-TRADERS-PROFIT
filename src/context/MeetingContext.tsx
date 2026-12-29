import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../lib/api';
import {
  ANDROID_CHROME_MIC_GUIDANCE,
  classifyMicAcquisitionError,
  computeCallLifecycleStage,
  computeRoomConnectionStatus,
  computeVoiceAudioPipelineState,
  formatCallLifecycleLabel,
  formatVoiceAudioPipelineLabel,
  hasLiveAudioTrack,
  hasLiveVideoTrack,
  type CallLifecycleStage,
  type MicDiagnostics,
  type MicErrorCode,
  type MicPermissionState,
  type VoiceAudioPipelineState,
} from '../lib/meetingAudioHelpers';
import type {
  GlobalMeetingState,
  MeetingConnectionStatus,
  MeetingType,
  MeetingUserAccessResult,
  UserProfileData,
} from '../types/trading';

export interface MeetingSlotsSummary {
  maxTotalSimultaneous: 2;
  activeTotalCount: number;
  VOICE: GlobalMeetingState;
  VIDEO: GlobalMeetingState;
}

export interface MeetingSfuStatus {
  mode: 'P2P_MESH' | 'SFU_LIVEKIT';
  sfuConfigured: boolean;
  sfuProvider: 'NONE' | 'LIVEKIT';
  turnConfigured: boolean;
  maxRecommendedMeshUsers: number;
  maxConfiguredParticipants: number;
  note: string;
}

export type { MicPermissionState, MicErrorCode, MicDiagnostics, CallLifecycleStage, VoiceAudioPipelineState };
export { formatCallLifecycleLabel, formatVoiceAudioPipelineLabel };

interface MeetingSessionInfo {
  sub: string;
  role: 'TRADER' | 'ADMIN';
  displayName: string;
}

export interface MeetingAudioDeviceOption {
  deviceId: string;
  label: string;
}

export type CameraPermissionState = 'unknown' | 'requesting' | 'granted' | 'denied' | 'unavailable';

export type AudioPlaybackState = 'IDLE' | 'WAITING' | 'PLAYING' | 'BLOCKED' | 'MUTED';

export interface MeetingRtcTelemetry {
  peerCount: number;
  connectedPeers: number;
  avgRttMs: number | null;
  jitterMs: number | null;
  packetsLost: number;
  bitrateKbps: number | null;
  inboundAudioBytes: number;
  inboundAudioPackets: number;
  outboundAudioBytes: number;
  outboundAudioPackets: number;
  localAudioLevel: number | null;
  remoteAudioLevel: number | null;
  audioSenderTrackState: string;
  audioTransceiverDirection: string;
  lastAudioPlayError: string;
  voiceAudioPipelineState: VoiceAudioPipelineState;
  inboundVideoFramesReceived: number;
  inboundVideoFrames: number;
  codec: string | null;
  candidateType: string | null;
  iceConnectionState: string;
  iceCandidatePair: string | null;
  webrtcConnectionState: string;
  audioPlaybackState: AudioPlaybackState;
  localMicStatus: 'LIVE' | 'MUTED' | 'STOPPED' | 'NONE';
  localMicLabel: string;
  localCameraStatus: 'LIVE' | 'MUTED' | 'STOPPED' | 'NONE' | 'NOT_REQUIRED';
  localCameraLabel: string;
  localCameraResolution: string | null;
  remoteAudioTracks: number;
  remoteVideoTracks: number;
  remoteAudioReceived: boolean;
  remoteVideoReceived: boolean;
  connectionType: 'DIRECT' | 'RELAY' | 'UNKNOWN';
  lastConnectionError: string;
  turnConfigured: boolean;
  updatedAt: string;
}

interface MeetingContextValue {
  meeting: GlobalMeetingState | null;
  slots: MeetingSlotsSummary | null;
  sfuStatus: MeetingSfuStatus | null;
  activeMeetingType: MeetingType;
  access: MeetingUserAccessResult | null;
  accessByType: Record<MeetingType, MeetingUserAccessResult> | null;
  inMeeting: boolean;
  joining: boolean;
  isMuted: boolean;
  isVideoMuted: boolean;
  cameraPermissionState: CameraPermissionState;
  cameraError: string;
  cameraFacing: 'user' | 'environment';
  canSwitchCamera: boolean;
  videoInputDevices: MeetingAudioDeviceOption[];
  localVideoStream: MediaStream | null;
  remoteVideoStreams: Record<string, MediaStream>;
  isSpeaking: boolean;
  micTrackReady: boolean;
  micActive: boolean;
  remoteAudioBlocked: boolean;
  audioPlaybackState: AudioPlaybackState;
  micPermissionError: string;
  micDiagnostics: MicDiagnostics;
  speakerVolume: number;
  audioInputDevices: MeetingAudioDeviceOption[];
  audioOutputDevices: MeetingAudioDeviceOption[];
  selectedMicDeviceId: string;
  selectedSpeakerDeviceId: string;
  sinkIdSupported: boolean;
  roomConnectionStatus: MeetingConnectionStatus;
  callLifecycleStage: CallLifecycleStage;
  rtcStats: MeetingRtcTelemetry;
  actionError: string;
  peerStates: Record<string, RTCPeerConnectionState>;
  startMeeting: (opts?: { title?: string; password?: string; meetingType?: MeetingType }) => Promise<boolean>;
  joinMeeting: (password?: string, meetingType?: MeetingType) => Promise<boolean>;
  leaveMeeting: () => Promise<void>;
  endMeeting: (meetingType?: MeetingType) => Promise<void>;
  retryPeerConnections: () => Promise<void>;
  toggleMute: () => Promise<void>;
  toggleCamera: () => Promise<void>;
  switchCamera: () => Promise<boolean>;
  retryCameraPermission: () => Promise<boolean>;
  setSpeakerVolume: (volume: number) => void;
  selectMicDevice: (deviceId: string) => Promise<boolean>;
  selectSpeakerDevice: (deviceId: string) => Promise<void>;
  enableRemoteAudioPlayback: () => Promise<void>;
  retryMicrophonePermission: () => Promise<boolean>;
  refreshMicDiagnostics: () => Promise<MicDiagnostics>;
  refreshStatus: () => Promise<void>;
  clearErrors: () => void;
}

const MeetingContext = createContext<MeetingContextValue | null>(null);

interface MeetingProviderProps {
  session: MeetingSessionInfo | null;
  userProfile: UserProfileData | null;
  wsConnected: boolean;
  sendWsMessage: (msg: { type: string; payload?: unknown }) => boolean;
  children: React.ReactNode;
}

const SPEAKER_VOL_STORAGE_KEY = 'ah_meeting_speaker_volume_v1';
const MIC_DEVICE_STORAGE_KEY = 'ah_meeting_mic_device_v1';
const SPEAKER_DEVICE_STORAGE_KEY = 'ah_meeting_speaker_device_v1';

function loadSavedDeviceId(key: string): string {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function emptyRtcTelemetry(turnConfigured = false): MeetingRtcTelemetry {
  return {
    peerCount: 0,
    connectedPeers: 0,
    avgRttMs: null,
    jitterMs: null,
    packetsLost: 0,
    bitrateKbps: null,
    inboundAudioBytes: 0,
    inboundAudioPackets: 0,
    outboundAudioBytes: 0,
    outboundAudioPackets: 0,
    localAudioLevel: null,
    remoteAudioLevel: null,
    audioSenderTrackState: 'NONE',
    audioTransceiverDirection: 'NONE',
    lastAudioPlayError: '',
    voiceAudioPipelineState: 'MIC_ACTIVE',
    inboundVideoFramesReceived: 0,
    inboundVideoFrames: 0,
    codec: null,
    candidateType: null,
    iceConnectionState: 'NONE',
    iceCandidatePair: null,
    webrtcConnectionState: 'NONE',
    audioPlaybackState: 'IDLE',
    localMicStatus: 'NONE',
    localMicLabel: '',
    localCameraStatus: 'NONE',
    localCameraLabel: '',
    localCameraResolution: null,
    remoteAudioTracks: 0,
    remoteVideoTracks: 0,
    remoteAudioReceived: false,
    remoteVideoReceived: false,
    connectionType: 'UNKNOWN',
    lastConnectionError: '',
    turnConfigured,
    updatedAt: '',
  };
}

function findTransceiverByKind(
  pc: RTCPeerConnection,
  kind: 'audio' | 'video'
): RTCRtpTransceiver | undefined {
  return pc
    .getTransceivers()
    .find((t) => t.receiver?.track?.kind === kind || t.sender?.track?.kind === kind);
}

function tuneOpusVoiceSdp(sdp?: string): string | undefined {
  if (!sdp || !/a=rtpmap:\d+\s+opus\//i.test(sdp)) return sdp;
  const opusMatch = sdp.match(/a=rtpmap:(\d+)\s+opus\/\d+(?:\/\d+)?/i);
  if (!opusMatch) return sdp;
  const pt = opusMatch[1];
  const fmtpRegex = new RegExp(`a=fmtp:${pt}\\s+([^\\r\\n]+)`, 'i');
  if (fmtpRegex.test(sdp)) {
    return sdp.replace(fmtpRegex, (_full, existing: string) => {
      const params = existing
        .split(';')
        .map((p) => p.trim())
        .filter(Boolean);
      const ensureParam = (k: string, v: string) => {
        if (!params.some((p) => p.toLowerCase().startsWith(`${k.toLowerCase()}=`))) {
          params.push(`${k}=${v}`);
        }
      };
      ensureParam('minptime', '10');
      ensureParam('useinbandfec', '1');
      ensureParam('stereo', '0');
      ensureParam('sprop-stereo', '0');
      return `a=fmtp:${pt} ${params.join(';')}`;
    });
  }
  return sdp.replace(
    new RegExp(`(a=rtpmap:${pt}\\s+opus\\/[^\\r\\n]+\\r?\\n)`, 'i'),
    `$1a=fmtp:${pt} minptime=10;useinbandfec=1;stereo=0;sprop-stereo=0\r\n`
  );
}

function loadSavedSpeakerVolume(): number {
  try {
    const raw = localStorage.getItem(SPEAKER_VOL_STORAGE_KEY);
    if (raw === null) return 0.9;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.9;
  } catch {
    return 0.9;
  }
}

function isMicrophoneBlockedByFramePolicy(): boolean {
  try {
    const doc = document as Document & {
      permissionsPolicy?: { allowsFeature?: (feature: string) => boolean };
      featurePolicy?: { allowsFeature?: (feature: string) => boolean };
    };
    if (doc.permissionsPolicy?.allowsFeature) {
      return doc.permissionsPolicy.allowsFeature('microphone') === false;
    }
    if (doc.featurePolicy?.allowsFeature) {
      return doc.featurePolicy.allowsFeature('microphone') === false;
    }
  } catch {
    // Ignore featurePolicy read errors
  }
  return false;
}

function buildInitialMicDiagnostics(): MicDiagnostics {
  const secureContext = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : true;
  const mediaDevicesSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
  return {
    secureContext,
    mediaDevicesSupported,
    permissionState: mediaDevicesSupported ? 'unknown' : 'unsupported',
    audioInputCount: 0,
    selectedDeviceLabel: '',
    errorCode: !secureContext
      ? 'INSECURE_CONTEXT'
      : !mediaDevicesSupported
      ? 'UNSUPPORTED_API'
      : 'NONE',
    errorMessage: '',
    guidance: '',
    checkedAt: new Date().toISOString(),
  };
}

export function MeetingProvider({
  session,
  userProfile,
  wsConnected,
  sendWsMessage,
  children,
}: MeetingProviderProps) {
  const [meeting, setMeeting] = useState<GlobalMeetingState | null>(null);
  const [slots, setSlots] = useState<MeetingSlotsSummary | null>(null);
  const [sfuStatus, setSfuStatus] = useState<MeetingSfuStatus | null>(null);
  const [activeMeetingType, setActiveMeetingType] = useState<MeetingType>('VOICE');
  const [access, setAccess] = useState<MeetingUserAccessResult | null>(null);
  const [accessByType, setAccessByType] = useState<Record<MeetingType, MeetingUserAccessResult> | null>(null);
  const [iceServers, setIceServers] = useState<RTCIceServer[]>([
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ]);
  const [inMeeting, setInMeeting] = useState(false);
  const [joining, setJoining] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoMuted, setIsVideoMuted] = useState(true);
  const [cameraPermissionState, setCameraPermissionState] = useState<CameraPermissionState>('unknown');
  const [cameraError, setCameraError] = useState('');
  const [cameraFacing, setCameraFacing] = useState<'user' | 'environment'>('user');
  const [videoInputDevices, setVideoInputDevices] = useState<MeetingAudioDeviceOption[]>([]);
  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [remoteVideoStreams, setRemoteVideoStreams] = useState<Record<string, MediaStream>>({});
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [hasLiveMicTrack, setHasLiveMicTrack] = useState(false);
  const [remoteAudioBlocked, setRemoteAudioBlocked] = useState(false);
  const [audioPlaybackState, setAudioPlaybackState] = useState<AudioPlaybackState>('IDLE');
  const [micPermissionError, setMicPermissionError] = useState('');
  const [micDiagnostics, setMicDiagnostics] = useState<MicDiagnostics>(() => buildInitialMicDiagnostics());
  const [speakerVolume, setSpeakerVolumeState] = useState<number>(() => loadSavedSpeakerVolume());
  const [audioInputDevices, setAudioInputDevices] = useState<MeetingAudioDeviceOption[]>([]);
  const [audioOutputDevices, setAudioOutputDevices] = useState<MeetingAudioDeviceOption[]>([]);
  const [selectedMicDeviceId, setSelectedMicDeviceId] = useState<string>(() =>
    loadSavedDeviceId(MIC_DEVICE_STORAGE_KEY)
  );
  const [selectedSpeakerDeviceId, setSelectedSpeakerDeviceId] = useState<string>(() =>
    loadSavedDeviceId(SPEAKER_DEVICE_STORAGE_KEY)
  );
  const sinkIdSupported =
    typeof HTMLMediaElement !== 'undefined' &&
    typeof (HTMLMediaElement.prototype as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId === 'function';
  const [roomConnectionStatus, setRoomConnectionStatus] = useState<MeetingConnectionStatus>('DISCONNECTED');
  const [callLifecycleStage, setCallLifecycleStage] = useState<CallLifecycleStage>('IDLE');
  const [justEnded, setJustEnded] = useState(false);
  const [peerTimedOut, setPeerTimedOut] = useState(false);
  const [remoteVideoVersion, setRemoteVideoVersion] = useState(0);
  const [rtcStats, setRtcStats] = useState<MeetingRtcTelemetry>(() => emptyRtcTelemetry());
  const [actionError, setActionError] = useState('');
  const [peerStates, setPeerStates] = useState<Record<string, RTCPeerConnectionState>>({});

  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoStreamRef = useRef<MediaStream | null>(null);
  const activeMeetingTypeRef = useRef<MeetingType>('VOICE');
  activeMeetingTypeRef.current = activeMeetingType;
  const joiningTypeRef = useRef<MeetingType | null>(null);
  const pendingSignalsRef = useRef<Array<{ type: string; payload: any }>>([]);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const peerJoinedAtRef = useRef<Map<string, string>>(new Map());
  const makingOfferRef = useRef<Map<string, boolean>>(new Map());
  const ignoreOfferRef = useRef<Map<string, boolean>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const reconnectTimersRef = useRef<Map<string, number>>(new Map());
  const peerReofferTimersRef = useRef<Map<string, number>>(new Map());
  const peerDeadlineTimersRef = useRef<Map<string, number>>(new Map());
  const peerRetryCountRef = useRef<Map<string, number>>(new Map());
  const lastOfferSentAtRef = useRef<Map<string, number>>(new Map());
  const lastReofferReqAtRef = useRef<Map<string, number>>(new Map());
  const lastIceRestartAtRef = useRef<Map<string, number>>(new Map());
  const peerUnavailableRetriesRef = useRef<Map<string, number>>(new Map());
  const seenSignalIdsRef = useRef<Set<string>>(new Set());
  const sigStatsRef = useRef<{ txO: number; rxO: number; txA: number; rxA: number }>({ txO: 0, rxO: 0, txA: 0, rxA: 0 });
  const statsPrevBytesRef = useRef<Map<string, { bytes: number; ts: number }>>(new Map());
  const remoteAudioTracksRef = useRef<Map<string, MediaStreamTrack>>(new Map());
  const remoteVideoTracksRef = useRef<Map<string, MediaStreamTrack>>(new Map());
  const remoteVideoStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const audioContainerRef = useRef<HTMLDivElement | null>(null);
  const audioElementsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const unlockedAudioPoolRef = useRef<HTMLAudioElement[]>([]);
  const backupAudioNodesRef = useRef<Map<string, { src: MediaStreamAudioSourceNode; gain: GainNode }>>(new Map());
  const audioContextRef = useRef<AudioContext | null>(null);
  const speakingAudioContextRef = useRef<AudioContext | null>(null);
  const reportedDiagKeysRef = useRef<Map<string, number>>(new Map());
  const turnConfiguredRef = useRef<boolean>(false);
  const audioPlaybackStateRef = useRef<AudioPlaybackState>(audioPlaybackState);
  audioPlaybackStateRef.current = audioPlaybackState;
  const speakingTimerRef = useRef<number | null>(null);
  const lastSpeakingSentRef = useRef<boolean>(false);
  const justEndedTimerRef = useRef<number | null>(null);
  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;
  const isVideoMutedRef = useRef(isVideoMuted);
  isVideoMutedRef.current = isVideoMuted;
  const inMeetingRef = useRef(inMeeting);
  inMeetingRef.current = inMeeting;
  const meetingRef = useRef(meeting);
  meetingRef.current = meeting;
  const iceServersRef = useRef(iceServers);
  iceServersRef.current = iceServers;
  const speakerVolumeRef = useRef(speakerVolume);
  speakerVolumeRef.current = speakerVolume;
  const selectedMicDeviceIdRef = useRef(selectedMicDeviceId);
  selectedMicDeviceIdRef.current = selectedMicDeviceId;
  const selectedSpeakerDeviceIdRef = useRef(selectedSpeakerDeviceId);
  selectedSpeakerDeviceIdRef.current = selectedSpeakerDeviceId;
  const peerStatesRef = useRef(peerStates);
  peerStatesRef.current = peerStates;
  const peerTimedOutRef = useRef(peerTimedOut);
  peerTimedOutRef.current = peerTimedOut;
  const remoteAudioBlockedRef = useRef(remoteAudioBlocked);
  remoteAudioBlockedRef.current = remoteAudioBlocked;
  const micErrorCodeRef = useRef<MicErrorCode>(micDiagnostics.errorCode);
  micErrorCodeRef.current = micDiagnostics.errorCode;
  const lastConnectionErrorRef = useRef<string>('');
  const lastAudioPlayErrorRef = useRef<string>('');
  const voiceDetectedRef = useRef<boolean>(false);

  const reportCallDiagnostic = useCallback(
    (params: {
      category: string;
      severity?: 'INFO' | 'WARN' | 'ERROR';
      message: string;
      detail?: string;
      iceState?: string;
      peerState?: string;
      candidateType?: string;
    }) => {
      if (!session) return;
      const key = `${params.category}:${params.message.slice(0, 80)}`;
      const now = Date.now();
      const prev = reportedDiagKeysRef.current.get(key);
      if (prev && now - prev < 45_000) return;
      reportedDiagKeysRef.current.set(key, now);
      if (reportedDiagKeysRef.current.size > 40) {
        const oldest = reportedDiagKeysRef.current.keys().next().value;
        if (oldest) reportedDiagKeysRef.current.delete(oldest);
      }
      apiFetch('/api/meeting/diagnostics', {
        method: 'POST',
        body: JSON.stringify({
          category: params.category,
          severity: params.severity || 'ERROR',
          meetingType: activeMeetingTypeRef.current,
          message: params.message,
          detail: params.detail,
          iceState: params.iceState,
          peerState: params.peerState,
          candidateType: params.candidateType,
        }),
      }).catch(() => undefined);
    },
    [session]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.__ahActiveCall = inMeeting;
    return () => {
      window.__ahActiveCall = false;
    };
  }, [inMeeting]);

  const stopSpeakingMonitor = useCallback(() => {
    if (speakingTimerRef.current !== null) {
      window.clearInterval(speakingTimerRef.current);
      speakingTimerRef.current = null;
    }
    if (speakingAudioContextRef.current) {
      speakingAudioContextRef.current.close().catch(() => undefined);
      speakingAudioContextRef.current = null;
    }
    setIsSpeaking(false);
  }, []);

  const recomputeRoomConnectionStatus = useCallback(
    (
      nextPeerStates: Record<string, RTCPeerConnectionState>,
      overrides?: {
        inMeeting?: boolean;
        hasLiveMic?: boolean;
        micErrorCode?: MicErrorCode;
        remoteAudioBlocked?: boolean;
        peerTimedOut?: boolean;
      }
    ): MeetingConnectionStatus => {
      const activeInMeeting = overrides?.inMeeting ?? inMeetingRef.current;
      const remoteCount = (meetingRef.current?.participants || []).filter(
        (p) => p.traderId && p.traderId !== session?.sub
      ).length;
      const status = computeRoomConnectionStatus({
        inMeeting: activeInMeeting,
        hasLiveLocalMic: overrides?.hasLiveMic ?? hasLiveAudioTrack(localStreamRef.current),
        micErrorCode: overrides?.micErrorCode ?? micErrorCodeRef.current,
        remotePeerCount: remoteCount,
        peerStates: nextPeerStates,
        remoteAudioBlocked: overrides?.remoteAudioBlocked ?? remoteAudioBlockedRef.current,
        peerTimedOut: overrides?.peerTimedOut ?? peerTimedOutRef.current,
      });
      setRoomConnectionStatus(status);
      return status;
    },
    [session?.sub]
  );

  const cleanupPeer = useCallback(
    (remoteTraderId: string) => {
      const reconTimer = reconnectTimersRef.current.get(remoteTraderId);
      if (reconTimer !== undefined) {
        window.clearTimeout(reconTimer);
        reconnectTimersRef.current.delete(remoteTraderId);
      }
      const reofferTimer = peerReofferTimersRef.current.get(remoteTraderId);
      if (reofferTimer !== undefined) {
        window.clearTimeout(reofferTimer);
        peerReofferTimersRef.current.delete(remoteTraderId);
      }
      const deadlineTimer = peerDeadlineTimersRef.current.get(remoteTraderId);
      if (deadlineTimer !== undefined) {
        window.clearTimeout(deadlineTimer);
        peerDeadlineTimersRef.current.delete(remoteTraderId);
      }
      peerRetryCountRef.current.delete(remoteTraderId);
      statsPrevBytesRef.current.delete(remoteTraderId);
      const pc = peersRef.current.get(remoteTraderId);
      if (pc) {
        try {
          pc.onicecandidate = null;
          pc.onicecandidateerror = null;
          pc.ontrack = null;
          pc.onconnectionstatechange = null;
          pc.oniceconnectionstatechange = null;
          pc.onsignalingstatechange = null;
          pc.close();
        } catch {
          // Ignore close errors
        }
        peersRef.current.delete(remoteTraderId);
      }
      peerJoinedAtRef.current.delete(remoteTraderId);
      makingOfferRef.current.delete(remoteTraderId);
      ignoreOfferRef.current.delete(remoteTraderId);
      pendingIceRef.current.delete(remoteTraderId);
      lastOfferSentAtRef.current.delete(remoteTraderId);
      lastReofferReqAtRef.current.delete(remoteTraderId);
      lastIceRestartAtRef.current.delete(remoteTraderId);
      peerUnavailableRetriesRef.current.delete(remoteTraderId);
      remoteAudioTracksRef.current.delete(remoteTraderId);
      remoteVideoTracksRef.current.delete(remoteTraderId);
      remoteVideoStreamsRef.current.delete(remoteTraderId);
      const audioEl = audioElementsRef.current.get(remoteTraderId);
      if (audioEl) {
        try {
          audioEl.onplaying = null;
          audioEl.onpause = null;
          audioEl.onwaiting = null;
          audioEl.onended = null;
          audioEl.oncanplay = null;
          audioEl.pause();
          audioEl.srcObject = null;
          audioEl.remove();
        } catch {
          // Ignore DOM cleanup errors
        }
        audioElementsRef.current.delete(remoteTraderId);
      }
      const backupNode = backupAudioNodesRef.current.get(remoteTraderId);
      if (backupNode) {
        try {
          backupNode.src.disconnect();
          backupNode.gain.disconnect();
        } catch {
          // ignore WebAudio cleanup error
        }
        backupAudioNodesRef.current.delete(remoteTraderId);
      }
      if (audioElementsRef.current.size === 0) {
        if (remoteAudioBlockedRef.current) {
          remoteAudioBlockedRef.current = false;
          setRemoteAudioBlocked(false);
        }
        const nextPlayback: AudioPlaybackState = inMeetingRef.current ? 'WAITING' : 'IDLE';
        audioPlaybackStateRef.current = nextPlayback;
        setAudioPlaybackState(nextPlayback);
      }
      setRemoteVideoStreams((prev) => {
        if (!(remoteTraderId in prev)) return prev;
        const next = { ...prev };
        delete next[remoteTraderId];
        return next;
      });
      setPeerStates((prev) => {
        if (!(remoteTraderId in prev)) return prev;
        const next = { ...prev };
        delete next[remoteTraderId];
        peerStatesRef.current = next;
        recomputeRoomConnectionStatus(next);
        return next;
      });
    },
    [recomputeRoomConnectionStatus]
  );

  const cleanupAllMediaAndPeers = useCallback(
    (opts?: { markEnded?: boolean }) => {
      for (const remoteId of Array.from(peersRef.current.keys())) {
        cleanupPeer(remoteId);
      }
      for (const t of reconnectTimersRef.current.values()) {
        window.clearTimeout(t);
      }
      for (const t of peerReofferTimersRef.current.values()) {
        window.clearTimeout(t);
      }
      for (const t of peerDeadlineTimersRef.current.values()) {
        window.clearTimeout(t);
      }
      reconnectTimersRef.current.clear();
      peerReofferTimersRef.current.clear();
      peerDeadlineTimersRef.current.clear();
      peerRetryCountRef.current.clear();
      lastOfferSentAtRef.current.clear();
      lastReofferReqAtRef.current.clear();
      lastIceRestartAtRef.current.clear();
      peerUnavailableRetriesRef.current.clear();
      seenSignalIdsRef.current.clear();
      sigStatsRef.current = { txO: 0, rxO: 0, txA: 0, rxA: 0 };
      statsPrevBytesRef.current.clear();
      peerJoinedAtRef.current.clear();
      makingOfferRef.current.clear();
      ignoreOfferRef.current.clear();
      pendingSignalsRef.current = [];
      joiningTypeRef.current = null;
      remoteAudioTracksRef.current.clear();
      remoteVideoTracksRef.current.clear();
      remoteVideoStreamsRef.current.clear();
      stopSpeakingMonitor();
      if (audioContextRef.current) {
        audioContextRef.current.close().catch(() => undefined);
        audioContextRef.current = null;
      }
      if (localStreamRef.current) {
        for (const track of localStreamRef.current.getTracks()) {
          try {
            track.onended = null;
            track.stop();
          } catch {
            // Ignore track stop errors
          }
        }
        localStreamRef.current = null;
      }
      if (localVideoStreamRef.current) {
        for (const track of localVideoStreamRef.current.getTracks()) {
          try {
            track.onended = null;
            track.stop();
          } catch {
            // Ignore track stop errors
          }
        }
        localVideoStreamRef.current = null;
      }
      inMeetingRef.current = false;
      peerStatesRef.current = {};
      peerTimedOutRef.current = false;
      remoteAudioBlockedRef.current = false;
      audioPlaybackStateRef.current = 'IDLE';
      lastConnectionErrorRef.current = '';
      setPeerTimedOut(false);
      setAudioPlaybackState('IDLE');
      setLocalVideoStream(null);
      setRemoteVideoStreams({});
      setIsVideoMuted(true);
      setCameraError('');
      setHasLiveMicTrack(false);
      setRemoteAudioBlocked(false);
      setInMeeting(false);
      setIsMuted(false);
      setPeerStates({});
      setRoomConnectionStatus('DISCONNECTED');
      setRtcStats(emptyRtcTelemetry(turnConfiguredRef.current));
      if (justEndedTimerRef.current !== null) {
        window.clearTimeout(justEndedTimerRef.current);
        justEndedTimerRef.current = null;
      }
      if (opts?.markEnded) {
        setJustEnded(true);
        setCallLifecycleStage('ENDED');
        justEndedTimerRef.current = window.setTimeout(() => {
          justEndedTimerRef.current = null;
          setJustEnded(false);
        }, 5000);
      } else {
        setJustEnded(false);
        setCallLifecycleStage('IDLE');
      }
    },
    [cleanupPeer, stopSpeakingMonitor]
  );

  const applySinkIdToAudioEl = useCallback(async (audio: HTMLAudioElement, deviceId: string) => {
    const withSink = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (!deviceId || typeof withSink.setSinkId !== 'function') return;
    try {
      await withSink.setSinkId(deviceId);
    } catch {
      // Output sink may be unavailable or restricted in this browser
    }
  }, []);

  const unlockAudioPlaybackContext = useCallback(() => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
          audioContextRef.current = new AudioCtx();
        }
        if (audioContextRef.current.state === 'suspended') {
          void audioContextRef.current.resume().catch(() => undefined);
        }
        // Play a silent 1-sample buffer to unlock Chrome/iOS/Android audio output synchronously within gesture
        try {
          const buf = audioContextRef.current.createBuffer(1, 1, 22050);
          const src = audioContextRef.current.createBufferSource();
          src.buffer = buf;
          src.connect(audioContextRef.current.destination);
          src.start(0);
        } catch {
          // Ignore silent unlock pulse errors
        }
      }

      // Pre-create and prime pooled <audio> elements synchronously inside user gesture for mobile WebRTC autoplay
      while (unlockedAudioPoolRef.current.length < 4) {
        const el = document.createElement('audio');
        el.autoplay = true;
        el.setAttribute('playsinline', 'true');
        el.setAttribute('webkit-playsinline', 'true');
        el.volume = speakerVolumeRef.current;
        el.muted = false;
        audioContainerRef.current?.appendChild(el);
        try {
          void el.play().catch(() => undefined);
        } catch {
          // ignore initial empty play error
        }
        unlockedAudioPoolRef.current.push(el);
      }
    } catch {
      // Ignore AudioContext unlock errors on restricted browsers
    }
  }, []);

  const enableRemoteAudioPlayback = useCallback(async () => {
    unlockAudioPlaybackContext();
    let anyFailed = false;
    let anyPlayed = false;
    for (const [traderId, el] of audioElementsRef.current.entries()) {
      try {
        el.volume = speakerVolumeRef.current;
        el.muted = speakerVolumeRef.current <= 0;
        await el.play();
        anyPlayed = true;
        const b = backupAudioNodesRef.current.get(traderId);
        if (b && audioContextRef.current) {
          b.gain.gain.setValueAtTime(0, audioContextRef.current.currentTime);
        }
      } catch {
        anyFailed = true;
      }
    }
    remoteAudioBlockedRef.current = anyFailed;
    setRemoteAudioBlocked(anyFailed);
    const nextState: AudioPlaybackState = anyFailed
      ? 'BLOCKED'
      : speakerVolumeRef.current <= 0
      ? 'MUTED'
      : anyPlayed || audioElementsRef.current.size > 0
      ? 'PLAYING'
      : inMeetingRef.current
      ? 'WAITING'
      : 'IDLE';
    audioPlaybackStateRef.current = nextState;
    setAudioPlaybackState(nextState);
    const nextStatus = recomputeRoomConnectionStatus(peerStatesRef.current, {
      remoteAudioBlocked: anyFailed,
    });
    if (inMeetingRef.current) {
      sendWsMessage({
        type: 'meeting:connection',
        payload: { meetingType: activeMeetingTypeRef.current, connectionStatus: nextStatus },
      });
    }
  }, [recomputeRoomConnectionStatus, sendWsMessage, unlockAudioPlaybackContext]);

  const attachRemoteAudio = useCallback(
    (remoteTraderId: string, audioTrack: MediaStreamTrack) => {
      remoteAudioTracksRef.current.set(remoteTraderId, audioTrack);
      audioTrack.onended = () => {
        if (remoteAudioTracksRef.current.get(remoteTraderId)?.id === audioTrack.id) {
          remoteAudioTracksRef.current.delete(remoteTraderId);
        }
      };

      let audio = audioElementsRef.current.get(remoteTraderId);
      if (!audio) {
        audio = unlockedAudioPoolRef.current.pop() || document.createElement('audio');
        audio.autoplay = true;
        audio.setAttribute('playsinline', 'true');
        audio.setAttribute('webkit-playsinline', 'true');
        audio.dataset.remoteTraderId = remoteTraderId;
        audioElementsRef.current.set(remoteTraderId, audio);
        if (!audio.parentElement) {
          audioContainerRef.current?.appendChild(audio);
        }
      }
      audio.volume = speakerVolumeRef.current;
      audio.muted = speakerVolumeRef.current <= 0;

      const existingStream = audio.srcObject instanceof MediaStream ? audio.srcObject : null;
      const existingTrack = existingStream?.getAudioTracks()[0] || null;
      const stream =
        existingTrack && existingTrack.id === audioTrack.id && existingStream
          ? existingStream
          : new MediaStream([audioTrack]);
      if (audio.srcObject !== stream) {
        audio.srcObject = stream;
      }
      if (selectedSpeakerDeviceIdRef.current) {
        void applySinkIdToAudioEl(audio, selectedSpeakerDeviceIdRef.current);
      }

      const setBackupWebAudioActive = (active: boolean) => {
        const ctx = audioContextRef.current;
        if (!ctx) return;
        if (!active) {
          const existing = backupAudioNodesRef.current.get(remoteTraderId);
          if (existing) {
            try {
              existing.gain.gain.setValueAtTime(0, ctx.currentTime);
            } catch {
              // ignore
            }
          }
          return;
        }
        try {
          if (ctx.state === 'suspended') {
            void ctx.resume().catch(() => undefined);
          }
          let node = backupAudioNodesRef.current.get(remoteTraderId);
          if (!node) {
            const src = ctx.createMediaStreamSource(stream);
            const gain = ctx.createGain();
            src.connect(gain);
            gain.connect(ctx.destination);
            node = { src, gain };
            backupAudioNodesRef.current.set(remoteTraderId, node);
          }
          node.gain.gain.setValueAtTime(speakerVolumeRef.current, ctx.currentTime);
        } catch {
          // ignore WebAudio fallback failure
        }
      };

      const attemptPlay = (fromGesture = false) => {
        if (!audio) return;
        if (fromGesture) {
          unlockAudioPlaybackContext();
        }
        audio.volume = speakerVolumeRef.current;
        audio.muted = speakerVolumeRef.current <= 0;
        if (speakerVolumeRef.current <= 0) {
          audioPlaybackStateRef.current = 'MUTED';
          setAudioPlaybackState('MUTED');
        }
        audio
          .play()
          .then(() => {
            lastAudioPlayErrorRef.current = '';
            setBackupWebAudioActive(false);
            const nextState: AudioPlaybackState = speakerVolumeRef.current <= 0 ? 'MUTED' : 'PLAYING';
            audioPlaybackStateRef.current = nextState;
            setAudioPlaybackState(nextState);
            if (remoteAudioBlockedRef.current) {
              remoteAudioBlockedRef.current = false;
              setRemoteAudioBlocked(false);
              recomputeRoomConnectionStatus(peerStatesRef.current, { remoteAudioBlocked: false });
            }
          })
          .catch((playErr: unknown) => {
            const errName = playErr instanceof Error ? playErr.name : 'PlaybackError';
            const errMsg = playErr instanceof Error ? playErr.message : String(playErr || 'play() rejected');
            lastAudioPlayErrorRef.current = `${errName}: ${errMsg}`.slice(0, 180);
            // Engage backup WebAudio routing if AudioContext is unlocked so remote voice plays on mobile
            setBackupWebAudioActive(true);
            remoteAudioBlockedRef.current = true;
            setRemoteAudioBlocked(true);
            audioPlaybackStateRef.current = 'BLOCKED';
            setAudioPlaybackState('BLOCKED');
            recomputeRoomConnectionStatus(peerStatesRef.current, { remoteAudioBlocked: true });
            reportCallDiagnostic({
              category: 'CALL_AUDIO_AUTOPLAY_BLOCKED',
              severity: 'WARN',
              message: `Remote audio play() rejected (${errName})`,
              detail: lastAudioPlayErrorRef.current,
            });
          });
      };

      audio.onplaying = () => {
        lastAudioPlayErrorRef.current = '';
        setBackupWebAudioActive(false);
        const nextState: AudioPlaybackState = speakerVolumeRef.current <= 0 ? 'MUTED' : 'PLAYING';
        audioPlaybackStateRef.current = nextState;
        setAudioPlaybackState(nextState);
        if (remoteAudioBlockedRef.current) {
          remoteAudioBlockedRef.current = false;
          setRemoteAudioBlocked(false);
          recomputeRoomConnectionStatus(peerStatesRef.current, { remoteAudioBlocked: false });
        }
      };
      audio.onpause = () => {
        if (
          inMeetingRef.current &&
          !remoteAudioBlockedRef.current &&
          document.visibilityState === 'visible' &&
          audio &&
          audio.srcObject &&
          !audio.ended
        ) {
          attemptPlay(false);
        }
      };
      audio.oncanplay = () => {
        if (audio && audio.paused && !remoteAudioBlockedRef.current) {
          attemptPlay(false);
        }
      };
      audioTrack.onunmute = () => {
        attemptPlay(false);
      };
      attemptPlay(false);
    },
    [applySinkIdToAudioEl, recomputeRoomConnectionStatus, reportCallDiagnostic, unlockAudioPlaybackContext]
  );

  const setSpeakerVolume = useCallback((volume: number) => {
    const clean = Math.min(1, Math.max(0, Number(volume) || 0));
    setSpeakerVolumeState(clean);
    speakerVolumeRef.current = clean;
    try {
      localStorage.setItem(SPEAKER_VOL_STORAGE_KEY, String(clean));
    } catch {
      // Ignore storage error
    }
    for (const audio of audioElementsRef.current.values()) {
      audio.volume = clean;
      audio.muted = clean <= 0;
    }
    const ctx = audioContextRef.current;
    if (ctx) {
      for (const b of backupAudioNodesRef.current.values()) {
        if (b.gain.gain.value > 0) {
          b.gain.gain.setValueAtTime(clean, ctx.currentTime);
        }
      }
    }
    if (audioElementsRef.current.size > 0) {
      const nextState: AudioPlaybackState =
        clean <= 0 ? 'MUTED' : remoteAudioBlockedRef.current ? 'BLOCKED' : 'PLAYING';
      audioPlaybackStateRef.current = nextState;
      setAudioPlaybackState(nextState);
    }
  }, []);

  const selectSpeakerDevice = useCallback(
    async (deviceId: string) => {
      setSelectedSpeakerDeviceId(deviceId);
      selectedSpeakerDeviceIdRef.current = deviceId;
      try {
        if (deviceId) localStorage.setItem(SPEAKER_DEVICE_STORAGE_KEY, deviceId);
        else localStorage.removeItem(SPEAKER_DEVICE_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
      for (const audio of audioElementsRef.current.values()) {
        await applySinkIdToAudioEl(audio, deviceId);
      }
    },
    [applySinkIdToAudioEl]
  );

  // Automatic autoplay unlock & AudioContext resume on first / any user interaction during active calls
  useEffect(() => {
    if (!inMeeting) return;
    const onUserInteraction = () => {
      unlockAudioPlaybackContext();
      let anyBlocked = false;
      let anyActive = false;
      for (const el of audioElementsRef.current.values()) {
        el.volume = speakerVolumeRef.current;
        el.muted = speakerVolumeRef.current <= 0;
        if (el.srcObject) {
          anyActive = true;
          if (el.paused) {
            el.play()
              .then(() => {
                const st: AudioPlaybackState = speakerVolumeRef.current <= 0 ? 'MUTED' : 'PLAYING';
                audioPlaybackStateRef.current = st;
                setAudioPlaybackState(st);
                if (remoteAudioBlockedRef.current) {
                  remoteAudioBlockedRef.current = false;
                  setRemoteAudioBlocked(false);
                  recomputeRoomConnectionStatus(peerStatesRef.current, { remoteAudioBlocked: false });
                }
              })
              .catch(() => {
                anyBlocked = true;
              });
          }
        }
      }
      if (anyActive && !anyBlocked && remoteAudioBlockedRef.current) {
        remoteAudioBlockedRef.current = false;
        setRemoteAudioBlocked(false);
        const st: AudioPlaybackState = speakerVolumeRef.current <= 0 ? 'MUTED' : 'PLAYING';
        audioPlaybackStateRef.current = st;
        setAudioPlaybackState(st);
        recomputeRoomConnectionStatus(peerStatesRef.current, { remoteAudioBlocked: false });
      }
    };
    const events = ['pointerdown', 'click', 'keydown', 'touchend'] as const;
    for (const ev of events) {
      window.addEventListener(ev, onUserInteraction, { passive: true, capture: true });
    }
    return () => {
      for (const ev of events) {
        window.removeEventListener(ev, onUserInteraction, { capture: true });
      }
    };
  }, [inMeeting, recomputeRoomConnectionStatus, unlockAudioPlaybackContext]);

  const startSpeakingMonitor = useCallback(
    (stream: MediaStream) => {
      stopSpeakingMonitor();
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      try {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => undefined);
        }
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        speakingAudioContextRef.current = ctx;
        const data = new Uint8Array(analyser.frequencyBinCount);
        speakingTimerRef.current = window.setInterval(() => {
          if (!inMeetingRef.current || isMutedRef.current) {
            if (lastSpeakingSentRef.current) {
              lastSpeakingSentRef.current = false;
              setIsSpeaking(false);
              sendWsMessage({ type: 'meeting:mic', payload: { micState: 'MIC_MUTED', speaking: false } });
            }
            return;
          }
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i];
          const avg = data.length > 0 ? sum / data.length : 0;
          const active = avg > 14;
          voiceDetectedRef.current = active;
          setIsSpeaking(active);
          if (active !== lastSpeakingSentRef.current) {
            lastSpeakingSentRef.current = active;
            sendWsMessage({
              type: 'meeting:mic',
              payload: { micState: 'MIC_ON', speaking: active },
            });
          }
        }, 320);
      } catch {
        // AudioContext optional for speaking highlight
      }
    },
    [sendWsMessage, stopSpeakingMonitor]
  );

  const configureVoiceSenderBitrate = useCallback(async (pc: RTCPeerConnection) => {
    try {
      const sender =
        findTransceiverByKind(pc, 'audio')?.sender ||
        pc.getSenders().find((s) => s.track?.kind === 'audio');
      if (!sender || typeof sender.getParameters !== 'function') return;
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = 48_000;
      (params.encodings[0] as RTCRtpEncodingParameters & { networkPriority?: string }).networkPriority = 'high';
      await sender.setParameters(params).catch(() => undefined);
    } catch {
      // Ignore browsers that reject audio sender parameter updates
    }
  }, []);

  const setSafeLocalDescription = useCallback(
    async (pc: RTCPeerConnection, desc: RTCSessionDescriptionInit) => {
      const tunedSdp = tuneOpusVoiceSdp(desc.sdp);
      if (tunedSdp) {
        try {
          await pc.setLocalDescription({ type: desc.type, sdp: tunedSdp });
          return;
        } catch {
          // Fall back to untuned SDP if browser rejects Opus fmtp edit
        }
      }
      await pc.setLocalDescription(desc);
    },
    []
  );

  const sendMeetingSignal = useCallback(
    (msg: {
      type: 'meeting:rtc_offer' | 'meeting:rtc_answer' | 'meeting:rtc_ice' | 'meeting:rtc_reoffer_request';
      payload: Record<string, unknown>;
    }) => {
      const normalizedPayload: Record<string, unknown> = { ...msg.payload };
      if ((msg.type === 'meeting:rtc_offer' || msg.type === 'meeting:rtc_answer') && normalizedPayload.sdp) {
        const s = normalizedPayload.sdp as RTCSessionDescription | RTCSessionDescriptionInit | string;
        if (typeof s === 'object' && s && typeof s.type === 'string' && typeof s.sdp === 'string') {
          normalizedPayload.sdp = { type: s.type, sdp: s.sdp };
        }
        if (msg.type === 'meeting:rtc_offer') sigStatsRef.current.txO += 1;
        if (msg.type === 'meeting:rtc_answer') sigStatsRef.current.txA += 1;
      }
      const wsSent = sendWsMessage({ type: msg.type, payload: normalizedPayload });
      const targetId = typeof normalizedPayload.targetTraderId === 'string' ? normalizedPayload.targetTraderId : '';
      const targetPc = targetId ? peersRef.current.get(targetId) : undefined;
      const peerAlreadyConnected = Boolean(
        targetPc &&
          (targetPc.connectionState === 'connected' ||
            targetPc.iceConnectionState === 'connected' ||
            targetPc.iceConnectionState === 'completed')
      );
      // Mirror SDP offer/answer/reoffer always AND mirror ICE over HTTPS while the peer isn't
      // connected yet so silent proxy WebSocket stalls on PC/mobile never drop the handshake.
      if (msg.type !== 'meeting:rtc_ice' || !wsSent || !peerAlreadyConnected) {
        void apiFetch('/api/meeting/signal', {
          method: 'POST',
          body: JSON.stringify({ type: msg.type, payload: normalizedPayload }),
        }).catch(() => undefined);
      }
    },
    [sendWsMessage]
  );

  const syncLocalTracksToPeer = useCallback(
    async (pc: RTCPeerConnection, allowCreateVideoTransceiver: boolean) => {
      const aTransceiverExisting = findTransceiverByKind(pc, 'audio');
      if (localStreamRef.current) {
        const audioTracks = localStreamRef.current.getAudioTracks().filter((t) => t.readyState === 'live');
        if (audioTracks.length > 0) {
          const aTrack = audioTracks[0];
          aTrack.enabled = !isMutedRef.current;
          if (aTransceiverExisting) {
            if (aTransceiverExisting.direction !== 'sendrecv') {
              aTransceiverExisting.direction = 'sendrecv';
            }
            if (aTransceiverExisting.sender && typeof aTransceiverExisting.sender.replaceTrack === 'function') {
              await aTransceiverExisting.sender.replaceTrack(aTrack).catch(() => undefined);
            }
          } else {
            pc.addTrack(aTrack, localStreamRef.current);
          }
          void configureVoiceSenderBitrate(pc);
        } else if (!aTransceiverExisting) {
          pc.addTransceiver('audio', { direction: 'sendrecv' });
        }
      } else if (!aTransceiverExisting) {
        pc.addTransceiver('audio', { direction: 'sendrecv' });
      }

      if (activeMeetingTypeRef.current === 'VIDEO') {
        const liveVTracks = localVideoStreamRef.current?.getVideoTracks().filter((t) => t.readyState === 'live') || [];
        const vTransceiver = findTransceiverByKind(pc, 'video');
        if (liveVTracks.length > 0 && localVideoStreamRef.current) {
          const vTrack = liveVTracks[0];
          vTrack.enabled = !isVideoMutedRef.current;
          let vSender: RTCRtpSender | null = null;
          if (vTransceiver) {
            if (vTransceiver.direction === 'recvonly' || vTransceiver.direction === 'inactive') {
              vTransceiver.direction = 'sendrecv';
            }
            if (vTransceiver.sender && typeof vTransceiver.sender.replaceTrack === 'function') {
              await vTransceiver.sender.replaceTrack(vTrack).catch(() => undefined);
              vSender = vTransceiver.sender;
            }
          } else {
            vSender = pc.addTrack(vTrack, localVideoStreamRef.current);
          }
          if (vSender && typeof vSender.getParameters === 'function') {
            try {
              const vParams = vSender.getParameters();
              if (!vParams.encodings || vParams.encodings.length === 0) {
                vParams.encodings = [{}];
              }
              vParams.encodings[0].maxBitrate = 1_200_000;
              void vSender.setParameters(vParams).catch(() => undefined);
            } catch {
              // Ignore unsupported video sender bitrate parameters
            }
          }
        } else if (allowCreateVideoTransceiver && !vTransceiver) {
          pc.addTransceiver('video', { direction: 'sendrecv' });
        }
      }
    },
    [configureVoiceSenderBitrate]
  );

  const triggerPeerIceRestart = useCallback(
    async (remoteTraderId: string, pc: RTCPeerConnection) => {
      const nowMs = Date.now();
      const lastRestart = lastIceRestartAtRef.current.get(remoteTraderId) || 0;
      if (nowMs - lastRestart < 4500) {
        return;
      }
      lastIceRestartAtRef.current.set(remoteTraderId, nowMs);
      const retries = peerRetryCountRef.current.get(remoteTraderId) || 0;
      peerRetryCountRef.current.set(remoteTraderId, retries + 1);
      try {
        pc.restartIce?.();
        if (pc.signalingState === 'stable') {
          makingOfferRef.current.set(remoteTraderId, true);
          const wantVideo = activeMeetingTypeRef.current === 'VIDEO';
          const offer = await pc.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: wantVideo,
            iceRestart: true,
          });
          await setSafeLocalDescription(pc, offer);
          sendMeetingSignal({
            type: 'meeting:rtc_offer',
            payload: {
              targetTraderId: remoteTraderId,
              meetingType: activeMeetingTypeRef.current,
              sdp: pc.localDescription || offer,
              iceRestart: true,
            },
          });
        }
      } catch (err) {
        lastConnectionErrorRef.current = err instanceof Error ? err.message : 'ICE restart failed';
      } finally {
        makingOfferRef.current.set(remoteTraderId, false);
      }
    },
    [sendMeetingSignal, setSafeLocalDescription]
  );

  const renegotiatePeer = useCallback(
    async (remoteTraderId: string, pc: RTCPeerConnection) => {
      if (pc.signalingState !== 'stable' || makingOfferRef.current.get(remoteTraderId)) return;
      try {
        makingOfferRef.current.set(remoteTraderId, true);
        const wantVideo = activeMeetingTypeRef.current === 'VIDEO';
        const offer = await pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: wantVideo,
        });
        await setSafeLocalDescription(pc, offer);
        sendMeetingSignal({
          type: 'meeting:rtc_offer',
          payload: {
            targetTraderId: remoteTraderId,
            meetingType: activeMeetingTypeRef.current,
            sdp: pc.localDescription || offer,
          },
        });
      } catch (err) {
        lastConnectionErrorRef.current = err instanceof Error ? err.message : 'Renegotiation failed';
      } finally {
        makingOfferRef.current.set(remoteTraderId, false);
      }
    },
    [sendMeetingSignal, setSafeLocalDescription]
  );

  const armPeerHandshakeTimers = useCallback(
    (remoteTraderId: string, pc: RTCPeerConnection) => {
      const existingReoffer = peerReofferTimersRef.current.get(remoteTraderId);
      if (existingReoffer !== undefined) window.clearTimeout(existingReoffer);
      const existingDeadline = peerDeadlineTimersRef.current.get(remoteTraderId);
      if (existingDeadline !== undefined) window.clearTimeout(existingDeadline);

      // Unlimited self-healing handshake loop: never kill the call after 25s.
      // Keeps retrying offer/answer (every 3.5s) and ICE restart (every 6s after SDP completes)
      // until the peer actually connects, leaves the meeting, or the user hangs up.
      const scheduleRetryTick = (delayMs: number) => {
        const prev = peerReofferTimersRef.current.get(remoteTraderId);
        if (prev !== undefined) window.clearTimeout(prev);
        const timer = window.setTimeout(() => {
          peerReofferTimersRef.current.delete(remoteTraderId);
          if (!inMeetingRef.current || peersRef.current.get(remoteTraderId) !== pc) return;
          if (
            pc.connectionState === 'connected' ||
            pc.iceConnectionState === 'connected' ||
            pc.iceConnectionState === 'completed'
          ) {
            return;
          }
          const myId = session?.sub || '';
          if (!pc.remoteDescription) {
            if (myId > remoteTraderId) {
              lastReofferReqAtRef.current.set(remoteTraderId, Date.now());
              sendMeetingSignal({
                type: 'meeting:rtc_reoffer_request',
                payload: { targetTraderId: remoteTraderId, meetingType: activeMeetingTypeRef.current },
              });
            } else if (myId < remoteTraderId) {
              if (pc.signalingState === 'have-local-offer' && pc.localDescription) {
                lastOfferSentAtRef.current.set(remoteTraderId, Date.now());
                sendMeetingSignal({
                  type: 'meeting:rtc_offer',
                  payload: {
                    targetTraderId: remoteTraderId,
                    meetingType: activeMeetingTypeRef.current,
                    sdp: pc.localDescription,
                  },
                });
              } else if (pc.signalingState === 'stable') {
                void renegotiatePeer(remoteTraderId, pc);
              }
            }
            scheduleRetryTick(3500);
          } else {
            // Remote SDP is present; if ICE is still stuck or failed, gently restart ICE
            if (myId < remoteTraderId && pc.iceConnectionState !== 'checking') {
              void triggerPeerIceRestart(remoteTraderId, pc);
            }
            scheduleRetryTick(6000);
          }
        }, delayMs);
        peerReofferTimersRef.current.set(remoteTraderId, timer);
      };
      scheduleRetryTick(3500);
    },
    [renegotiatePeer, sendMeetingSignal, session?.sub, triggerPeerIceRestart]
  );

  const ensurePeerConnection = useCallback(
    (remoteTraderId: string, opts?: { skipLocalTracksBeforeOffer?: boolean }): RTCPeerConnection => {
      const existing = peersRef.current.get(remoteTraderId);
      if (existing && existing.signalingState !== 'closed' && existing.connectionState !== 'closed') {
        return existing;
      }

      const pc = new RTCPeerConnection({
        iceServers: iceServersRef.current,
        iceCandidatePoolSize: 2,
      });
      peersRef.current.set(remoteTraderId, pc);
      peerRetryCountRef.current.set(remoteTraderId, 0);

      if (!opts?.skipLocalTracksBeforeOffer) {
        void syncLocalTracksToPeer(pc, true);
      }

      armPeerHandshakeTimers(remoteTraderId, pc);

      pc.onicecandidate = (evt) => {
        if (evt.candidate) {
          sendMeetingSignal({
            type: 'meeting:rtc_ice',
            payload: {
              targetTraderId: remoteTraderId,
              meetingType: activeMeetingTypeRef.current,
              candidate: evt.candidate.toJSON ? evt.candidate.toJSON() : evt.candidate,
            },
          });
        }
      };

      pc.onicecandidateerror = (evt) => {
        const errEvt = evt as RTCPeerConnectionIceErrorEvent;
        const code = errEvt?.errorCode;
        const msg = errEvt?.errorText || '';
        const url = errEvt?.url || '';
        if (code && code >= 400) {
          lastConnectionErrorRef.current = `ICE ${code}${msg ? `: ${msg}` : ''}`;
          if (code === 401 || code === 403 || /turn/i.test(url)) {
            reportCallDiagnostic({
              category: code === 401 || code === 403 ? 'CALL_TURN_AUTH_FAILED' : 'CALL_ICE_CANDIDATE_ERROR',
              severity: 'WARN',
              message: `ICE/TURN candidate error ${code}${msg ? `: ${msg}` : ''}`,
              detail: url ? `server=${url}` : undefined,
              iceState: pc.iceConnectionState,
              peerState: pc.connectionState,
            });
          }
        }
      };

      const registerRemoteVideoTrack = (vTrack: MediaStreamTrack) => {
        remoteVideoTracksRef.current.set(remoteTraderId, vTrack);
        const existingStream = remoteVideoStreamsRef.current.get(remoteTraderId);
        const alreadyHasExactTrack = Boolean(
          existingStream && existingStream.getVideoTracks().some((t) => t.id === vTrack.id)
        );
        if (!alreadyHasExactTrack) {
          const stream = existingStream || new MediaStream();
          for (const oldTrack of stream.getVideoTracks()) {
            if (oldTrack.id !== vTrack.id) {
              try {
                stream.removeTrack(oldTrack);
              } catch {
                // Ignore removeTrack errors
              }
            }
          }
          stream.addTrack(vTrack);
          remoteVideoStreamsRef.current.set(remoteTraderId, stream);
          setRemoteVideoStreams((prev) => ({
            ...prev,
            [remoteTraderId]: stream,
          }));
        }
        vTrack.onunmute = () => {
          // Do NOT recreate MediaStream (keeps <video>.srcObject decoder active); just trigger UI re-eval
          setRemoteVideoVersion((n) => (n + 1) % 1_000_000);
        };
        vTrack.onended = () => {
          if (remoteVideoTracksRef.current.get(remoteTraderId)?.id === vTrack.id) {
            remoteVideoTracksRef.current.delete(remoteTraderId);
          }
          const st = remoteVideoStreamsRef.current.get(remoteTraderId);
          if (st) {
            try {
              st.removeTrack(vTrack);
            } catch {
              // ignore
            }
          }
          setRemoteVideoStreams((prev) => {
            const cur = prev[remoteTraderId];
            if (!cur || (cur.getVideoTracks().length > 0 && cur.getVideoTracks().some((t) => t.readyState === 'live'))) {
              return prev;
            }
            const next = { ...prev };
            delete next[remoteTraderId];
            return next;
          });
        };
      };

      pc.ontrack = (evt) => {
        if (evt.track?.kind === 'audio') {
          attachRemoteAudio(remoteTraderId, evt.track);
          return;
        }
        if (evt.track?.kind === 'video') {
          registerRemoteVideoTrack(evt.track);
          return;
        }
        const stream = evt.streams?.[0] || null;
        if (!stream) return;
        const aTrack = stream.getAudioTracks()[0];
        if (aTrack) attachRemoteAudio(remoteTraderId, aTrack);
        const vTrack = stream.getVideoTracks()[0];
        if (vTrack) registerRemoteVideoTrack(vTrack);
      };

      const handleConnTransition = () => {
        const state = pc.connectionState;
        const iceState = pc.iceConnectionState;
        const nextPeerStates: Record<string, RTCPeerConnectionState> = {
          ...peerStatesRef.current,
          [remoteTraderId]: state,
        };
        peerStatesRef.current = nextPeerStates;

        const clearTimers = () => {
          const t = reconnectTimersRef.current.get(remoteTraderId);
          if (t !== undefined) {
            window.clearTimeout(t);
            reconnectTimersRef.current.delete(remoteTraderId);
          }
          const rt = peerReofferTimersRef.current.get(remoteTraderId);
          if (rt !== undefined) {
            window.clearTimeout(rt);
            peerReofferTimersRef.current.delete(remoteTraderId);
          }
          const dt = peerDeadlineTimersRef.current.get(remoteTraderId);
          if (dt !== undefined) {
            window.clearTimeout(dt);
            peerDeadlineTimersRef.current.delete(remoteTraderId);
          }
        };

        if (state === 'connected' || iceState === 'connected' || iceState === 'completed') {
          clearTimers();
          peerRetryCountRef.current.set(remoteTraderId, 0);
          if (peerTimedOutRef.current) {
            peerTimedOutRef.current = false;
            setPeerTimedOut(false);
          }
          lastConnectionErrorRef.current = '';
          const roomStatusAfterTransition = recomputeRoomConnectionStatus(nextPeerStates, { peerTimedOut: false });
          setPeerStates(nextPeerStates);
          sendWsMessage({
            type: 'meeting:connection',
            payload: { meetingType: activeMeetingTypeRef.current, connectionStatus: roomStatusAfterTransition },
          });
        } else if (state === 'connecting' || state === 'new') {
          const roomStatusAfterTransition = recomputeRoomConnectionStatus(nextPeerStates);
          setPeerStates(nextPeerStates);
          sendWsMessage({
            type: 'meeting:connection',
            payload: { meetingType: activeMeetingTypeRef.current, connectionStatus: roomStatusAfterTransition },
          });
        } else if (state === 'disconnected' || iceState === 'disconnected') {
          const roomStatusAfterTransition = recomputeRoomConnectionStatus(nextPeerStates);
          setPeerStates(nextPeerStates);
          lastConnectionErrorRef.current = 'Peer connection temporarily interrupted; restarting ICE...';
          sendWsMessage({
            type: 'meeting:connection',
            payload: { meetingType: activeMeetingTypeRef.current, connectionStatus: 'RECONNECTING' },
          });
          if (!reconnectTimersRef.current.has(remoteTraderId)) {
            const timerId = window.setTimeout(() => {
              reconnectTimersRef.current.delete(remoteTraderId);
              if (pc.connectionState === 'disconnected' || pc.iceConnectionState === 'disconnected') {
                void triggerPeerIceRestart(remoteTraderId, pc);
              }
            }, 3000);
            reconnectTimersRef.current.set(remoteTraderId, timerId);
          }
        } else if (state === 'failed' || iceState === 'failed') {
          const recon = reconnectTimersRef.current.get(remoteTraderId);
          if (recon !== undefined) {
            window.clearTimeout(recon);
            reconnectTimersRef.current.delete(remoteTraderId);
          }
          const retries = peerRetryCountRef.current.get(remoteTraderId) || 0;
          const retryDelayMs = Math.min(8000, 2000 + retries * 1500);
          lastConnectionErrorRef.current = turnConfiguredRef.current
            ? 'Reconnecting audio relay...'
            : 'Still negotiating peer connection...';
          setPeerStates(nextPeerStates);
          sendWsMessage({
            type: 'meeting:connection',
            payload: { meetingType: activeMeetingTypeRef.current, connectionStatus: 'RECONNECTING' },
          });
          if (retries === 2) {
            reportCallDiagnostic({
              category: turnConfiguredRef.current ? 'CALL_ICE_CONNECTION_FAILED' : 'CALL_TURN_RELAY_MISSING',
              severity: 'WARN',
              message: lastConnectionErrorRef.current,
              iceState,
              peerState: state,
            });
          }
          const timerId = window.setTimeout(() => {
            reconnectTimersRef.current.delete(remoteTraderId);
            if (!inMeetingRef.current || peersRef.current.get(remoteTraderId) !== pc) return;
            if (pc.connectionState !== 'connected' && pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed') {
              void triggerPeerIceRestart(remoteTraderId, pc);
            }
          }, retryDelayMs);
          reconnectTimersRef.current.set(remoteTraderId, timerId);
        } else {
          setPeerStates(nextPeerStates);
          recomputeRoomConnectionStatus(nextPeerStates);
        }
      };

      pc.onconnectionstatechange = handleConnTransition;
      pc.oniceconnectionstatechange = handleConnTransition;
      pc.onsignalingstatechange = handleConnTransition;

      return pc;
    },
    [
      armPeerHandshakeTimers,
      attachRemoteAudio,
      recomputeRoomConnectionStatus,
      reportCallDiagnostic,
      sendWsMessage,
      syncLocalTracksToPeer,
      triggerPeerIceRestart,
    ]
  );

  const handleRtcSignalPacket = useCallback(
    async (type: string, payload: any) => {
      if (!inMeetingRef.current || !payload?.fromTraderId) return;
      if (payload.meetingType && payload.meetingType !== activeMeetingTypeRef.current) return;
      if (payload.sigId && typeof payload.sigId === 'string') {
        if (seenSignalIdsRef.current.has(payload.sigId)) return;
        seenSignalIdsRef.current.add(payload.sigId);
        if (seenSignalIdsRef.current.size > 400) {
          const oldest = seenSignalIdsRef.current.values().next().value;
          if (oldest) seenSignalIdsRef.current.delete(oldest);
        }
      }
      if (type === 'meeting:rtc_offer') sigStatsRef.current.rxO += 1;
      if (type === 'meeting:rtc_answer') sigStatsRef.current.rxA += 1;
      const fromId = String(payload.fromTraderId);
      const myId = session?.sub || '';

      if (type === 'meeting:rtc_reoffer_request') {
        const pc = peersRef.current.get(fromId);
        if (pc && pc.connectionState !== 'connected' && pc.connectionState !== 'closed') {
          if (pc.signalingState === 'have-local-offer' && pc.localDescription) {
            // Re-send pending offer immediately (previously dropped silently!)
            lastOfferSentAtRef.current.set(fromId, Date.now());
            sendMeetingSignal({
              type: 'meeting:rtc_offer',
              payload: {
                targetTraderId: fromId,
                meetingType: activeMeetingTypeRef.current,
                sdp: pc.localDescription,
              },
            });
          } else if (pc.signalingState === 'stable') {
            if (!pc.remoteDescription) {
              await renegotiatePeer(fromId, pc);
            } else {
              await triggerPeerIceRestart(fromId, pc);
            }
          }
        } else if (myId < fromId) {
          const freshPc = ensurePeerConnection(fromId);
          await renegotiatePeer(fromId, freshPc);
        }
        return;
      }

      if (type === 'meeting:rtc_peer_unavailable') {
        const unavailableId = String(payload?.targetTraderId || fromId);
        const pc = peersRef.current.get(unavailableId);
        if (pc && pc.connectionState !== 'connected' && pc.connectionState !== 'closed' && !pc.remoteDescription) {
          const tries = peerUnavailableRetriesRef.current.get(unavailableId) || 0;
          if (tries < 4) {
            peerUnavailableRetriesRef.current.set(unavailableId, tries + 1);
            window.setTimeout(() => {
              if (!inMeetingRef.current || peersRef.current.get(unavailableId) !== pc || pc.remoteDescription) return;
              if (pc.signalingState === 'have-local-offer' && pc.localDescription) {
                lastOfferSentAtRef.current.set(unavailableId, Date.now());
                sendMeetingSignal({
                  type: 'meeting:rtc_offer',
                  payload: {
                    targetTraderId: unavailableId,
                    meetingType: activeMeetingTypeRef.current,
                    sdp: pc.localDescription,
                  },
                });
              } else if (pc.signalingState === 'stable' && myId < unavailableId) {
                void renegotiatePeer(unavailableId, pc);
              }
            }, 1500);
          } else {
            lastConnectionErrorRef.current = 'Remote participant exited or is temporarily unavailable.';
          }
        }
        return;
      }

      if (type === 'meeting:rtc_offer' && payload?.sdp) {
        const existingPc = peersRef.current.get(fromId);
        if (existingPc && (existingPc.connectionState === 'failed' || existingPc.connectionState === 'closed')) {
          cleanupPeer(fromId);
        }
        const hadExistingPc = peersRef.current.has(fromId);
        const pc = ensurePeerConnection(fromId, { skipLocalTracksBeforeOffer: !hadExistingPc });
        // Ignore duplicate re-sent offers from dual-channel retry loops once already connected
        if (
          hadExistingPc &&
          !payload?.iceRestart &&
          (pc.connectionState === 'connected' ||
            pc.iceConnectionState === 'connected' ||
            pc.iceConnectionState === 'completed')
        ) {
          return;
        }
        const polite = myId > fromId;
        const offerCollision = Boolean(makingOfferRef.current.get(fromId)) || pc.signalingState !== 'stable';
        const ignoreOffer = !polite && offerCollision;
        ignoreOfferRef.current.set(fromId, ignoreOffer);
        if (ignoreOffer) return;

        try {
          if (pc.signalingState === 'have-local-offer') {
            try {
              await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
            } catch {
              await pc.setLocalDescription({ type: 'rollback' }).catch(() => undefined);
              await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
            }
          } else {
            await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          }

          await syncLocalTracksToPeer(pc, false);

          const queued = pendingIceRef.current.get(fromId) || [];
          pendingIceRef.current.delete(fromId);
          for (const cand of queued) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => undefined);
          }

          const answer = await pc.createAnswer();
          await setSafeLocalDescription(pc, answer);
          sendMeetingSignal({
            type: 'meeting:rtc_answer',
            payload: {
              targetTraderId: fromId,
              meetingType: activeMeetingTypeRef.current,
              sdp: pc.localDescription || answer,
            },
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'SDP offer handling failed';
          lastConnectionErrorRef.current = errMsg;
          reportCallDiagnostic({
            category: 'CALL_SDP_NEGOTIATION_ERROR',
            severity: 'WARN',
            message: `Failed handling remote offer: ${errMsg}`,
            iceState: pc.iceConnectionState,
            peerState: pc.connectionState,
          });
        }
        return;
      }

      if (type === 'meeting:rtc_answer' && payload?.sdp) {
        const pc = peersRef.current.get(fromId);
        if (pc && pc.signalingState !== 'stable') {
          try {
            await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
            const queued = pendingIceRef.current.get(fromId) || [];
            pendingIceRef.current.delete(fromId);
            for (const cand of queued) {
              await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => undefined);
            }
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : 'SDP answer handling failed';
            lastConnectionErrorRef.current = errMsg;
            reportCallDiagnostic({
              category: 'CALL_SDP_NEGOTIATION_ERROR',
              severity: 'WARN',
              message: `Failed applying remote answer: ${errMsg}`,
              iceState: pc.iceConnectionState,
              peerState: pc.connectionState,
            });
          }
        }
        return;
      }

      if (type === 'meeting:rtc_ice' && payload?.candidate) {
        if (ignoreOfferRef.current.get(fromId)) return;
        const pc = peersRef.current.get(fromId);
        if (pc && pc.remoteDescription) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
          } catch {
            // Ignore stale ICE candidate
          }
        } else {
          const q = pendingIceRef.current.get(fromId) || [];
          q.push(payload.candidate as RTCIceCandidateInit);
          pendingIceRef.current.set(fromId, q.slice(-80));
        }
      }
    },
    [
      cleanupPeer,
      ensurePeerConnection,
      renegotiatePeer,
      reportCallDiagnostic,
      sendMeetingSignal,
      session?.sub,
      setSafeLocalDescription,
      syncLocalTracksToPeer,
      triggerPeerIceRestart,
    ]
  );

  const syncPeersWithParticipants = useCallback(
    async (state: GlobalMeetingState) => {
      if (!session || !inMeetingRef.current || (state.status !== 'LIVE' && state.status !== 'LOCKED')) return;
      const myId = session.sub;
      const remoteParticipants = state.participants.filter((p) => p.traderId && p.traderId !== myId);
      const remoteIds = new Set(remoteParticipants.map((p) => p.traderId));

      for (const existingId of Array.from(peersRef.current.keys())) {
        if (!remoteIds.has(existingId)) {
          cleanupPeer(existingId);
        }
      }

      if (remoteIds.size === 0) {
        if (peerTimedOutRef.current) {
          peerTimedOutRef.current = false;
          setPeerTimedOut(false);
        }
        recomputeRoomConnectionStatus(peerStatesRef.current, { peerTimedOut: false });
      }

      const wantVideo = (state.meetingType || activeMeetingTypeRef.current) === 'VIDEO';
      for (const participant of remoteParticipants) {
        const remoteId = participant.traderId;
        const prevJoinedAt = peerJoinedAtRef.current.get(remoteId);
        if (prevJoinedAt && participant.joinedAt && prevJoinedAt !== participant.joinedAt) {
          cleanupPeer(remoteId);
        }
        if (participant.joinedAt) {
          peerJoinedAtRef.current.set(remoteId, participant.joinedAt);
        }

        const existingPc = peersRef.current.get(remoteId);
        const isOfferer = myId < remoteId;
        if (!existingPc || existingPc.connectionState === 'closed') {
          const pc = ensurePeerConnection(remoteId, { skipLocalTracksBeforeOffer: !isOfferer });
          // Deterministic tie-breaker: lexicographically smaller ID initiates offer; Perfect Negotiation resolves any glare
          if (isOfferer && pc.signalingState === 'stable' && !makingOfferRef.current.get(remoteId)) {
            try {
              makingOfferRef.current.set(remoteId, true);
              await syncLocalTracksToPeer(pc, true);
              const offer = await pc.createOffer({
                offerToReceiveAudio: true,
                offerToReceiveVideo: wantVideo,
              });
              await setSafeLocalDescription(pc, offer);
              lastOfferSentAtRef.current.set(remoteId, Date.now());
              sendMeetingSignal({
                type: 'meeting:rtc_offer',
                payload: {
                  targetTraderId: remoteId,
                  meetingType: activeMeetingTypeRef.current,
                  sdp: pc.localDescription || offer,
                },
              });
            } catch (err) {
              lastConnectionErrorRef.current = err instanceof Error ? err.message : 'Offer creation failed';
            } finally {
              makingOfferRef.current.set(remoteId, false);
            }
          }
        } else if (!existingPc.remoteDescription && existingPc.connectionState !== 'connected') {
          const nowMs = Date.now();
          if (isOfferer && existingPc.signalingState === 'have-local-offer' && existingPc.localDescription) {
            const lastSent = lastOfferSentAtRef.current.get(remoteId) || 0;
            if (nowMs - lastSent > 1500) {
              lastOfferSentAtRef.current.set(remoteId, nowMs);
              sendMeetingSignal({
                type: 'meeting:rtc_offer',
                payload: {
                  targetTraderId: remoteId,
                  meetingType: activeMeetingTypeRef.current,
                  sdp: existingPc.localDescription,
                },
              });
            }
          } else if (isOfferer && existingPc.signalingState === 'stable' && !makingOfferRef.current.get(remoteId)) {
            const lastSent = lastOfferSentAtRef.current.get(remoteId) || 0;
            if (nowMs - lastSent > 1500) {
              lastOfferSentAtRef.current.set(remoteId, nowMs);
              void renegotiatePeer(remoteId, existingPc);
            }
          } else if (!isOfferer) {
            const lastReq = lastReofferReqAtRef.current.get(remoteId) || 0;
            if (nowMs - lastReq > 2000) {
              lastReofferReqAtRef.current.set(remoteId, nowMs);
              sendMeetingSignal({
                type: 'meeting:rtc_reoffer_request',
                payload: { targetTraderId: remoteId, meetingType: activeMeetingTypeRef.current },
              });
            }
          }
        }
      }

      recomputeRoomConnectionStatus(peerStatesRef.current);
    },
    [
      cleanupPeer,
      ensurePeerConnection,
      recomputeRoomConnectionStatus,
      renegotiatePeer,
      sendMeetingSignal,
      session,
      setSafeLocalDescription,
      syncLocalTracksToPeer,
    ]
  );

  const refreshStatus = useCallback(async () => {
    if (!session) return;
    try {
      const [statusRes, iceRes] = await Promise.all([
        apiFetch<{
          meeting: GlobalMeetingState;
          slots?: MeetingSlotsSummary;
          sfuStatus?: MeetingSfuStatus;
          access: MeetingUserAccessResult;
          accessByType?: Record<MeetingType, MeetingUserAccessResult>;
        }>(`/api/meeting/status?meetingType=${activeMeetingTypeRef.current}`),
        apiFetch<{ iceServers: RTCIceServer[]; turnConfigured?: boolean }>('/api/meeting/ice-config').catch(() => null),
      ]);
      if (statusRes.slots) setSlots(statusRes.slots);
      if (statusRes.sfuStatus) setSfuStatus(statusRes.sfuStatus);
      if (statusRes.accessByType) setAccessByType(statusRes.accessByType);
      const targetMeeting = statusRes.slots?.[activeMeetingTypeRef.current] || statusRes.meeting;
      if (targetMeeting) {
        setMeeting(targetMeeting);
        const meJoined = targetMeeting.participants.some((p) => p.traderId === session.sub);
        if (inMeetingRef.current && !joiningTypeRef.current && (!meJoined || (targetMeeting.status !== 'LIVE' && targetMeeting.status !== 'LOCKED'))) {
          cleanupAllMediaAndPeers();
        }
      }
      if (statusRes.access) setAccess(statusRes.access);
      if (iceRes?.iceServers?.length) {
        iceServersRef.current = iceRes.iceServers;
        turnConfiguredRef.current = Boolean(iceRes.turnConfigured);
        setIceServers(iceRes.iceServers);
      }
    } catch {
      // Ignore transient status fetch failure
    }
  }, [cleanupAllMediaAndPeers, session]);

  useEffect(() => {
    if (!session) {
      cleanupAllMediaAndPeers();
      setMeeting(null);
      setSlots(null);
      setAccess(null);
      setAccessByType(null);
      return;
    }
    void refreshStatus();
  }, [cleanupAllMediaAndPeers, refreshStatus, session]);

  // Listen to Meeting WebSocket messages bridged from App.tsx
  useEffect(() => {
    const onWsPacket = async (evt: Event) => {
      const detail = (evt as CustomEvent<{ type: string; payload: any }>).detail;
      if (!detail) return;
      const { type, payload } = detail;

      if (type === 'vip:init') {
        if (payload?.slots) setSlots(payload.slots as MeetingSlotsSummary);
        if (payload?.sfuStatus) setSfuStatus(payload.sfuStatus as MeetingSfuStatus);
        const initMeeting = (payload?.slots?.[activeMeetingTypeRef.current] || payload?.meeting) as GlobalMeetingState | undefined;
        if (initMeeting) {
          setMeeting(initMeeting);
        }
        return;
      }

      if (type === 'meeting:slots' && payload) {
        const nextSlots = payload as MeetingSlotsSummary;
        setSlots(nextSlots);
        const mySlotState = nextSlots[activeMeetingTypeRef.current];
        if (mySlotState) {
          setMeeting(mySlotState);
          if (inMeetingRef.current && !joiningTypeRef.current && mySlotState.status !== 'LIVE' && mySlotState.status !== 'LOCKED') {
            cleanupAllMediaAndPeers();
          }
        }
        return;
      }

      if (type === 'meeting:state' && payload) {
        const next = payload as GlobalMeetingState;
        if (!next.meetingType || next.meetingType === activeMeetingTypeRef.current || !inMeetingRef.current) {
          setMeeting(next);
        }
        if (inMeetingRef.current && (!next.meetingType || next.meetingType === activeMeetingTypeRef.current)) {
          if (next.status !== 'LIVE' && next.status !== 'LOCKED') {
            cleanupAllMediaAndPeers();
          } else {
            void syncPeersWithParticipants(next);
          }
        }
        return;
      }

      if (type === 'meeting:ended') {
        if (!payload?.meetingType || payload.meetingType === activeMeetingTypeRef.current) {
          cleanupAllMediaAndPeers({ markEnded: true });
          setActionError(payload?.reason ? `Meeting ended: ${payload.reason}` : 'Call ended.');
        }
        void refreshStatus();
        return;
      }

      if (type === 'meeting:kicked') {
        if (!payload?.meetingType || payload.meetingType === activeMeetingTypeRef.current) {
          cleanupAllMediaAndPeers({ markEnded: true });
          setActionError(payload?.reason || 'Removed from the Meeting Room by administrator.');
        }
        void refreshStatus();
        return;
      }

      if (type === 'meeting:error' && payload?.error) {
        setActionError(String(payload.error));
        return;
      }

      if (
        type === 'meeting:rtc_offer' ||
        type === 'meeting:rtc_answer' ||
        type === 'meeting:rtc_ice' ||
        type === 'meeting:rtc_reoffer_request' ||
        type === 'meeting:rtc_peer_unavailable'
      ) {
        if (inMeetingRef.current) {
          await handleRtcSignalPacket(type, payload);
        } else if (
          joiningTypeRef.current &&
          (!payload?.meetingType || payload.meetingType === joiningTypeRef.current)
        ) {
          // Buffer early WebRTC signaling sent while /api/meeting/start or /join HTTP call is still returning
          pendingSignalsRef.current.push({ type, payload });
          if (pendingSignalsRef.current.length > 200) {
            pendingSignalsRef.current = pendingSignalsRef.current.slice(-200);
          }
        }
      }
    };

    window.addEventListener('ah-meeting-ws', onWsPacket);
    return () => window.removeEventListener('ah-meeting-ws', onWsPacket);
  }, [cleanupAllMediaAndPeers, handleRtcSignalPacket, refreshStatus, syncPeersWithParticipants]);

  // Re-sync WS meeting membership if WebSocket reconnects while user is inMeeting
  useEffect(() => {
    if (
      wsConnected &&
      inMeetingRef.current &&
      (meetingRef.current?.status === 'LIVE' || meetingRef.current?.status === 'LOCKED')
    ) {
      const liveMic = hasLiveAudioTrack(localStreamRef.current);
      const currentStatus = recomputeRoomConnectionStatus(peerStatesRef.current, { hasLiveMic: liveMic });
      sendWsMessage({
        type: 'meeting:join',
        payload: {
          meetingType: activeMeetingTypeRef.current,
          micState: liveMic && !isMutedRef.current ? 'MIC_ON' : 'MIC_MUTED',
          videoMuted: isVideoMutedRef.current,
          connectionStatus: currentStatus,
        },
      });
      if (meetingRef.current) {
        void syncPeersWithParticipants(meetingRef.current);
      }
    }
  }, [recomputeRoomConnectionStatus, sendWsMessage, syncPeersWithParticipants, wsConnected]);

  // Lightweight HTTP signaling mailbox poller (runs ONLY while any peer isn't connected yet!)
  useEffect(() => {
    if (!inMeeting || !session) return;
    let active = true;
    const pollTimer = window.setInterval(() => {
      if (!active || !inMeetingRef.current) return;
      const peers = Array.from(peersRef.current.values());
      const needsSignals =
        peers.length === 0 ||
        peers.some((pc) => pc.connectionState !== 'connected' && pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed');
      if (!needsSignals) return;
      void apiFetch<{ signals?: Array<{ sigId?: string; type: string; payload: Record<string, unknown> }> }>(
        '/api/meeting/signals'
      )
        .then((res) => {
          if (!active || !Array.isArray(res?.signals)) return;
          for (const pkt of res.signals) {
            if (pkt?.type && pkt?.payload) {
              void handleRtcSignalPacket(pkt.type, { ...pkt.payload, sigId: pkt.sigId || pkt.payload.sigId });
            }
          }
        })
        .catch(() => undefined);
    }, 1200);
    return () => {
      active = false;
      window.clearInterval(pollTimer);
    };
  }, [handleRtcSignalPacket, inMeeting, session]);

  const refreshMicDiagnostics = useCallback(async (): Promise<MicDiagnostics> => {
    const secureContext = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : true;
    const mediaDevicesSupported =
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');

    let permissionState: MicPermissionState = mediaDevicesSupported ? 'unknown' : 'unsupported';
    let audioInputCount = 0;
    let selectedDeviceLabel = '';
    const framePolicyBlocked = isMicrophoneBlockedByFramePolicy();

    if (mediaDevicesSupported && navigator.permissions?.query) {
      try {
        const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        if (status.state === 'granted' || status.state === 'denied' || status.state === 'prompt') {
          permissionState = status.state;
        }
      } catch {
        // Firefox/Safari may throw on permissions.query('microphone')
      }
    }

    if (mediaDevicesSupported && navigator.mediaDevices.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const inputs = devices.filter((d) => d.kind === 'audioinput');
        const outputs = devices.filter((d) => d.kind === 'audiooutput');
        audioInputCount = inputs.length;
        setAudioInputDevices(
          inputs.map((d, idx) => ({
            deviceId: d.deviceId,
            label: d.label || `Microphone ${idx + 1}`,
          }))
        );
        setAudioOutputDevices(
          outputs.map((d, idx) => ({
            deviceId: d.deviceId,
            label: d.label || `Speaker ${idx + 1}`,
          }))
        );
        const preferred =
          inputs.find((d) => d.deviceId && d.deviceId === selectedMicDeviceIdRef.current) ||
          inputs.find((d) => Boolean(d.label));
        if (preferred?.label) selectedDeviceLabel = preferred.label;
      } catch {
        // Ignore device enumeration failure
      }
    }

    let errorCode: MicErrorCode = 'NONE';
    let errorMessage = '';
    let guidance = '';

    if (!secureContext) {
      errorCode = 'INSECURE_CONTEXT';
      errorMessage = 'Microphone access requires a secure HTTPS or localhost origin.';
      guidance = 'Open AH TRADING over a secure HTTPS URL (or localhost) to allow browser microphone capture.';
    } else if (!mediaDevicesSupported) {
      errorCode = 'UNSUPPORTED_API';
      errorMessage = 'Browser or device does not support WebRTC microphone capture (MediaDevices API).';
      guidance = 'Use a modern version of Chrome, Edge, Firefox, or Safari over HTTPS.';
    } else if (framePolicyBlocked) {
      errorCode = 'IFRAME_POLICY_BLOCKED';
      errorMessage = 'Microphone access is blocked by the embedding frame Permissions-Policy.';
      guidance = `Open AH TRADING directly in a top-level Chrome tab over HTTPS. ${ANDROID_CHROME_MIC_GUIDANCE}`;
    } else if (permissionState === 'denied') {
      errorCode = 'PERMISSION_DENIED';
      errorMessage = 'Browser microphone permission was previously blocked.';
      guidance = ANDROID_CHROME_MIC_GUIDANCE;
    } else if (audioInputCount === 0 && permissionState === 'granted') {
      errorCode = 'NO_MICROPHONE_FOUND';
      errorMessage = 'Microphone unavailable: no microphone input hardware was detected on this device.';
      guidance = 'Connect or enable a microphone in device audio settings and tap Retry Mic Permission.';
    }

    const next: MicDiagnostics = {
      secureContext,
      mediaDevicesSupported,
      permissionState,
      audioInputCount,
      selectedDeviceLabel,
      errorCode,
      errorMessage,
      guidance,
      checkedAt: new Date().toISOString(),
    };
    micErrorCodeRef.current = errorCode;
    setMicDiagnostics(next);
    return next;
  }, []);

  useEffect(() => {
    void refreshMicDiagnostics();

    const devices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    const onDeviceChange = () => {
      void refreshMicDiagnostics();
    };
    devices?.addEventListener?.('devicechange', onDeviceChange);

    let permStatus: PermissionStatus | null = null;
    let onPermChange: (() => void) | null = null;
    let camPermStatus: PermissionStatus | null = null;
    let onCamPermChange: (() => void) | null = null;
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((status) => {
          permStatus = status;
          onPermChange = () => {
            void refreshMicDiagnostics();
          };
          status.addEventListener?.('change', onPermChange);
        })
        .catch(() => undefined);

      navigator.permissions
        .query({ name: 'camera' as PermissionName })
        .then((status) => {
          camPermStatus = status;
          const syncCamState = () => {
            if (status.state === 'granted') {
              setCameraPermissionState('granted');
              setCameraError('');
            } else if (status.state === 'denied') {
              setCameraPermissionState('denied');
            } else {
              setCameraPermissionState('unknown');
            }
          };
          syncCamState();
          onCamPermChange = syncCamState;
          status.addEventListener?.('change', onCamPermChange);
        })
        .catch(() => undefined);
    }

    return () => {
      devices?.removeEventListener?.('devicechange', onDeviceChange);
      if (permStatus && onPermChange) {
        permStatus.removeEventListener?.('change', onPermChange);
      }
      if (camPermStatus && onCamPermChange) {
        camPermStatus.removeEventListener?.('change', onCamPermChange);
      }
    };
  }, [refreshMicDiagnostics]);

  const stopLocalMediaOnly = useCallback(() => {
    stopSpeakingMonitor();
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        try {
          track.onended = null;
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
      localStreamRef.current = null;
    }
    setHasLiveMicTrack(false);
  }, [stopSpeakingMonitor]);

  const acquireLocalMicrophone = useCallback(
    async (overrideDeviceId?: string, opts?: { force?: boolean }): Promise<MediaStream | null> => {
      setMicPermissionError('');
      const targetDeviceId =
        overrideDeviceId !== undefined ? overrideDeviceId : selectedMicDeviceIdRef.current;

      // Reuse already-live microphone track if same device and not forced
      const currentStream = localStreamRef.current;
      const currentTrack = currentStream?.getAudioTracks().find((t) => t.readyState === 'live');
      if (!opts?.force && currentStream && currentTrack) {
        const currentDeviceId = currentTrack.getSettings?.().deviceId || '';
        const sameDevice =
          !targetDeviceId || !currentDeviceId || currentDeviceId === targetDeviceId;
        if (sameDevice) {
          setHasLiveMicTrack(true);
          micErrorCodeRef.current = 'NONE';
          setMicDiagnostics((prev) => ({
            ...prev,
            permissionState: 'granted',
            selectedDeviceLabel: currentTrack.label || prev.selectedDeviceLabel || 'Default Microphone',
            errorCode: 'NONE',
            errorMessage: '',
            guidance: '',
            checkedAt: new Date().toISOString(),
          }));
          return currentStream;
        }
      }

      if (typeof window !== 'undefined' && !window.isSecureContext) {
        const classified = classifyMicAcquisitionError(new Error('Insecure context'), { isSecureContext: false });
        setMicPermissionError(classified.message);
        micErrorCodeRef.current = classified.code;
        setMicDiagnostics((prev) => ({
          ...prev,
          secureContext: false,
          errorCode: classified.code,
          errorMessage: classified.message,
          guidance: classified.guidance,
          checkedAt: new Date().toISOString(),
        }));
        if (inMeetingRef.current) {
          recomputeRoomConnectionStatus(peerStatesRef.current, { hasLiveMic: false, micErrorCode: classified.code });
        }
        return null;
      }

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        const msg = 'Browser or device does not support WebRTC microphone capture.';
        setMicPermissionError(msg);
        micErrorCodeRef.current = 'UNSUPPORTED_API';
        setMicDiagnostics((prev) => ({
          ...prev,
          mediaDevicesSupported: false,
          permissionState: 'unsupported',
          errorCode: 'UNSUPPORTED_API',
          errorMessage: msg,
          guidance: 'Use a modern version of Chrome, Edge, Firefox, or Safari over HTTPS.',
          checkedAt: new Date().toISOString(),
        }));
        if (inMeetingRef.current) {
          recomputeRoomConnectionStatus(peerStatesRef.current, { hasLiveMic: false, micErrorCode: 'UNSUPPORTED_API' });
        }
        return null;
      }

      // Show active requesting state while awaiting user interaction in browser prompt
      micErrorCodeRef.current = 'NONE';
      setMicDiagnostics((prev) => ({
        ...prev,
        permissionState: 'requesting',
        errorCode: 'NONE',
        errorMessage: '',
        guidance: '',
        checkedAt: new Date().toISOString(),
      }));

      const tryGetUserMedia = async (): Promise<MediaStream> => {
        try {
          return await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              ...(targetDeviceId ? { deviceId: { exact: targetDeviceId } } : {}),
            },
            video: false,
          });
        } catch (err1) {
          const name1 = (err1 as { name?: string })?.name || '';
          const isPermissionOrSecurity =
            name1 === 'NotAllowedError' ||
            name1 === 'PermissionDeniedError' ||
            name1 === 'SecurityError';
          if (isPermissionOrSecurity) throw err1;

          try {
            return await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
              video: false,
            });
          } catch (err2) {
            const name2 = (err2 as { name?: string })?.name || '';
            const isPermissionOrSecurity2 =
              name2 === 'NotAllowedError' ||
              name2 === 'PermissionDeniedError' ||
              name2 === 'SecurityError';
            if (isPermissionOrSecurity2) throw err2;
            return await navigator.mediaDevices.getUserMedia({
              audio: true,
              video: false,
            });
          }
        }
      };

      try {
        const stream = await tryGetUserMedia();
        const audioTracks = stream.getAudioTracks();
        const primaryTrack = audioTracks[0];

        if (!primaryTrack || primaryTrack.readyState !== 'live') {
          for (const t of stream.getTracks()) {
            try {
              t.stop();
            } catch {
              // ignore
            }
          }
          throw Object.assign(new Error('No live audio input track returned by browser'), {
            name: 'NotFoundError',
          });
        }

        // Release previous microphone stream only after replacement succeeded
        if (localStreamRef.current && localStreamRef.current !== stream) {
          stopLocalMediaOnly();
        }

        primaryTrack.onended = () => {
          if (localStreamRef.current !== stream) return;
          setHasLiveMicTrack(false);
          stopSpeakingMonitor();
          if (inMeetingRef.current) {
            const errMsg = 'Microphone stream ended or permission was revoked mid-meeting.';
            setMicPermissionError(errMsg);
            micErrorCodeRef.current = 'NO_MICROPHONE_FOUND';
            setMicDiagnostics((prev) => ({
              ...prev,
              errorCode: 'NO_MICROPHONE_FOUND',
              errorMessage: errMsg,
              guidance: `Reconnect your microphone/headset or re-allow permission, then tap Retry Mic Permission. ${ANDROID_CHROME_MIC_GUIDANCE}`,
              checkedAt: new Date().toISOString(),
            }));
            recomputeRoomConnectionStatus(peerStatesRef.current, {
              hasLiveMic: false,
              micErrorCode: 'NO_MICROPHONE_FOUND',
            });
            sendWsMessage({ type: 'meeting:mic', payload: { micState: 'MIC_MUTED', speaking: false } });
            sendWsMessage({ type: 'meeting:connection', payload: { connectionStatus: 'FAILED' } });
            void refreshMicDiagnostics();
          }
        };

        const deviceLabel = primaryTrack.label || 'Default Microphone';
        localStreamRef.current = stream;
        setHasLiveMicTrack(true);
        micErrorCodeRef.current = 'NONE';
        startSpeakingMonitor(stream);
        const updatedDiag = await refreshMicDiagnostics();
        setMicDiagnostics({
          ...updatedDiag,
          permissionState: 'granted',
          selectedDeviceLabel: deviceLabel,
          errorCode: 'NONE',
          errorMessage: '',
          guidance: '',
          checkedAt: new Date().toISOString(),
        });
          if (inMeetingRef.current) {
            const nextStatus = recomputeRoomConnectionStatus(peerStatesRef.current, {
              hasLiveMic: true,
              micErrorCode: 'NONE',
            });
            sendWsMessage({ type: 'meeting:connection', payload: { connectionStatus: nextStatus } });
          }
          return stream;
      } catch (err) {
        const classified = classifyMicAcquisitionError(err, {
          isSecureContext: typeof window !== 'undefined' ? Boolean(window.isSecureContext) : true,
          frameBlocked: isMicrophoneBlockedByFramePolicy(),
        });
        if (!hasLiveAudioTrack(localStreamRef.current)) {
          setHasLiveMicTrack(false);
        }
        setMicPermissionError(classified.message);
        micErrorCodeRef.current = classified.code;
        reportCallDiagnostic({
          category: `CALL_MIC_${classified.code}`,
          severity: 'ERROR',
          message: classified.message,
          detail: classified.guidance,
        });
        const updatedDiag = await refreshMicDiagnostics();
        setMicDiagnostics({
          ...updatedDiag,
          permissionState:
            classified.code === 'PERMISSION_DENIED' || classified.code === 'IFRAME_POLICY_BLOCKED'
              ? 'denied'
              : classified.code === 'UNSUPPORTED_API'
              ? 'unsupported'
              : updatedDiag.permissionState === 'requesting'
              ? 'prompt'
              : updatedDiag.permissionState,
          errorCode: classified.code,
          errorMessage: classified.message,
          guidance: classified.guidance,
          checkedAt: new Date().toISOString(),
        });
        if (inMeetingRef.current && !hasLiveAudioTrack(localStreamRef.current)) {
          recomputeRoomConnectionStatus(peerStatesRef.current, {
            hasLiveMic: false,
            micErrorCode: classified.code,
          });
          sendWsMessage({ type: 'meeting:connection', payload: { connectionStatus: 'FAILED' } });
        }
        return null;
      }
    },
    [
      recomputeRoomConnectionStatus,
      refreshMicDiagnostics,
      reportCallDiagnostic,
      sendWsMessage,
      startSpeakingMonitor,
      stopLocalMediaOnly,
      stopSpeakingMonitor,
    ]
  );

  const selectMicDevice = useCallback(
    async (deviceId: string): Promise<boolean> => {
      setSelectedMicDeviceId(deviceId);
      selectedMicDeviceIdRef.current = deviceId;
      try {
        if (deviceId) localStorage.setItem(MIC_DEVICE_STORAGE_KEY, deviceId);
        else localStorage.removeItem(MIC_DEVICE_STORAGE_KEY);
      } catch {
        // Ignore storage error
      }
      if (!inMeetingRef.current) {
        await refreshMicDiagnostics();
        return true;
      }
      const stream = await acquireLocalMicrophone(deviceId, { force: true });
      if (!stream) return false;
      const newTrack = stream.getAudioTracks()[0] || null;
      if (newTrack) {
        newTrack.enabled = !isMutedRef.current;
        for (const [remoteId, pc] of peersRef.current.entries()) {
          const transceiver = findTransceiverByKind(pc, 'audio');
          if (transceiver?.sender && typeof transceiver.sender.replaceTrack === 'function') {
            await transceiver.sender.replaceTrack(newTrack).catch(() => undefined);
          } else {
            pc.addTrack(newTrack, stream);
            await renegotiatePeer(remoteId, pc);
          }
          await configureVoiceSenderBitrate(pc);
        }
      }
      return true;
    },
    [acquireLocalMicrophone, configureVoiceSenderBitrate, refreshMicDiagnostics, renegotiatePeer]
  );

  const retryMicrophonePermission = useCallback(async (): Promise<boolean> => {
    const stream = await acquireLocalMicrophone(undefined, { force: !hasLiveAudioTrack(localStreamRef.current) });
    if (!stream) return false;
    if (inMeetingRef.current) {
      const track = stream.getAudioTracks()[0] || null;
      if (track) {
        track.enabled = !isMutedRef.current;
        for (const [remoteId, pc] of peersRef.current.entries()) {
          const transceiver = findTransceiverByKind(pc, 'audio');
          if (transceiver?.sender && typeof transceiver.sender.replaceTrack === 'function') {
            await transceiver.sender.replaceTrack(track).catch(() => undefined);
          } else {
            pc.addTrack(track, stream);
            await renegotiatePeer(remoteId, pc);
          }
          await configureVoiceSenderBitrate(pc);
        }
      }
      sendWsMessage({
        type: 'meeting:mic',
        payload: { micState: isMutedRef.current ? 'MIC_MUTED' : 'MIC_ON', speaking: false },
      });
    } else {
      // Outside active meeting, release hardware handle cleanly after verifying permission
      stopLocalMediaOnly();
    }
    return true;
  }, [acquireLocalMicrophone, configureVoiceSenderBitrate, renegotiatePeer, sendWsMessage, stopLocalMediaOnly]);

  const cameraFacingRef = useRef<'user' | 'environment'>('user');
  useEffect(() => {
    cameraFacingRef.current = cameraFacing;
  }, [cameraFacing]);

  const refreshVideoDevices = useCallback(async (): Promise<MeetingAudioDeviceOption[]> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const vids = devices
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${idx + 1}`,
        }));
      setVideoInputDevices(vids);
      return vids;
    } catch {
      return [];
    }
  }, []);

  const acquireLocalCamera = useCallback(
    async (opts?: {
      force?: boolean;
      facingMode?: 'user' | 'environment';
      deviceId?: string;
    }): Promise<MediaStream | null> => {
      setCameraError('');
      const targetFacing = opts?.facingMode || cameraFacingRef.current;
      if (!opts?.force && localVideoStreamRef.current && hasLiveVideoTrack(localVideoStreamRef.current)) {
        const liveTrack = localVideoStreamRef.current.getVideoTracks().find((t) => t.readyState === 'live');
        if (liveTrack) liveTrack.enabled = true;
        setLocalVideoStream(localVideoStreamRef.current);
        setIsVideoMuted(false);
        setCameraPermissionState('granted');
        void refreshVideoDevices();
        return localVideoStreamRef.current;
      }

      setCameraPermissionState('requesting');
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        setCameraPermissionState('denied');
        setCameraError('Camera access requires HTTPS secure context.');
        return null;
      }
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        setCameraPermissionState('unavailable');
        setCameraError('Camera API is unsupported on this browser or device.');
        return null;
      }
      try {
        let vStream: MediaStream;
        try {
          vStream = await navigator.mediaDevices.getUserMedia({
            video: {
              width: { ideal: 640 },
              height: { ideal: 360 },
              ...(opts?.deviceId
                ? { deviceId: { exact: opts.deviceId } }
                : { facingMode: { ideal: targetFacing } }),
            },
            audio: false,
          });
        } catch (errInner) {
          const nameInner = errInner instanceof Error ? errInner.name : '';
          if (nameInner === 'NotAllowedError' || nameInner === 'PermissionDeniedError' || nameInner === 'SecurityError') {
            throw errInner;
          }
          vStream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 640 }, height: { ideal: 360 } },
            audio: false,
          });
        }
        if (localVideoStreamRef.current && localVideoStreamRef.current !== vStream) {
          for (const t of localVideoStreamRef.current.getTracks()) {
            try {
              t.stop();
            } catch {
              /* ignore */
            }
          }
        }
        const activeTrack = vStream.getVideoTracks()[0];
        const settingsFacing = activeTrack?.getSettings?.()?.facingMode;
        if (settingsFacing === 'environment' || settingsFacing === 'user') {
          setCameraFacing(settingsFacing);
        } else {
          setCameraFacing(targetFacing);
        }
        localVideoStreamRef.current = vStream;
        setLocalVideoStream(vStream);
        setIsVideoMuted(false);
        setCameraPermissionState('granted');
        activeTrack?.addEventListener?.('ended', () => {
          if (
            localVideoStreamRef.current === vStream &&
            inMeetingRef.current &&
            activeMeetingTypeRef.current === 'VIDEO' &&
            !isVideoMutedRef.current
          ) {
            setCameraError('Camera track stopped unexpectedly. Tap Cam On / Retry Cam to resume video.');
            reportCallDiagnostic({
              category: 'CALL_CAMERA_TRACK_ENDED',
              severity: 'WARN',
              message: 'Local camera track ended mid-call',
            });
          }
        });
        void refreshVideoDevices();
        return vStream;
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
          setCameraPermissionState('denied');
          setCameraError(
            'Camera permission denied. Enable Camera in browser site settings (Lock icon → Permissions → Camera → Allow) and click Retry.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setCameraPermissionState('unavailable');
          setCameraError('No camera device was detected on this device.');
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          setCameraPermissionState('unavailable');
          setCameraError('Camera is currently in use by another application or browser tab.');
        } else {
          setCameraPermissionState('unavailable');
          setCameraError(`Unable to access camera (${name || 'UnknownError'}). Please check device permissions and retry.`);
        }
        return null;
      }
    },
    [refreshVideoDevices, reportCallDiagnostic]
  );

  // Strict pre-call Video Call permission gate: Video Call CANNOT open without granted camera + live video track.
  const acquireCombinedAudioVideo = useCallback(async (): Promise<{ audioStream: MediaStream | null; videoStream: MediaStream | null }> => {
    setMicPermissionError('');
    setCameraError('');

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      const msg = 'Camera and microphone access require a secure HTTPS connection.';
      setCameraPermissionState('denied');
      setCameraError(msg);
      setActionError(msg);
      return { audioStream: null, videoStream: null };
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      const msg = 'Camera and microphone capture is not supported by this browser or device.';
      setCameraPermissionState('unavailable');
      setCameraError(msg);
      setActionError(msg);
      return { audioStream: null, videoStream: null };
    }

    // Check browser camera permission first (respect existing denied / granted state cleanly)
    let queriedCameraState: PermissionState | 'unsupported' = 'unsupported';
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      try {
        const perm = await navigator.permissions.query({ name: 'camera' as PermissionName });
        queriedCameraState = perm.state;
        if (perm.state === 'denied') {
          const msg =
            'Camera permission is blocked in browser site settings. Open Site Settings (Lock/Tune icon next to the address bar) → Permissions → Camera → Allow, then click Retry.';
          setCameraPermissionState('denied');
          setCameraError(msg);
          setActionError(msg);
          return { audioStream: null, videoStream: null };
        }
      } catch {
        // Firefox/Safari may reject 'camera' permission query; fall through directly to native prompt.
      }
    }

    // Avoid redundant re-prompt when already holding live mic and camera tracks
    const existingAudio = localStreamRef.current;
    const existingVideo = localVideoStreamRef.current;
    if (
      existingAudio &&
      hasLiveAudioTrack(existingAudio) &&
      existingVideo &&
      hasLiveVideoTrack(existingVideo)
    ) {
      setCameraPermissionState('granted');
      setIsVideoMuted(false);
      return { audioStream: existingAudio, videoStream: existingVideo };
    }

    // If live microphone is already active, only request camera permission without interrupting mic stream
    if (existingAudio && hasLiveAudioTrack(existingAudio)) {
      const vStream = await acquireLocalCamera();
      if (!vStream) {
        return { audioStream: null, videoStream: null };
      }
      return { audioStream: existingAudio, videoStream: vStream };
    }

    if (queriedCameraState !== 'granted') {
      setCameraPermissionState('requesting');
    }

    try {
      const combined = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(selectedMicDeviceIdRef.current ? { deviceId: { ideal: selectedMicDeviceIdRef.current } } : {}),
        },
        video: { width: { ideal: 640 }, height: { ideal: 360 }, facingMode: 'user' },
      });

      const audioTracks = combined.getAudioTracks();
      const videoTracks = combined.getVideoTracks();

      if (videoTracks.length === 0 || videoTracks.every((t) => t.readyState !== 'live')) {
        for (const t of combined.getTracks()) {
          try { t.stop(); } catch { /* ignore */ }
        }
        const msg = 'No active camera video track was provided. Camera permission is required to open a Video Call.';
        setCameraPermissionState('unavailable');
        setCameraError(msg);
        setActionError(msg);
        return { audioStream: null, videoStream: null };
      }

      if (audioTracks.length === 0) {
        for (const t of combined.getTracks()) {
          try { t.stop(); } catch { /* ignore */ }
        }
        const msg = 'Microphone audio track is required alongside camera for Video Calls.';
        setCameraError(msg);
        setActionError(msg);
        return { audioStream: null, videoStream: null };
      }

      const audioOnly = new MediaStream(audioTracks);
      const videoOnly = new MediaStream(videoTracks);

      stopLocalMediaOnly();
      localStreamRef.current = audioOnly;
      setHasLiveMicTrack(true);
      setMicDiagnostics((prev) => ({
        ...prev,
        secureContext: true,
        mediaDevicesSupported: true,
        permissionState: 'granted',
        errorCode: 'NONE',
        errorMessage: '',
        guidance: '',
        checkedAt: new Date().toISOString(),
      }));
      startSpeakingMonitor(audioOnly);

      if (localVideoStreamRef.current) {
        for (const t of localVideoStreamRef.current.getTracks()) {
          try { t.stop(); } catch { /* ignore */ }
        }
      }
      const primaryVideoTrack = videoTracks[0];
      const settingsFacing = primaryVideoTrack?.getSettings?.()?.facingMode;
      if (settingsFacing === 'environment' || settingsFacing === 'user') {
        setCameraFacing(settingsFacing);
      }
      localVideoStreamRef.current = videoOnly;
      setLocalVideoStream(videoOnly);
      setIsVideoMuted(false);
      setCameraPermissionState('granted');
      void refreshVideoDevices();
      primaryVideoTrack?.addEventListener?.('ended', () => {
        if (
          localVideoStreamRef.current === videoOnly &&
          inMeetingRef.current &&
          activeMeetingTypeRef.current === 'VIDEO' &&
          !isVideoMutedRef.current
        ) {
          setCameraError('Camera track stopped unexpectedly. Tap Cam On / Retry Cam to resume video.');
          reportCallDiagnostic({
            category: 'CALL_CAMERA_TRACK_ENDED',
            severity: 'WARN',
            message: 'Local camera track ended mid-call',
          });
        }
      });

      return { audioStream: audioOnly, videoStream: videoOnly };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      let msg = '';
      let diagCategory = 'CALL_CAMERA_UNAVAILABLE';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        setCameraPermissionState('denied');
        diagCategory = 'CALL_CAMERA_PERMISSION_DENIED';
        msg =
          'Camera permission is required before opening a Video Call. Allow Camera & Microphone permission and click Retry, or enable Camera in your browser site settings (Lock/Tune icon → Permissions → Camera → Allow).';
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
        setCameraPermissionState('unavailable');
        msg = 'No working camera was found on this device. Connect or enable a camera and click Retry.';
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setCameraPermissionState('unavailable');
        msg = 'Camera is already in use by another app or browser tab. Close the other app and click Retry.';
      } else {
        setCameraPermissionState('unavailable');
        msg = `Unable to initialize camera (${name || 'MediaError'}). Camera permission is required to open Video Call.`;
      }
      setCameraError(msg);
      setActionError(msg);
      reportCallDiagnostic({
        category: diagCategory,
        severity: 'ERROR',
        message: msg,
        detail: `errorName=${name || 'Unknown'}`,
      });
      return { audioStream: null, videoStream: null };
    }
  }, [acquireLocalCamera, refreshVideoDevices, reportCallDiagnostic, startSpeakingMonitor, stopLocalMediaOnly]);

  const retryCameraPermission = useCallback(async (): Promise<boolean> => {
    const stream = await acquireLocalCamera({ force: !hasLiveVideoTrack(localVideoStreamRef.current) });
    if (stream && inMeetingRef.current) {
      const vTrack = stream.getVideoTracks()[0];
      if (vTrack) {
        for (const [remoteId, pc] of peersRef.current.entries()) {
          const transceiver = findTransceiverByKind(pc, 'video');
          if (transceiver?.sender && typeof transceiver.sender.replaceTrack === 'function') {
            await transceiver.sender.replaceTrack(vTrack).catch(() => undefined);
            if (transceiver.direction !== 'sendrecv' && transceiver.direction !== 'sendonly') {
              transceiver.direction = 'sendrecv';
              await renegotiatePeer(remoteId, pc);
            }
          } else {
            pc.addTrack(vTrack, stream);
            await renegotiatePeer(remoteId, pc);
          }
        }
      }
      sendWsMessage({ type: 'meeting:video', payload: { meetingType: activeMeetingTypeRef.current, videoMuted: false } });
    }
    return Boolean(stream);
  }, [acquireLocalCamera, renegotiatePeer, sendWsMessage]);

  const stopLocalCamera = useCallback(() => {
    if (localVideoStreamRef.current) {
      for (const t of localVideoStreamRef.current.getTracks()) {
        try { t.stop(); } catch { /* ignore */ }
      }
      localVideoStreamRef.current = null;
    }
    setLocalVideoStream(null);
    setIsVideoMuted(true);
  }, []);

  const toggleCamera = useCallback(async () => {
    if (!inMeetingRef.current) return;
    if (isVideoMutedRef.current) {
      const vStream = await acquireLocalCamera();
      if (!vStream) return;
      const vTrack = vStream.getVideoTracks()[0];
      if (vTrack) {
        vTrack.enabled = true;
        for (const [remoteId, pc] of peersRef.current.entries()) {
          const transceiver = findTransceiverByKind(pc, 'video');
          if (transceiver?.sender && typeof transceiver.sender.replaceTrack === 'function') {
            await transceiver.sender.replaceTrack(vTrack).catch(() => undefined);
            if (transceiver.direction !== 'sendrecv' && transceiver.direction !== 'sendonly') {
              transceiver.direction = 'sendrecv';
              await renegotiatePeer(remoteId, pc);
            }
          } else {
            pc.addTrack(vTrack, vStream);
            await renegotiatePeer(remoteId, pc);
          }
        }
      }
      sendWsMessage({ type: 'meeting:video', payload: { meetingType: activeMeetingTypeRef.current, videoMuted: false } });
      apiFetch('/api/meeting/mic', { method: 'POST', body: JSON.stringify({ meetingType: activeMeetingTypeRef.current, videoMuted: false }) }).catch(() => undefined);
    } else {
      for (const pc of peersRef.current.values()) {
        const transceiver = findTransceiverByKind(pc, 'video');
        if (transceiver?.sender && typeof transceiver.sender.replaceTrack === 'function') {
          await transceiver.sender.replaceTrack(null).catch(() => undefined);
        }
      }
      stopLocalCamera();
      sendWsMessage({ type: 'meeting:video', payload: { meetingType: activeMeetingTypeRef.current, videoMuted: true } });
      apiFetch('/api/meeting/mic', { method: 'POST', body: JSON.stringify({ meetingType: activeMeetingTypeRef.current, videoMuted: true }) }).catch(() => undefined);
    }
  }, [acquireLocalCamera, renegotiatePeer, sendWsMessage, stopLocalCamera]);

  const switchCamera = useCallback(async (): Promise<boolean> => {
    if (!inMeetingRef.current || activeMeetingTypeRef.current !== 'VIDEO') return false;
    const devs = await refreshVideoDevices();
    const currentDeviceId = localVideoStreamRef.current?.getVideoTracks()[0]?.getSettings?.()?.deviceId;
    const nextFacing: 'user' | 'environment' =
      cameraFacingRef.current === 'user' ? 'environment' : 'user';

    let targetDeviceId: string | undefined;
    if (devs.length > 1) {
      const idx = devs.findIndex((d) => d.deviceId === currentDeviceId);
      const nextDev = devs[(idx + 1) % devs.length];
      targetDeviceId = nextDev?.deviceId;
    }

    const vStream = await acquireLocalCamera({
      force: true,
      facingMode: nextFacing,
      ...(targetDeviceId ? { deviceId: targetDeviceId } : {}),
    });
    if (!vStream) return false;

    const vTrack = vStream.getVideoTracks()[0];
    if (vTrack) {
      vTrack.enabled = true;
      for (const [remoteId, pc] of peersRef.current.entries()) {
        const transceiver = findTransceiverByKind(pc, 'video');
        if (transceiver?.sender && typeof transceiver.sender.replaceTrack === 'function') {
          await transceiver.sender.replaceTrack(vTrack).catch(() => undefined);
          if (transceiver.direction !== 'sendrecv' && transceiver.direction !== 'sendonly') {
            transceiver.direction = 'sendrecv';
            await renegotiatePeer(remoteId, pc);
          }
        } else {
          pc.addTrack(vTrack, vStream);
          await renegotiatePeer(remoteId, pc);
        }
      }
    }
    sendWsMessage({ type: 'meeting:video', payload: { meetingType: activeMeetingTypeRef.current, videoMuted: false } });
    return true;
  }, [acquireLocalCamera, refreshVideoDevices, renegotiatePeer, sendWsMessage]);

  const flushPendingSignals = useCallback(async () => {
    while (pendingSignalsRef.current.length > 0) {
      const queued = pendingSignalsRef.current.splice(0, pendingSignalsRef.current.length);
      for (const sig of queued) {
        await handleRtcSignalPacket(sig.type, sig.payload);
      }
    }
  }, [handleRtcSignalPacket]);

  const startMeeting = useCallback(
    async (opts?: { title?: string; password?: string; meetingType?: MeetingType }): Promise<boolean> => {
      if (!session) return false;
      const mType: MeetingType = opts?.meetingType === 'VIDEO' ? 'VIDEO' : 'VOICE';
      setJoining(true);
      setActionError('');
      setCameraError('');
      setJustEnded(false);
      setPeerTimedOut(false);
      peerTimedOutRef.current = false;
      unlockAudioPlaybackContext();
      pendingSignalsRef.current = [];
      joiningTypeRef.current = mType;
      try {
        let stream: MediaStream | null = null;
        let videoStarted = false;
        if (mType === 'VIDEO') {
          const media = await acquireCombinedAudioVideo();
          stream = media.audioStream;
          videoStarted = Boolean(media.videoStream);
          if (!stream || !media.videoStream) {
            cleanupAllMediaAndPeers();
            return false;
          }
        } else {
          stream = await acquireLocalMicrophone();
          if (!stream) {
            cleanupAllMediaAndPeers();
            return false;
          }
        }

        const res = await apiFetch<{
          meeting: GlobalMeetingState;
          slots?: MeetingSlotsSummary;
          sfuStatus?: MeetingSfuStatus;
          iceConfig?: { iceServers: RTCIceServer[]; turnConfigured?: boolean };
        }>('/api/meeting/start', {
          method: 'POST',
          body: JSON.stringify({
            meetingType: mType,
            title: opts?.title?.trim() || undefined,
            password: opts?.password?.trim() || undefined,
            displayName: userProfile?.displayName || session.displayName,
            avatarUrl: userProfile?.avatarUrl || undefined,
          }),
        });
        if (res.iceConfig?.iceServers?.length) {
          iceServersRef.current = res.iceConfig.iceServers;
          turnConfiguredRef.current = Boolean(res.iceConfig.turnConfigured);
          setIceServers(res.iceConfig.iceServers);
        }
        activeMeetingTypeRef.current = mType;
        setActiveMeetingType(mType);
        meetingRef.current = res.meeting;
        inMeetingRef.current = true;
        joiningTypeRef.current = null;
        setMeeting(res.meeting);
        if (res.slots) setSlots(res.slots);
        if (res.sfuStatus) setSfuStatus(res.sfuStatus);
        setInMeeting(true);
        setIsMuted(false);
        setIsVideoMuted(!videoStarted);
        audioPlaybackStateRef.current = 'WAITING';
        setAudioPlaybackState('WAITING');
        const initialStatus = recomputeRoomConnectionStatus(peerStatesRef.current, {
          inMeeting: true,
          hasLiveMic: hasLiveAudioTrack(stream),
          micErrorCode: 'NONE',
          peerTimedOut: false,
        });
        sendWsMessage({
          type: 'meeting:join',
          payload: { meetingType: mType, micState: 'MIC_ON', videoMuted: !videoStarted, connectionStatus: initialStatus },
        });
        await syncPeersWithParticipants(res.meeting);
        await flushPendingSignals();
        return true;
      } catch (err) {
        cleanupAllMediaAndPeers();
        setActionError(err instanceof Error ? err.message : 'Unable to start meeting');
        void refreshStatus();
        return false;
      } finally {
        joiningTypeRef.current = null;
        setJoining(false);
      }
    },
    [
      acquireCombinedAudioVideo,
      acquireLocalMicrophone,
      cleanupAllMediaAndPeers,
      flushPendingSignals,
      recomputeRoomConnectionStatus,
      refreshStatus,
      sendWsMessage,
      session,
      syncPeersWithParticipants,
      unlockAudioPlaybackContext,
      userProfile,
    ]
  );

  const joinMeeting = useCallback(
    async (password?: string, meetingType?: MeetingType): Promise<boolean> => {
      if (!session) return false;
      const mType: MeetingType = meetingType === 'VIDEO' ? 'VIDEO' : 'VOICE';
      setJoining(true);
      setActionError('');
      setCameraError('');
      setJustEnded(false);
      setPeerTimedOut(false);
      peerTimedOutRef.current = false;
      unlockAudioPlaybackContext();
      pendingSignalsRef.current = [];
      joiningTypeRef.current = mType;
      try {
        let stream: MediaStream | null = null;
        let videoStarted = false;
        if (mType === 'VIDEO') {
          const media = await acquireCombinedAudioVideo();
          stream = media.audioStream;
          videoStarted = Boolean(media.videoStream);
          if (!stream || !media.videoStream) {
            cleanupAllMediaAndPeers();
            return false;
          }
        } else {
          stream = await acquireLocalMicrophone();
          if (!stream) {
            cleanupAllMediaAndPeers();
            return false;
          }
        }

        const res = await apiFetch<{
          meeting: GlobalMeetingState;
          slots?: MeetingSlotsSummary;
          sfuStatus?: MeetingSfuStatus;
          iceConfig?: { iceServers: RTCIceServer[]; turnConfigured?: boolean };
        }>('/api/meeting/join', {
          method: 'POST',
          body: JSON.stringify({
            meetingType: mType,
            videoMuted: !videoStarted,
            password: password?.trim() || undefined,
            displayName: userProfile?.displayName || session.displayName,
            avatarUrl: userProfile?.avatarUrl || undefined,
          }),
        });
        if (res.iceConfig?.iceServers?.length) {
          iceServersRef.current = res.iceConfig.iceServers;
          turnConfiguredRef.current = Boolean(res.iceConfig.turnConfigured);
          setIceServers(res.iceConfig.iceServers);
        }
        activeMeetingTypeRef.current = mType;
        setActiveMeetingType(mType);
        meetingRef.current = res.meeting;
        inMeetingRef.current = true;
        joiningTypeRef.current = null;
        setMeeting(res.meeting);
        if (res.slots) setSlots(res.slots);
        if (res.sfuStatus) setSfuStatus(res.sfuStatus);
        setInMeeting(true);
        setIsMuted(false);
        setIsVideoMuted(!videoStarted);
        audioPlaybackStateRef.current = 'WAITING';
        setAudioPlaybackState('WAITING');
        const initialStatus = recomputeRoomConnectionStatus(peerStatesRef.current, {
          inMeeting: true,
          hasLiveMic: hasLiveAudioTrack(stream),
          micErrorCode: 'NONE',
          peerTimedOut: false,
        });
        sendWsMessage({
          type: 'meeting:join',
          payload: { meetingType: mType, micState: 'MIC_ON', videoMuted: !videoStarted, connectionStatus: initialStatus },
        });
        await syncPeersWithParticipants(res.meeting);
        await flushPendingSignals();
        return true;
      } catch (err) {
        cleanupAllMediaAndPeers();
        setActionError(err instanceof Error ? err.message : 'Unable to join meeting');
        void refreshStatus();
        return false;
      } finally {
        joiningTypeRef.current = null;
        setJoining(false);
      }
    },
    [
      acquireCombinedAudioVideo,
      acquireLocalMicrophone,
      cleanupAllMediaAndPeers,
      flushPendingSignals,
      recomputeRoomConnectionStatus,
      refreshStatus,
      sendWsMessage,
      session,
      syncPeersWithParticipants,
      unlockAudioPlaybackContext,
      userProfile,
    ]
  );

  const retryPeerConnections = useCallback(async () => {
    if (!inMeetingRef.current || !meetingRef.current) return;
    unlockAudioPlaybackContext();
    setPeerTimedOut(false);
    peerTimedOutRef.current = false;
    lastConnectionErrorRef.current = '';
    try {
      const iceRes = await apiFetch<{ iceServers: RTCIceServer[]; turnConfigured?: boolean }>('/api/meeting/ice-config').catch(() => null);
      if (iceRes?.iceServers?.length) {
        iceServersRef.current = iceRes.iceServers;
        turnConfiguredRef.current = Boolean(iceRes.turnConfigured);
        setIceServers(iceRes.iceServers);
      }
    } catch {
      // ignore
    }
    for (const remoteId of Array.from(peersRef.current.keys())) {
      cleanupPeer(remoteId);
    }
    await syncPeersWithParticipants(meetingRef.current);
  }, [cleanupPeer, syncPeersWithParticipants, unlockAudioPlaybackContext]);

  const leaveMeeting = useCallback(async () => {
    const leavingType = activeMeetingTypeRef.current;
    cleanupAllMediaAndPeers({ markEnded: true });
    sendWsMessage({ type: 'meeting:leave', payload: { meetingType: leavingType } });
    try {
      const res = await apiFetch<{ meeting: GlobalMeetingState; slots?: MeetingSlotsSummary }>('/api/meeting/leave', {
        method: 'POST',
        body: JSON.stringify({ meetingType: leavingType }),
      });
      if (res.meeting) setMeeting(res.meeting);
      if (res.slots) setSlots(res.slots);
    } catch {
      void refreshStatus();
    }
  }, [cleanupAllMediaAndPeers, refreshStatus, sendWsMessage]);

  const endMeeting = useCallback(async (meetingType?: MeetingType) => {
    setActionError('');
    const targetType = meetingType || activeMeetingTypeRef.current;
    try {
      const res = await apiFetch<{ meeting: GlobalMeetingState; slots?: MeetingSlotsSummary }>('/api/meeting/end', {
        method: 'POST',
        body: JSON.stringify({ meetingType: targetType, reason: 'Ended by host or administrator' }),
      });
      if (targetType === activeMeetingTypeRef.current) {
        cleanupAllMediaAndPeers({ markEnded: true });
      }
      if (res.meeting) setMeeting(res.meeting);
      if (res.slots) setSlots(res.slots);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to end meeting');
    }
  }, [cleanupAllMediaAndPeers]);

  const toggleMute = useCallback(async () => {
    const nextMuted = !isMutedRef.current;

    if (!nextMuted && !hasLiveAudioTrack(localStreamRef.current)) {
      const recovered = await acquireLocalMicrophone(undefined, { force: true });
      if (!recovered) {
        setIsMuted(true);
        return;
      }
      const recoveredTrack = recovered.getAudioTracks()[0] || null;
      if (recoveredTrack) {
        recoveredTrack.enabled = true;
        for (const [remoteId, pc] of peersRef.current.entries()) {
          const transceiver = findTransceiverByKind(pc, 'audio');
          if (transceiver?.sender && typeof transceiver.sender.replaceTrack === 'function') {
            await transceiver.sender.replaceTrack(recoveredTrack).catch(() => undefined);
          } else {
            pc.addTrack(recoveredTrack, recovered);
            await renegotiatePeer(remoteId, pc);
          }
          await configureVoiceSenderBitrate(pc);
        }
      }
    }

    setIsMuted(nextMuted);
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getAudioTracks()) {
        track.enabled = !nextMuted;
      }
    }
    if (nextMuted) setIsSpeaking(false);
    const micState = nextMuted ? 'MIC_MUTED' : 'MIC_ON';
    sendWsMessage({ type: 'meeting:mic', payload: { meetingType: activeMeetingTypeRef.current, micState, speaking: false } });
    try {
      const res = await apiFetch<{ meeting: GlobalMeetingState; slots?: MeetingSlotsSummary }>('/api/meeting/mic', {
        method: 'POST',
        body: JSON.stringify({ meetingType: activeMeetingTypeRef.current, micState }),
      });
      if (res.meeting) setMeeting(res.meeting);
      if (res.slots) setSlots(res.slots);
    } catch {
      // Non-fatal
    }
  }, [acquireLocalMicrophone, configureVoiceSenderBitrate, renegotiatePeer, sendWsMessage]);

  const clearErrors = useCallback(() => {
    setActionError('');
    setMicPermissionError('');
    setCameraError('');
  }, []);

  // Real pc.getStats() + media track telemetry polling (zero synthetic estimates)
  useEffect(() => {
    if (!inMeeting) {
      setRtcStats(emptyRtcTelemetry(turnConfiguredRef.current));
      return;
    }

    let cancelled = false;
    const sampleStats = async () => {
      const entries = Array.from(peersRef.current.entries());

      const localAudioTrack = localStreamRef.current?.getAudioTracks()[0] || null;
      const localMicStatus: MeetingRtcTelemetry['localMicStatus'] = !localAudioTrack
        ? 'NONE'
        : localAudioTrack.readyState !== 'live'
        ? 'STOPPED'
        : localAudioTrack.enabled && !isMutedRef.current
        ? 'LIVE'
        : 'MUTED';
      const localMicLabel = localAudioTrack?.label || '';

      const localVidTrack = localVideoStreamRef.current?.getVideoTracks()[0] || null;
      const localCameraStatus: MeetingRtcTelemetry['localCameraStatus'] =
        activeMeetingTypeRef.current !== 'VIDEO'
          ? 'NOT_REQUIRED'
          : !localVidTrack
          ? 'NONE'
          : localVidTrack.readyState !== 'live'
          ? 'STOPPED'
          : localVidTrack.enabled && !isVideoMutedRef.current
          ? 'LIVE'
          : 'MUTED';
      const localCameraLabel = localVidTrack?.label || '';
      const camSettings = localVidTrack?.getSettings?.();
      const localCameraResolution =
        camSettings?.width && camSettings?.height ? `${camSettings.width}x${camSettings.height}` : null;

      const remoteAudioTracks = Array.from(remoteAudioTracksRef.current.values()).filter(
        (t) => t.readyState === 'live'
      ).length;
      const remoteVideoTracks = Array.from(remoteVideoTracksRef.current.values()).filter(
        (t) => t.readyState === 'live'
      ).length;

      let playbackState: AudioPlaybackState = audioPlaybackStateRef.current;
      if (remoteAudioBlockedRef.current) {
        playbackState = 'BLOCKED';
      } else if (speakerVolumeRef.current <= 0) {
        playbackState = 'MUTED';
      } else if (audioElementsRef.current.size > 0) {
        const anyPlaying = Array.from(audioElementsRef.current.values()).some(
          (el) => Boolean(el.srcObject) && !el.paused && !el.ended
        );
        playbackState = anyPlaying ? 'PLAYING' : 'WAITING';
      } else {
        playbackState = 'WAITING';
      }

      if (entries.length === 0) {
        if (!cancelled) {
          setRtcStats({
            ...emptyRtcTelemetry(turnConfiguredRef.current),
            localMicStatus,
            localMicLabel,
            localCameraStatus,
            localCameraLabel,
            localCameraResolution,
            remoteAudioTracks,
            remoteVideoTracks,
            remoteAudioReceived: remoteAudioTracks > 0,
            remoteVideoReceived: remoteVideoTracks > 0,
            connectionType: 'UNKNOWN',
            lastConnectionError: lastConnectionErrorRef.current,
            audioPlaybackState: playbackState,
            updatedAt: new Date().toISOString(),
          });
        }
        return;
      }

      let connectedPeers = 0;
      const rtts: number[] = [];
      const jitters: number[] = [];
      let totalLost = 0;
      let totalKbps = 0;
      let inboundAudioBytes = 0;
      let inboundAudioPackets = 0;
      let outboundAudioBytes = 0;
      let outboundAudioPackets = 0;
      let localAudioLevel: number | null = null;
      let remoteAudioLevel: number | null = null;
      let audioSenderTrackState = 'NONE';
      let audioTransceiverDirection = 'NONE';
      let inboundVideoFramesReceived = 0;
      let inboundVideoFrames = 0;
      let measuredBitrate = false;
      let detectedCodec: string | null = null;
      let detectedCandidateType: string | null = null;
      let detectedCandidatePair: string | null = null;
      const iceStates: string[] = [];
      const connStates: string[] = [];
      const nowMs = Date.now();

      for (const [peerId, pc] of entries) {
        if (pc.connectionState === 'connected') connectedPeers += 1;
        iceStates.push(String(pc.iceConnectionState || 'new').toUpperCase());
        connStates.push(String(pc.connectionState || 'new').toUpperCase());
        const aTx = findTransceiverByKind(pc, 'audio');
        if (aTx) {
          audioTransceiverDirection = String(aTx.currentDirection || aTx.direction || 'UNKNOWN').toUpperCase();
          const st = aTx.sender?.track;
          audioSenderTrackState = st ? `${st.readyState.toUpperCase()}${st.enabled ? '' : '/DISABLED'}` : 'NO_TRACK';
        }
        try {
          const report = await pc.getStats();
          const codecs = new Map<string, string>();
          const localCandidates = new Map<string, { candidateType: string; protocol?: string }>();
          const remoteCandidates = new Map<string, { candidateType: string; protocol?: string }>();
          let succeededLocalCandId: string | null = null;
          let succeededRemoteCandId: string | null = null;
          let pairRttSec: number | null = null;

          report.forEach((stat) => {
            if (stat.type === 'codec' && typeof stat.mimeType === 'string') {
              codecs.set(stat.id, stat.mimeType.replace(/^audio\//i, '').toUpperCase());
            } else if (stat.type === 'local-candidate' && typeof stat.candidateType === 'string') {
              localCandidates.set(stat.id, {
                candidateType: stat.candidateType,
                protocol: typeof stat.protocol === 'string' ? stat.protocol : undefined,
              });
            } else if (stat.type === 'remote-candidate' && typeof stat.candidateType === 'string') {
              remoteCandidates.set(stat.id, {
                candidateType: stat.candidateType,
                protocol: typeof stat.protocol === 'string' ? stat.protocol : undefined,
              });
            } else if (
              stat.type === 'candidate-pair' &&
              (stat.nominated || stat.state === 'succeeded')
            ) {
              if (typeof stat.currentRoundTripTime === 'number' && Number.isFinite(stat.currentRoundTripTime)) {
                pairRttSec = stat.currentRoundTripTime;
              }
              if (typeof stat.localCandidateId === 'string') {
                succeededLocalCandId = stat.localCandidateId;
              }
              if (typeof stat.remoteCandidateId === 'string') {
                succeededRemoteCandId = stat.remoteCandidateId;
              }
            }
          });

          if (pairRttSec !== null) rtts.push(pairRttSec * 1000);
          if (succeededLocalCandId && localCandidates.has(succeededLocalCandId)) {
            const loc = localCandidates.get(succeededLocalCandId)!;
            const rem = succeededRemoteCandId ? remoteCandidates.get(succeededRemoteCandId) : undefined;
            detectedCandidateType = loc.candidateType || detectedCandidateType;
            const proto = (loc.protocol || rem?.protocol || 'udp').toUpperCase();
            detectedCandidatePair = rem?.candidateType
              ? `${loc.candidateType.toUpperCase()} -> ${rem.candidateType.toUpperCase()} (${proto})`
              : `${loc.candidateType.toUpperCase()} (${proto})`;
          }

          report.forEach((stat) => {
            if (stat.type === 'outbound-rtp' && stat.kind === 'audio') {
              if (typeof stat.packetsSent === 'number' && Number.isFinite(stat.packetsSent)) {
                outboundAudioPackets += Math.max(0, stat.packetsSent);
              }
              if (typeof stat.bytesSent === 'number' && Number.isFinite(stat.bytesSent)) {
                outboundAudioBytes += Math.max(0, stat.bytesSent);
              }
            } else if (stat.type === 'media-source' && stat.kind === 'audio') {
              if (typeof stat.audioLevel === 'number' && Number.isFinite(stat.audioLevel)) {
                localAudioLevel = Math.max(localAudioLevel ?? 0, stat.audioLevel);
              }
            } else if (stat.type === 'inbound-rtp' && stat.kind === 'audio') {
              if (typeof stat.jitter === 'number' && Number.isFinite(stat.jitter)) {
                jitters.push(stat.jitter * 1000);
              }
              if (typeof stat.packetsLost === 'number' && Number.isFinite(stat.packetsLost)) {
                totalLost += Math.max(0, stat.packetsLost);
              }
              if (typeof stat.packetsReceived === 'number' && Number.isFinite(stat.packetsReceived)) {
                inboundAudioPackets += Math.max(0, stat.packetsReceived);
              }
              if (typeof stat.audioLevel === 'number' && Number.isFinite(stat.audioLevel)) {
                remoteAudioLevel = Math.max(remoteAudioLevel ?? 0, stat.audioLevel);
              }
              if (typeof stat.codecId === 'string' && codecs.has(stat.codecId)) {
                detectedCodec = codecs.get(stat.codecId) || detectedCodec;
              }
              if (typeof stat.bytesReceived === 'number') {
                inboundAudioBytes += Math.max(0, stat.bytesReceived);
                const prev = statsPrevBytesRef.current.get(peerId);
                statsPrevBytesRef.current.set(peerId, { bytes: stat.bytesReceived, ts: nowMs });
                if (prev && nowMs > prev.ts && stat.bytesReceived >= prev.bytes) {
                  const dtSec = (nowMs - prev.ts) / 1000;
                  totalKbps += ((stat.bytesReceived - prev.bytes) * 8) / dtSec / 1000;
                  measuredBitrate = true;
                }
              }
            } else if (stat.type === 'inbound-rtp' && stat.kind === 'video') {
              if (typeof stat.framesReceived === 'number' && Number.isFinite(stat.framesReceived)) {
                inboundVideoFramesReceived += Math.max(0, stat.framesReceived);
              }
              if (typeof stat.framesDecoded === 'number' && Number.isFinite(stat.framesDecoded)) {
                inboundVideoFrames += Math.max(0, stat.framesDecoded);
              }
            } else if (
              stat.type === 'remote-inbound-rtp' &&
              stat.kind === 'audio' &&
              pairRttSec === null &&
              typeof stat.roundTripTime === 'number' &&
              Number.isFinite(stat.roundTripTime)
            ) {
              rtts.push(stat.roundTripTime * 1000);
            }
          });
        } catch {
          // Ignore getStats failures on closing peers
        }
      }

      if (cancelled) return;
      const avgRttMs = rtts.length > 0 ? Math.round((rtts.reduce((a, b) => a + b, 0) / rtts.length) * 10) / 10 : null;
      const jitterMs = jitters.length > 0 ? Math.round((jitters.reduce((a, b) => a + b, 0) / jitters.length) * 10) / 10 : null;
      const summarizeStates = (arr: string[]): string => {
        if (arr.length === 0) return 'NONE';
        if (arr.every((s) => s === 'CONNECTED' || s === 'COMPLETED')) return arr[0];
        if (arr.includes('FAILED')) return 'FAILED';
        if (arr.includes('DISCONNECTED')) return 'DISCONNECTED';
        if (arr.includes('CHECKING') || arr.includes('CONNECTING')) return arr.includes('CHECKING') ? 'CHECKING' : 'CONNECTING';
        return arr[0];
      };

      const lowerCandType = (detectedCandidateType || '').toLowerCase();
      const connectionType: 'DIRECT' | 'RELAY' | 'UNKNOWN' =
        lowerCandType === 'relay'
          ? 'RELAY'
          : lowerCandType === 'host' || lowerCandType === 'srflx' || lowerCandType === 'prflx'
          ? 'DIRECT'
          : 'UNKNOWN';

      const peerFailed = iceStates.includes('FAILED') || connStates.includes('FAILED') || peerTimedOutRef.current;
      const voiceAudioPipelineState = computeVoiceAudioPipelineState({
        hasLiveLocalMic: hasLiveAudioTrack(localStreamRef.current),
        micErrorCode: micErrorCodeRef.current,
        isMuted: isMutedRef.current,
        voiceDetected: voiceDetectedRef.current || (localAudioLevel !== null && localAudioLevel > 0.04),
        peerCount: entries.length,
        connectedPeers,
        outboundPacketsSent: outboundAudioPackets,
        outboundBytesSent: outboundAudioBytes,
        inboundPacketsReceived: inboundAudioPackets,
        inboundBytesReceived: inboundAudioBytes,
        audioPlaybackState: playbackState,
        peerFailed,
      });

      setRtcStats({
        peerCount: entries.length,
        connectedPeers,
        avgRttMs,
        jitterMs,
        packetsLost: totalLost,
        bitrateKbps: measuredBitrate ? Math.round(totalKbps * 10) / 10 : null,
        inboundAudioBytes,
        inboundAudioPackets,
        outboundAudioBytes,
        outboundAudioPackets,
        localAudioLevel: localAudioLevel !== null ? Math.round(localAudioLevel * 1000) / 1000 : null,
        remoteAudioLevel: remoteAudioLevel !== null ? Math.round(remoteAudioLevel * 1000) / 1000 : null,
        audioSenderTrackState,
        audioTransceiverDirection,
        lastAudioPlayError: lastAudioPlayErrorRef.current,
        voiceAudioPipelineState,
        inboundVideoFramesReceived: Math.max(inboundVideoFramesReceived, inboundVideoFrames),
        inboundVideoFrames,
        codec: detectedCodec,
        candidateType: detectedCandidateType,
        iceConnectionState: summarizeStates(iceStates),
        iceCandidatePair: detectedCandidatePair,
        webrtcConnectionState: summarizeStates(connStates),
        audioPlaybackState: playbackState,
        localMicStatus,
        localMicLabel,
        localCameraStatus,
        localCameraLabel,
        localCameraResolution,
        remoteAudioTracks,
        remoteVideoTracks,
        // STRICT: Prove remote audio delivery with actual RTP bytes/packets received, never merely track existence
        remoteAudioReceived: inboundAudioBytes > 0 || inboundAudioPackets > 0,
        remoteVideoReceived: inboundVideoFramesReceived > 0 || inboundVideoFrames > 0,
        connectionType,
        lastConnectionError: lastConnectionErrorRef.current,
        turnConfigured: turnConfiguredRef.current,
        updatedAt: new Date().toISOString(),
      });
    };

    void sampleStats();
    const id = window.setInterval(() => {
      void sampleStats();
    }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [inMeeting, isMuted, isVideoMuted, remoteAudioBlocked, speakerVolume, localVideoStream, remoteVideoStreams, remoteVideoVersion]);

  // Compute strict real-time CallLifecycleStage from verified peers & media tracks
  useEffect(() => {
    const remoteParticipants = (meeting?.participants || []).filter(
      (p) => p.traderId && p.traderId !== session?.sub
    );
    const remoteHasUnmutedCamera = remoteParticipants.some((p) => !p.videoMuted);
    const nextStage = computeCallLifecycleStage({
      inMeeting,
      justEnded,
      hasLiveLocalMic: hasLiveMicTrack,
      micErrorCode: micDiagnostics.errorCode,
      meetingType: activeMeetingType,
      hasLiveLocalCamera: hasLiveVideoTrack(localVideoStream),
      isVideoMuted,
      remotePeerCount: remoteParticipants.length,
      peerStates,
      remoteAudioBlocked,
      remoteAudioReceived: rtcStats.remoteAudioReceived,
      remoteVideoReceived: rtcStats.remoteVideoReceived,
      remoteHasUnmutedCamera,
      peerTimedOut,
      peerExhaustedRetries: false,
    });
    setCallLifecycleStage(nextStage);
  }, [
    activeMeetingType,
    hasLiveMicTrack,
    inMeeting,
    isVideoMuted,
    justEnded,
    localVideoStream,
    meeting?.participants,
    micDiagnostics.errorCode,
    peerStates,
    peerTimedOut,
    remoteAudioBlocked,
    rtcStats.remoteAudioReceived,
    rtcStats.remoteVideoReceived,
    session?.sub,
  ]);

  // Mobile/Desktop foreground resume recovery for paused remote audio & OS-reclaimed tracks
  useEffect(() => {
    if (!inMeeting) return;
    const onVisChange = () => {
      if (document.visibilityState !== 'visible' || !inMeetingRef.current) return;
      unlockAudioPlaybackContext();
      for (const el of audioElementsRef.current.values()) {
        if (el.srcObject && el.paused) {
          el.volume = speakerVolumeRef.current;
          el.muted = speakerVolumeRef.current <= 0;
          el.play().catch(() => undefined);
        }
      }
      if (!hasLiveAudioTrack(localStreamRef.current) && !isMutedRef.current) {
        void retryMicrophonePermission();
      }
      if (activeMeetingTypeRef.current === 'VIDEO' && !isVideoMutedRef.current && !hasLiveVideoTrack(localVideoStreamRef.current)) {
        void retryCameraPermission();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, [inMeeting, retryCameraPermission, retryMicrophonePermission, unlockAudioPlaybackContext]);

  useEffect(() => {
    return () => {
      if (justEndedTimerRef.current !== null) {
        window.clearTimeout(justEndedTimerRef.current);
      }
      cleanupAllMediaAndPeers();
    };
  }, [cleanupAllMediaAndPeers]);

  const isMobileUserAgent =
    typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  const canSwitchCamera = videoInputDevices.length > 1 || isMobileUserAgent;

  return (
    <MeetingContext.Provider
      value={{
        meeting,
        slots,
        sfuStatus,
        activeMeetingType,
        access,
        accessByType,
        inMeeting,
        joining,
        isMuted,
        isVideoMuted,
        cameraPermissionState,
        cameraError,
        cameraFacing,
        canSwitchCamera,
        videoInputDevices,
        localVideoStream,
        remoteVideoStreams,
        isSpeaking,
        micTrackReady: hasLiveMicTrack,
        micActive: inMeeting && hasLiveMicTrack && !isMuted,
        remoteAudioBlocked,
        audioPlaybackState,
        micPermissionError,
        micDiagnostics,
        speakerVolume,
        audioInputDevices,
        audioOutputDevices,
        selectedMicDeviceId,
        selectedSpeakerDeviceId,
        sinkIdSupported,
        roomConnectionStatus,
        callLifecycleStage,
        rtcStats,
        actionError,
        peerStates,
        startMeeting,
        joinMeeting,
        leaveMeeting,
        endMeeting,
        retryPeerConnections,
        toggleMute,
        toggleCamera,
        switchCamera,
        retryCameraPermission,
        setSpeakerVolume,
        selectMicDevice,
        selectSpeakerDevice,
        enableRemoteAudioPlayback,
        retryMicrophonePermission,
        refreshMicDiagnostics,
        refreshStatus,
        clearErrors,
      }}
    >
      {children}
      <div
        ref={audioContainerRef}
        className="fixed -left-[9999px] top-0 w-px h-px overflow-hidden opacity-0 pointer-events-none"
        aria-hidden="true"
      />
    </MeetingContext.Provider>
  );
}

export function useMeeting(): MeetingContextValue {
  const ctx = useContext(MeetingContext);
  if (!ctx) {
    throw new Error('useMeeting must be used inside MeetingProvider');
  }
  return ctx;
}
