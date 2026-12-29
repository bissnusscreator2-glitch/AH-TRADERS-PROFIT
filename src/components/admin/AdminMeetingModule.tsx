import React, { useCallback, useEffect, useState } from 'react';
import {
  KeyRound,
  Lock,
  Mic,
  MicOff,
  PhoneOff,
  Play,
  Radio,
  RefreshCw,
  Shield,
  Trash2,
  UserCheck,
  UserX,
  Users,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import type { MeetingAdminConfigPublic } from '../../types/admin';
import type {
  GlobalMeetingState,
  MeetingAccessMode,
  MeetingHistoryRecord,
  MeetingSecurityMode,
  MeetingType,
} from '../../types/trading';
import type { MeetingSfuStatus, MeetingSlotsSummary } from '../../context/MeetingContext';

export function AdminMeetingModule({ onPolicyUpdated }: { onPolicyUpdated?: () => void }) {
  const [meeting, setMeeting] = useState<GlobalMeetingState | null>(null);
  const [slots, setSlots] = useState<MeetingSlotsSummary | null>(null);
  const [sfuStatus, setSfuStatus] = useState<MeetingSfuStatus | null>(null);
  const [config, setConfig] = useState<MeetingAdminConfigPublic | null>(null);
  const [history, setHistory] = useState<MeetingHistoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const [enabled, setEnabled] = useState(true);
  const [title, setTitle] = useState('AH TRADING Global Room');
  const [accessMode, setAccessMode] = useState<MeetingAccessMode>('FREE_ALL');
  const [securityMode, setSecurityMode] = useState<MeetingSecurityMode>('ALL_USERS');
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [videoEnabled, setVideoEnabled] = useState(true);
  const [privateEnabled, setPrivateEnabled] = useState(true);
  const [groupEnabled, setGroupEnabled] = useState(true);
  const [allowFullScreen, setAllowFullScreen] = useState(true);
  const [allowUserCreate, setAllowUserCreate] = useState(true);
  const [maxParticipants, setMaxParticipants] = useState(50);

  const [staffPassword, setStaffPassword] = useState('');
  const [roomPassword, setRoomPassword] = useState('');

  const [targetUid, setTargetUid] = useState('');
  const [uidAction, setUidAction] = useState<'ALLOW' | 'SELECTED' | 'LOCK' | 'CLEAR'>('ALLOW');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        state: GlobalMeetingState;
        slots?: MeetingSlotsSummary;
        sfuStatus?: MeetingSfuStatus;
        config: MeetingAdminConfigPublic;
        history: MeetingHistoryRecord[];
      }>('/api/admin-center/meeting');
      setMeeting(res.state);
      if (res.slots) setSlots(res.slots);
      if (res.sfuStatus) setSfuStatus(res.sfuStatus);
      setConfig(res.config);
      setHistory(res.history || []);
      setEnabled(res.config.enabled);
      setTitle(res.config.title);
      setAccessMode(res.config.accessMode);
      setSecurityMode(res.config.securityMode);
      setVoiceEnabled(res.config.voiceEnabled !== false);
      setVideoEnabled(res.config.videoEnabled !== false);
      setPrivateEnabled(res.config.privateEnabled !== false);
      setGroupEnabled(res.config.groupEnabled !== false);
      setAllowFullScreen(res.config.allowFullScreen !== false);
      setAllowUserCreate(res.config.allowUserCreate !== false);
      setMaxParticipants(res.config.maxParticipants || 50);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load meeting admin data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    setErr('');
    try {
      const res = await apiFetch<{
        state: GlobalMeetingState;
        slots?: MeetingSlotsSummary;
        sfuStatus?: MeetingSfuStatus;
        config: MeetingAdminConfigPublic;
      }>(
        '/api/admin-center/meeting/config',
        {
          method: 'PATCH',
          body: JSON.stringify({
            enabled,
            title: title.trim() || 'AH TRADING Global Room',
            accessMode,
            securityMode,
            voiceEnabled,
            videoEnabled,
            privateEnabled,
            groupEnabled,
            allowFullScreen,
            allowUserCreate,
            maxParticipants: Math.min(50, Math.max(2, Number(maxParticipants) || 50)),
          }),
        }
      );
      setMeeting(res.state);
      if (res.slots) setSlots(res.slots);
      if (res.sfuStatus) setSfuStatus(res.sfuStatus);
      setConfig(res.config);
      setMsg('Voice + Video Meeting policy updated.');
      onPolicyUpdated?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to update meeting config');
    }
  };

  const handleSaveCredentials = async (payload: {
    staffPassword?: string;
    clearStaff?: boolean;
    roomPassword?: string;
    clearRoom?: boolean;
  }) => {
    setMsg('');
    setErr('');
    try {
      const res = await apiFetch<{ state: GlobalMeetingState; config: MeetingAdminConfigPublic }>(
        '/api/admin-center/meeting/credentials',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
      setMeeting(res.state);
      setConfig(res.config);
      setStaffPassword('');
      setRoomPassword('');
      setMsg('Meeting credentials securely updated (scrypt hashed).');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to update credentials');
    }
  };

  const handleMemberRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetUid.trim()) return;
    setMsg('');
    setErr('');
    try {
      const res = await apiFetch<{ state: GlobalMeetingState; config: MeetingAdminConfigPublic }>(
        '/api/admin-center/meeting/member-rule',
        {
          method: 'POST',
          body: JSON.stringify({
            targetUidOrTraderId: targetUid.trim().toUpperCase(),
            rule: uidAction,
          }),
        }
      );
      setMeeting(res.state);
      setConfig(res.config);
      setTargetUid('');
      setMsg('UID access rule updated.');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to apply UID rule');
    }
  };

  const handleStartRoom = async (meetingType: MeetingType = 'VOICE') => {
    setMsg('');
    setErr('');
    try {
      const res = await apiFetch<{ state: GlobalMeetingState; slots?: MeetingSlotsSummary }>('/api/admin-center/meeting/start', {
        method: 'POST',
        body: JSON.stringify({ meetingType, title: title.trim() || undefined }),
      });
      setMeeting(res.state);
      if (res.slots) setSlots(res.slots);
      setMsg(`Started ${meetingType} Meeting Room (${res.state.meetingId}).`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to start meeting');
    }
  };

  const handleLockRoom = async (meetingType: MeetingType, locked: boolean) => {
    setMsg('');
    setErr('');
    try {
      const res = await apiFetch<{ state: GlobalMeetingState; slots?: MeetingSlotsSummary }>('/api/admin-center/meeting/lock', {
        method: 'POST',
        body: JSON.stringify({ meetingType, locked }),
      });
      setMeeting(res.state);
      if (res.slots) setSlots(res.slots);
      setMsg(`${meetingType} room ${locked ? 'locked (new joins paused)' : 'unlocked'}.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to lock/unlock meeting');
    }
  };

  const handleEndRoom = async (meetingType: MeetingType = 'VOICE') => {
    setMsg('');
    setErr('');
    try {
      const res = await apiFetch<{ state: GlobalMeetingState; slots?: MeetingSlotsSummary }>('/api/admin-center/meeting/end', {
        method: 'POST',
        body: JSON.stringify({ meetingType, reason: 'Ended by Administrator' }),
      });
      setMeeting(res.state);
      if (res.slots) setSlots(res.slots);
      setMsg(`Live ${meetingType} Meeting Room ended.`);
      void load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to end meeting');
    }
  };

  const handleKick = async (traderId: string, name: string, meetingType?: MeetingType) => {
    setMsg('');
    setErr('');
    try {
      const res = await apiFetch<{ state: GlobalMeetingState; slots?: MeetingSlotsSummary }>('/api/admin-center/meeting/kick', {
        method: 'POST',
        body: JSON.stringify({ targetTraderId: traderId, meetingType, reason: 'Removed from Meeting Room by Admin' }),
      });
      setMeeting(res.state);
      if (res.slots) setSlots(res.slots);
      setMsg(`Removed ${name} from active meeting.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to remove participant');
    }
  };

  const overrideEntries = Object.entries(config?.uidOverrides || {});

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-lg font-bold text-[#F5D76E]">
            24B · Global Voice Meeting Room Control
          </h2>
          <p className="text-xs text-[#A6A6A6]">
            Single atomic global WebRTC voice meeting room monitor, access modes, scrypt-hashed passwords, UID overrides, and session logs.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="h-8 px-3 rounded border border-[#302719] bg-[#141414] text-xs font-mono text-[#F5D76E] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {msg && (
        <div className="p-2.5 rounded bg-[#00D68F]/10 border border-[#00D68F]/40 text-xs font-mono text-[#00D68F]">
          {msg}
        </div>
      )}
      {err && (
        <div className="p-2.5 rounded bg-[#FF4D5A]/10 border border-[#FF4D5A]/40 text-xs font-mono text-[#FF4D5A]">
          {err}
        </div>
      )}

      {/* Atomic 2-Slot Live Room Cards (Max 1 Voice + Max 1 Video = 2 Total) */}
      {sfuStatus && (
        <div className="p-3 rounded-lg border border-[#302719] bg-[#080808] text-xs font-mono text-[#A6A6A6] flex flex-wrap items-center gap-2">
          <span className="px-2 py-0.5 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[#F5D76E] font-bold">
            {sfuStatus.mode}
          </span>
          <span>SFU: {sfuStatus.sfuConfigured ? sfuStatus.sfuProvider : 'Not Configured'}</span>
          <span>·</span>
          <span>TURN: {sfuStatus.turnConfigured ? 'Configured' : 'STUN Only'}</span>
          <span>·</span>
          <span className="text-[#A6A6A6]">{sfuStatus.note}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {(['VOICE', 'VIDEO'] as MeetingType[]).map((slotType) => {
          const s = slots?.[slotType] || (slotType === 'VOICE' ? meeting : null);
          const isActive = s && (s.status === 'LIVE' || s.status === 'LOCKED');
          return (
            <div key={slotType} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                    <span
                      className={`px-2 py-0.5 rounded border font-bold inline-flex items-center gap-1.5 ${
                        s?.status === 'LOCKED'
                          ? 'border-[#F5D76E]/50 bg-[#F5D76E]/15 text-[#F5D76E]'
                          : isActive
                          ? 'border-[#00D68F]/50 bg-[#00D68F]/15 text-[#00D68F]'
                          : 'border-[#302719] bg-[#050505] text-[#A6A6A6]'
                      }`}
                    >
                      <Radio className="w-3 h-3" />
                      <span>{slotType} · {s?.status || 'OFFLINE'}</span>
                    </span>
                    <span className="text-[#A6A6A6] inline-flex items-center gap-1">
                      <Users className="w-3.5 h-3.5 text-[#D4AF37]" />
                      {s?.totalActiveCount ?? 0}/{s?.maxParticipants ?? maxParticipants}
                    </span>
                  </div>
                  <div className="text-xs text-[#F5F5F5]">
                    {s?.title || `${title} · ${slotType}`}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {!isActive ? (
                    <button
                      type="button"
                      onClick={() => void handleStartRoom(slotType)}
                      className="h-8 px-3 rounded bg-[#00D68F] hover:bg-[#19E8A4] text-[#050505] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Play className="w-3 h-3" />
                      Start {slotType}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleLockRoom(slotType, s?.status !== 'LOCKED')}
                        className="h-8 px-2.5 rounded border border-[#D4AF37]/50 text-[#F5D76E] text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Lock className="w-3 h-3" />
                        {s?.status === 'LOCKED' ? 'Unlock' : 'Lock'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleEndRoom(slotType)}
                        className="h-8 px-3 rounded bg-[#FF4D5A] hover:bg-[#FF6B76] text-[#050505] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <PhoneOff className="w-3 h-3" />
                        End
                      </button>
                    </>
                  )}
                </div>
              </div>
              {s && s.participants.length > 0 && (
                <div className="space-y-1 border-t border-[#302719] pt-2">
                  {s.participants.map((p) => (
                    <div key={p.traderId} className="flex items-center justify-between text-[11px] font-mono bg-[#050505] border border-[#302719] rounded px-2.5 py-1.5">
                      <span className="text-[#F5F5F5] truncate">{p.displayName} ({p.ahUid}){p.isHost ? ' · HOST' : ''}</span>
                      <button
                        type="button"
                        onClick={() => void handleKick(p.traderId, p.displayName, slotType)}
                        className="text-[#FF4D5A] hover:underline cursor-pointer"
                      >
                        Kick
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Live Status & Controls */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs font-mono text-[#F5D76E]">
            PRIMARY SLOT SUMMARY: {slots?.activeTotalCount ?? (meeting?.status === 'LIVE' ? 1 : 0)} / 2 ACTIVE SIMULTANEOUS MEETINGS
          </div>
        </div>

        {/* Active Participants Table */}
        <div className="border-t border-[#302719] pt-3 space-y-2">
          <div className="text-[11px] font-mono font-semibold text-[#F5D76E]">
            CONNECTED VOICE PARTICIPANTS ({meeting?.participants.length || 0})
          </div>
          {!meeting || meeting.participants.length === 0 ? (
            <div className="text-xs text-[#A6A6A6] font-mono">
              No participants connected in the global voice room.
            </div>
          ) : (
            <div className="space-y-1.5">
              {meeting.participants.map((p) => (
                <div
                  key={p.traderId}
                  className="p-2.5 rounded bg-[#050505] border border-[#302719] flex flex-wrap items-center justify-between gap-2 text-xs font-mono"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {p.avatarUrl ? (
                      <img
                        src={p.avatarUrl}
                        alt={p.displayName}
                        className="w-7 h-7 rounded-full object-cover border border-[#D4AF37]"
                      />
                    ) : (
                      <div className="w-7 h-7 rounded-full bg-[#1A1710] border border-[#302719] flex items-center justify-center text-[10px] text-[#F5D76E]">
                        {p.displayName.slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[#F5F5F5] font-semibold">
                        <span className="truncate">{p.displayName}</span>
                        {p.isHost && (
                          <span className="px-1.5 py-0.2 rounded bg-[#D4AF37] text-[#050505] text-[9px] font-bold">
                            HOST
                          </span>
                        )}
                        {p.isAdmin && (
                          <span className="px-1.5 py-0.2 rounded border border-[#D4AF37]/50 text-[#F5D76E] text-[9px]">
                            ADMIN
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-[#A6A6A6]">
                        {p.ahUid} · {p.connectionStatus}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] ${
                        p.micState === 'MIC_ON'
                          ? 'border-[#00D68F]/40 bg-[#00D68F]/10 text-[#00D68F]'
                          : 'border-[#FF4D5A]/40 bg-[#FF4D5A]/10 text-[#FF4D5A]'
                      }`}
                    >
                      {p.micState === 'MIC_ON' ? <Mic className="w-3 h-3" /> : <MicOff className="w-3 h-3" />}
                      <span>{p.micState}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleKick(p.traderId, p.displayName)}
                      className="h-7 px-2.5 rounded border border-[#FF4D5A]/50 bg-[#FF4D5A]/10 hover:bg-[#FF4D5A]/20 text-[#FF4D5A] text-[10px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <UserX className="w-3 h-3" />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Room Policy & Security Mode */}
      <form onSubmit={handleSaveConfig} className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[#F5D76E]">
          <Shield className="w-4 h-4 text-[#D4AF37]" />
          <span>ROOM ACCESS &amp; SECURITY POLICY</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs font-mono">
          <div>
            <label className="block text-[10px] text-[#A6A6A6] mb-1">Room Title</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
            />
          </div>
          <div>
            <label className="block text-[10px] text-[#A6A6A6] mb-1">Access Mode</label>
            <select
              value={accessMode}
              onChange={(e) => setAccessMode(e.target.value as MeetingAccessMode)}
              className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
            >
              <option value="FREE_ALL">FREE_ALL (All Authenticated Users)</option>
              <option value="PAID_ONLY">PAID_ONLY (Active VIP / Paid + Overrides)</option>
              <option value="SELECTED_USERS">SELECTED_USERS (Whitelist Only)</option>
              <option value="LOCKED_DISABLED">LOCKED_DISABLED (Admins Only)</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] text-[#A6A6A6] mb-1">Security Mode</label>
            <select
              value={securityMode}
              onChange={(e) => setSecurityMode(e.target.value as MeetingSecurityMode)}
              className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
            >
              <option value="ALL_USERS">ALL_USERS (No Room Password)</option>
              <option value="STAFF_ONLY">STAFF_ONLY (Admin / Staff Password)</option>
              <option value="ROOM_PASSWORD">ROOM_PASSWORD (Join Password Required)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs font-mono pt-1">
          {[
            ['Voice Calls', voiceEnabled, setVoiceEnabled],
            ['Video Calls', videoEnabled, setVideoEnabled],
            ['Private Calls', privateEnabled, setPrivateEnabled],
            ['Group Calls', groupEnabled, setGroupEnabled],
            ['Allow Fullscreen', allowFullScreen, setAllowFullScreen],
            ['User Create Room', allowUserCreate, setAllowUserCreate],
          ].map(([label, val, setter]) => (
            <label key={String(label)} className="inline-flex items-center gap-1.5 text-[#F5F5F5] cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(val)}
                onChange={(e) => (setter as (v: boolean) => void)(e.target.checked)}
                className="accent-[#D4AF37]"
              />
              <span>{String(label)}</span>
            </label>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono pt-1">
          <div>
            <label className="block text-[10px] text-[#A6A6A6] mb-1">Max Participants per Room (2–50)</label>
            <input
              type="number"
              min={2}
              max={50}
              value={maxParticipants}
              onChange={(e) => setMaxParticipants(Number(e.target.value))}
              className="w-full h-9 px-3 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="inline-flex items-center gap-2 text-xs text-[#F5F5F5] cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="accent-[#D4AF37]"
            />
            <span>Meeting Rooms Enabled Globally</span>
          </label>
          <button
            type="submit"
            className="h-8 px-4 rounded bg-[#D4AF37] hover:bg-[#F5D76E] text-[#050505] text-xs font-bold cursor-pointer"
          >
            Save Policy
          </button>
        </div>
      </form>

      {/* Staff & Room Password Management (Write-only) */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[#F5D76E]">
          <KeyRound className="w-4 h-4 text-[#D4AF37]" />
          <span>MEETING ROOM PASSWORDS (SCRYPT HASHED · NEVER DISPLAYED)</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono">
          <div className="p-3 rounded bg-[#050505] border border-[#302719] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#F5F5F5]">Staff Password (STAFF_ONLY)</span>
              <span className={config?.staffPasswordConfigured ? 'text-[#00D68F]' : 'text-[#A6A6A6]'}>
                {config?.staffPasswordConfigured ? 'CONFIGURED' : 'NOT SET'}
              </span>
            </div>
            <div className="flex gap-2">
              <input
                type="password"
                value={staffPassword}
                onChange={(e) => setStaffPassword(e.target.value)}
                placeholder="New staff password (min 4 chars)"
                className="flex-1 h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
              />
              <button
                type="button"
                disabled={staffPassword.trim().length < 4}
                onClick={() => void handleSaveCredentials({ staffPassword: staffPassword.trim() })}
                className="h-8 px-3 rounded bg-[#D4AF37] disabled:opacity-40 text-[#050505] font-bold cursor-pointer"
              >
                Set
              </button>
              {config?.staffPasswordConfigured && (
                <button
                  type="button"
                  onClick={() => void handleSaveCredentials({ clearStaff: true })}
                  className="h-8 px-2.5 rounded border border-[#FF4D5A]/50 text-[#FF4D5A] cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div className="p-3 rounded bg-[#050505] border border-[#302719] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[#F5F5F5]">Room Password (ROOM_PASSWORD)</span>
              <span className={config?.roomPasswordConfigured ? 'text-[#00D68F]' : 'text-[#A6A6A6]'}>
                {config?.roomPasswordConfigured ? 'CONFIGURED' : 'NOT SET'}
              </span>
            </div>
            <div className="flex gap-2">
              <input
                type="password"
                value={roomPassword}
                onChange={(e) => setRoomPassword(e.target.value)}
                placeholder="New room join password (min 4 chars)"
                className="flex-1 h-8 px-2.5 rounded bg-[#0D0D0D] border border-[#302719] text-[#F5F5F5]"
              />
              <button
                type="button"
                disabled={roomPassword.trim().length < 4}
                onClick={() => void handleSaveCredentials({ roomPassword: roomPassword.trim() })}
                className="h-8 px-3 rounded bg-[#D4AF37] disabled:opacity-40 text-[#050505] font-bold cursor-pointer"
              >
                Set
              </button>
              {config?.roomPasswordConfigured && (
                <button
                  type="button"
                  onClick={() => void handleSaveCredentials({ clearRoom: true })}
                  className="h-8 px-2.5 rounded border border-[#FF4D5A]/50 text-[#FF4D5A] cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* UID Access Overrides & Selected Whitelist */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[#F5D76E]">
          <UserCheck className="w-4 h-4 text-[#D4AF37]" />
          <span>UID ACCESS OVERRIDES &amp; SELECTED WHITELIST</span>
        </div>

        <form onSubmit={handleMemberRule} className="flex flex-wrap gap-2 text-xs font-mono">
          <input
            type="text"
            value={targetUid}
            onChange={(e) => setTargetUid(e.target.value)}
            placeholder="Trader UID (e.g. AH100-123456)"
            className="flex-1 min-w-[200px] h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-[#F5F5F5]"
          />
          <select
            value={uidAction}
            onChange={(e) => setUidAction(e.target.value as typeof uidAction)}
            className="h-8 px-2.5 rounded bg-[#050505] border border-[#302719] text-[#F5D76E]"
          >
            <option value="ALLOW">ALLOW (Complimentary Free)</option>
            <option value="SELECTED">SELECTED (Whitelist Only)</option>
            <option value="LOCK">LOCK (Block User)</option>
            <option value="CLEAR">CLEAR Rule</option>
          </select>
          <button
            type="submit"
            className="h-8 px-3.5 rounded bg-[#D4AF37] text-[#050505] font-bold cursor-pointer"
          >
            Apply UID Rule
          </button>
        </form>

        {(overrideEntries.length > 0 || (config?.selectedAllowUids?.length ?? 0) > 0) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono">
            {overrideEntries.map(([uid, mode]) => (
              <div
                key={uid}
                className="px-2.5 py-1.5 rounded bg-[#050505] border border-[#302719] flex items-center justify-between"
              >
                <span className="text-[#F5F5F5]">
                  {uid} ·{' '}
                  <span className={mode === 'ALLOW' ? 'text-[#00D68F]' : 'text-[#FF4D5A]'}>
                    {mode === 'ALLOW' ? 'COMPLIMENTARY ALLOW' : 'LOCKED'}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void apiFetch('/api/admin-center/meeting/member-rule', {
                      method: 'POST',
                      body: JSON.stringify({ targetUidOrTraderId: uid, rule: 'CLEAR' }),
                    }).then(() => load())
                  }
                  className="text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
            {(config?.selectedAllowUids || []).map((uid) => (
              <div
                key={`sel-${uid}`}
                className="px-2.5 py-1.5 rounded bg-[#050505] border border-[#302719] flex items-center justify-between"
              >
                <span className="text-[#F5D76E]">{uid} · SELECTED WHITELIST</span>
                <button
                  type="button"
                  onClick={() =>
                    void apiFetch('/api/admin-center/meeting/member-rule', {
                      method: 'POST',
                      body: JSON.stringify({ targetUidOrTraderId: uid, rule: 'CLEAR' }),
                    }).then(() => load())
                  }
                  className="text-[#A6A6A6] hover:text-[#FF4D5A] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Meeting History */}
      <div className="bg-[#0D0D0D] border border-[#302719] rounded-lg p-4 space-y-2.5">
        <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[#F5D76E]">
          <Lock className="w-3.5 h-3.5 text-[#D4AF37]" />
          <span>MEETING SESSION HISTORY ({history.length})</span>
        </div>
        {history.length === 0 ? (
          <div className="text-xs font-mono text-[#A6A6A6]">No past meeting sessions recorded yet.</div>
        ) : (
          <div className="space-y-1.5 max-h-72 overflow-y-auto text-[11px] font-mono">
            {history.map((h) => (
              <div
                key={h.meetingId}
                className="p-2.5 rounded bg-[#050505] border border-[#302719] flex flex-wrap items-center justify-between gap-2"
              >
                <div>
                  <div className="text-[#F5F5F5] font-semibold">
                    {h.title} <span className="text-[#D4AF37]">({h.meetingId})</span>
                  </div>
                  <div className="text-[10px] text-[#A6A6A6]">
                    Started by {h.createdByName} ({h.createdByUid}) · Peak {h.peakParticipants} ·{' '}
                    {h.durationSec}s · Host shifts: {h.hostChanges.length}
                  </div>
                </div>
                <div className="text-right text-[10px] text-[#A6A6A6]">
                  <div>{new Date(h.endedAt).toLocaleString()}</div>
                  <div className="text-[#F5D76E]">{h.endReason}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
