import type { MeetingConnectionStatus } from '../types/trading';

export type MicPermissionState =
  | 'prompt'
  | 'requesting'
  | 'granted'
  | 'denied'
  | 'unsupported'
  | 'unknown';

export type MicErrorCode =
  | 'NONE'
  | 'INSECURE_CONTEXT'
  | 'UNSUPPORTED_API'
  | 'PERMISSION_DENIED'
  | 'IFRAME_POLICY_BLOCKED'
  | 'NO_MICROPHONE_FOUND'
  | 'HARDWARE_IN_USE'
  | 'OVERCONSTRAINED'
  | 'UNKNOWN';

export interface MicDiagnostics {
  secureContext: boolean;
  mediaDevicesSupported: boolean;
  permissionState: MicPermissionState;
  audioInputCount: number;
  selectedDeviceLabel: string;
  errorCode: MicErrorCode;
  errorMessage: string;
  guidance: string;
  checkedAt: string;
}

export interface ClassifiedMicError {
  code: MicErrorCode;
  message: string;
  guidance: string;
}

export const ANDROID_CHROME_MIC_GUIDANCE =
  'On Chrome: tap the lock/tune icon beside the address bar -> Permissions -> Microphone -> Allow. On Android OS: also check Android Settings -> Apps -> Chrome -> Permissions -> Microphone -> Allow, then tap Retry Mic Permission.';

export function classifyMicAcquisitionError(
  err: unknown,
  ctx?: { isSecureContext?: boolean; frameBlocked?: boolean }
): ClassifiedMicError {
  const domErr = err as { name?: string; message?: string } | undefined;
  const errName = domErr?.name || '';
  const rawMsg = domErr?.message || (err instanceof Error ? err.message : '');
  const secure =
    ctx?.isSecureContext !== undefined
      ? ctx.isSecureContext
      : typeof window !== 'undefined'
      ? Boolean(window.isSecureContext)
      : true;
  const frameBlocked = Boolean(ctx?.frameBlocked);

  if (!secure || errName === 'SecurityError') {
    return {
      code: 'INSECURE_CONTEXT',
      message: 'Microphone blocked: this page is not running in a secure HTTPS/localhost context.',
      guidance: 'Open AH TRADING over a secure HTTPS URL (or localhost), then tap Retry Mic Permission.',
    };
  }

  if (frameBlocked || /permissions policy|feature policy|disallowed by feature/i.test(rawMsg)) {
    return {
      code: 'IFRAME_POLICY_BLOCKED',
      message: 'Microphone access is blocked by the embedding frame Permissions-Policy.',
      guidance:
        `Open AH TRADING directly in a top-level Chrome tab over HTTPS. ${ANDROID_CHROME_MIC_GUIDANCE}`,
    };
  }

  if (
    errName === 'NotAllowedError' ||
    errName === 'PermissionDeniedError' ||
    /permission denied|permission dismissed|not allowed|denied by system/i.test(rawMsg)
  ) {
    return {
      code: 'PERMISSION_DENIED',
      message: 'Microphone permission was denied or previously blocked in browser/device settings.',
      guidance: ANDROID_CHROME_MIC_GUIDANCE,
    };
  }

  if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
    return {
      code: 'NO_MICROPHONE_FOUND',
      message: 'Microphone unavailable: no microphone hardware was detected on this device.',
      guidance:
        'Connect or enable a microphone or headset on your device, check OS audio privacy settings, then tap Retry Mic Permission.',
    };
  }

  if (errName === 'NotReadableError' || errName === 'AbortError' || errName === 'TrackStartError') {
    return {
      code: 'HARDWARE_IN_USE',
      message: 'Microphone already in use or locked by another application, phone call, or OS privacy rule.',
      guidance:
        'Close other voice/recording apps or active phone calls using the microphone, then tap Retry Mic Permission.',
    };
  }

  if (errName === 'OverconstrainedError') {
    return {
      code: 'OVERCONSTRAINED',
      message: 'Selected microphone could not satisfy audio constraints.',
      guidance: 'Switch to System Default Microphone and tap Retry Mic Permission.',
    };
  }

  if (errName === 'TypeError' && /getusermedia|mediadevices/i.test(rawMsg)) {
    return {
      code: 'UNSUPPORTED_API',
      message: 'Browser or device does not support WebRTC microphone capture.',
      guidance: 'Use a modern version of Chrome, Edge, Firefox, or Safari over HTTPS.',
    };
  }

  return {
    code: 'UNKNOWN',
    message: rawMsg || 'Unable to access microphone.',
    guidance: `Check Chrome and device microphone permissions and tap Retry Mic Permission. ${ANDROID_CHROME_MIC_GUIDANCE}`,
  };
}

export function hasLiveAudioTrack(stream: MediaStream | null | undefined): boolean {
  if (!stream) return false;
  try {
    return stream.getAudioTracks().some((t) => t.readyState === 'live');
  } catch {
    return false;
  }
}

export function hasLiveVideoTrack(stream: MediaStream | null | undefined): boolean {
  if (!stream) return false;
  try {
    return stream.getVideoTracks().some((t) => t.readyState === 'live');
  } catch {
    return false;
  }
}

export type CallLifecycleStage =
  | 'IDLE'
  | 'CALLING'
  | 'RINGING'
  | 'CONNECTING'
  | 'ESTABLISHING_MEDIA'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'FAILED'
  | 'ENDED';

export function formatCallLifecycleLabel(stage: CallLifecycleStage): string {
  switch (stage) {
    case 'CALLING':
      return 'Calling...';
    case 'RINGING':
      return 'Ringing...';
    case 'CONNECTING':
      return 'Connecting...';
    case 'ESTABLISHING_MEDIA':
      return 'Establishing media...';
    case 'CONNECTED':
      return 'Connected';
    case 'RECONNECTING':
      return 'Reconnecting...';
    case 'FAILED':
      return 'Connection Failed';
    case 'ENDED':
      return 'Call Ended';
    default:
      return 'Offline';
  }
}

export function computeRoomConnectionStatus(params: {
  inMeeting: boolean;
  hasLiveLocalMic: boolean;
  micErrorCode: MicErrorCode;
  remotePeerCount: number;
  peerStates: Record<string, RTCPeerConnectionState>;
  remoteAudioBlocked: boolean;
  peerTimedOut?: boolean;
}): MeetingConnectionStatus {
  if (!params.inMeeting) {
    return 'DISCONNECTED';
  }

  // Never falsely report CONNECTED when local mic capture failed or stopped
  if (!params.hasLiveLocalMic || params.micErrorCode !== 'NONE') {
    return 'FAILED';
  }

  if (params.peerTimedOut) {
    return 'FAILED';
  }

  const states = Object.values(params.peerStates);
  if (states.length === 0) {
    if (params.remotePeerCount > 0) {
      return 'CONNECTING';
    }
    return params.remoteAudioBlocked ? 'CONNECTING' : 'CONNECTED';
  }

  const hasConnected = states.some((s) => s === 'connected');
  const hasFailed = states.some((s) => s === 'failed' || s === 'closed');
  const hasDisconnected = states.some((s) => s === 'disconnected');
  const allConnected =
    states.length >= Math.max(1, params.remotePeerCount) && states.every((s) => s === 'connected');

  if (allConnected) {
    return params.remoteAudioBlocked ? 'RECONNECTING' : 'CONNECTED';
  }

  if (hasFailed && !hasConnected) {
    return 'FAILED';
  }

  if (hasDisconnected || hasFailed) {
    return 'RECONNECTING';
  }

  return 'CONNECTING';
}

export function computeCallLifecycleStage(params: {
  inMeeting: boolean;
  justEnded?: boolean;
  hasLiveLocalMic: boolean;
  micErrorCode: MicErrorCode;
  meetingType: 'VOICE' | 'VIDEO';
  hasLiveLocalCamera?: boolean;
  isVideoMuted?: boolean;
  remotePeerCount: number;
  peerStates: Record<string, RTCPeerConnectionState>;
  remoteAudioBlocked: boolean;
  remoteAudioReceived: boolean;
  remoteVideoReceived: boolean;
  remoteHasUnmutedCamera: boolean;
  peerTimedOut?: boolean;
  peerExhaustedRetries?: boolean;
}): CallLifecycleStage {
  if (!params.inMeeting) {
    return params.justEnded ? 'ENDED' : 'IDLE';
  }

  if (!params.hasLiveLocalMic || params.micErrorCode !== 'NONE') {
    return 'FAILED';
  }

  if (params.remotePeerCount === 0) {
    return 'CALLING';
  }

  const states = Object.values(params.peerStates);
  const hasConnected = states.some((s) => s === 'connected');
  const hasFailed = states.some((s) => s === 'failed' || s === 'closed');
  const hasDisconnected = states.some((s) => s === 'disconnected');

  if ((params.peerTimedOut || params.peerExhaustedRetries) && !hasConnected) {
    return 'FAILED';
  }
  if (hasFailed && !hasConnected) {
    return 'FAILED';
  }
  if (hasDisconnected || (hasFailed && hasConnected)) {
    return 'RECONNECTING';
  }

  const allConnected =
    states.length >= Math.max(1, params.remotePeerCount) && states.every((s) => s === 'connected');

  if (!allConnected) {
    return 'CONNECTING';
  }

  if (params.remoteAudioBlocked) {
    return 'ESTABLISHING_MEDIA';
  }

  if (!params.remoteAudioReceived) {
    return 'ESTABLISHING_MEDIA';
  }

  if (
    params.meetingType === 'VIDEO' &&
    params.remoteHasUnmutedCamera &&
    !params.remoteVideoReceived
  ) {
    return 'ESTABLISHING_MEDIA';
  }

  return 'CONNECTED';
}

export type VoiceAudioPipelineState =
  | 'MUTED'
  | 'FAILED'
  | 'AUDIO_PLAYING'
  | 'REMOTE_RECEIVING'
  | 'AUDIO_SENDING'
  | 'VOICE_DETECTED'
  | 'MIC_ACTIVE';

export function formatVoiceAudioPipelineLabel(state: VoiceAudioPipelineState): string {
  switch (state) {
    case 'MUTED':
      return 'Muted';
    case 'FAILED':
      return 'Audio Connection Failed';
    case 'AUDIO_PLAYING':
      return 'Audio Playing';
    case 'REMOTE_RECEIVING':
      return 'Remote Audio Receiving';
    case 'AUDIO_SENDING':
      return 'Audio Sending';
    case 'VOICE_DETECTED':
      return 'Voice Detected';
    default:
      return 'Microphone Active';
  }
}

export function computeVoiceAudioPipelineState(params: {
  hasLiveLocalMic: boolean;
  micErrorCode: MicErrorCode;
  isMuted: boolean;
  voiceDetected: boolean;
  peerCount: number;
  connectedPeers: number;
  outboundPacketsSent: number;
  outboundBytesSent: number;
  inboundPacketsReceived: number;
  inboundBytesReceived: number;
  audioPlaybackState: 'IDLE' | 'WAITING' | 'PLAYING' | 'BLOCKED' | 'MUTED';
  peerFailed?: boolean;
}): VoiceAudioPipelineState {
  if (!params.hasLiveLocalMic || params.micErrorCode !== 'NONE' || params.peerFailed) {
    return 'FAILED';
  }
  if (params.isMuted) {
    return 'MUTED';
  }
  if (
    params.inboundPacketsReceived > 0 &&
    params.inboundBytesReceived > 0 &&
    params.audioPlaybackState === 'PLAYING'
  ) {
    return 'AUDIO_PLAYING';
  }
  if (params.inboundPacketsReceived > 0 || params.inboundBytesReceived > 0) {
    return 'REMOTE_RECEIVING';
  }
  if (
    params.connectedPeers > 0 &&
    (params.outboundPacketsSent > 0 || params.outboundBytesSent > 0)
  ) {
    return 'AUDIO_SENDING';
  }
  if (params.voiceDetected) {
    return 'VOICE_DETECTED';
  }
  return 'MIC_ACTIVE';
}
