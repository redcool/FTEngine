// FtLobbyMatchmaker.js — L2 多人联机房间大厅状态机（Idle→Creating/Joining→Waiting→Starting→InMatch→Reconnecting + 1~8 人上限 + 房主顺位迁移 + 断线令牌恢复 · <=240L）。

export const FT_LOBBY_STATES = Object.freeze({
  IDLE: 'Idle', CREATING: 'Creating', JOINING: 'Joining', WAITING: 'Waiting', STARTING: 'Starting', IN_MATCH: 'InMatch', RECONNECTING: 'Reconnecting',
});
export const FT_LOBBY_MIN_PLAYERS_CAP = 1, FT_LOBBY_MAX_PLAYERS_CAP = 8;

const finiteOr = (value, fallback = 0) => { const n = Number(value); return Number.isFinite(n) ? n : fallback; };

/** 创建多人房间大厅与准备倒计时状态机（纯逻辑零 DOM / 零外部依赖）。 */
export function createFtLobbyMatchmaker({ maxPlayers = 4, minPlayersToStart = 2, countdownSeconds = 3.0, reconnectGraceMs = 15000, tokenSeed = 7731 } = {}) {
  const roomCapacity = Math.max(FT_LOBBY_MIN_PLAYERS_CAP, Math.min(FT_LOBBY_MAX_PLAYERS_CAP, Math.trunc(finiteOr(maxPlayers, 4))));
  const minReadyPlayers = Math.max(1, Math.min(roomCapacity, Math.trunc(finiteOr(minPlayersToStart, 2))));
  const startCountdownSec = Math.max(0.1, finiteOr(countdownSeconds, 3.0)), graceWindowMs = Math.max(1000, finiteOr(reconnectGraceMs, 15000));

  let state = FT_LOBBY_STATES.IDLE, roomId = null, hostPlayerId = null, nextJoinOrder = 0, countdownRemainingSec = 0, disposed = false;
  let tokenCounter = Math.max(1, Math.trunc(finiteOr(tokenSeed, 7731)));
  const members = new Map(), listeners = new Set();

  const emit = (eventType, detail = {}) => { const payload = { type: eventType, roomId, state, ...detail }; for (const handler of listeners) handler(payload); };
  function transitionState(nextState, reason = '') { if (state === nextState) return; const previousState = state; state = nextState; emit('state_changed', { previousState, nextState, reason }); }
  function issueToken(playerId) { tokenCounter = (tokenCounter * 1664525 + 1013904223) >>> 0; return `ft_rc_${roomId || 'room'}_${playerId}_${tokenCounter.toString(16)}`; }
  const getConnectedMembersSorted = () => Array.from(members.values()).filter((m) => m.connected).sort((a, b) => a.joinOrder - b.joinOrder);

  function evaluateReadyCountdown() {
    if (state !== FT_LOBBY_STATES.WAITING && state !== FT_LOBBY_STATES.STARTING) return;
    const connected = getConnectedMembersSorted();
    const allReady = connected.length >= minReadyPlayers && connected.every((member) => member.ready);
    if (allReady && state === FT_LOBBY_STATES.WAITING) {
      countdownRemainingSec = startCountdownSec;
      transitionState(FT_LOBBY_STATES.STARTING, 'all_players_ready');
      emit('countdown_started', { countdownSeconds: countdownRemainingSec });
    } else if (!allReady && state === FT_LOBBY_STATES.STARTING) {
      countdownRemainingSec = 0;
      transitionState(FT_LOBBY_STATES.WAITING, 'ready_check_cancelled');
      emit('countdown_cancelled', {});
    }
  }

  function migrateHostIfNeeded(reason = 'host_disconnected') {
    const currentHost = hostPlayerId ? members.get(hostPlayerId) : null;
    if (currentHost && currentHost.connected) return false;
    const connected = getConnectedMembersSorted();
    const previousHostId = hostPlayerId;
    if (connected.length === 0) {
      hostPlayerId = null;
      return false;
    }
    hostPlayerId = connected[0].playerId;
    emit('host_migrated', { previousHostId, newHostId: hostPlayerId, reason });
    return true;
  }

  function createRoom({ roomId: requestedRoomId, hostPlayerId: creatorId, displayName = '' } = {}) {
    if (disposed) return { ok: false, reason: 'disposed' };
    const cleanRoomId = String(requestedRoomId || '').trim(), cleanHostId = String(creatorId || '').trim();
    if (!cleanRoomId || !cleanHostId) return { ok: false, reason: 'invalid_room_or_host' };
    members.clear(); nextJoinOrder = 0; countdownRemainingSec = 0; roomId = cleanRoomId;
    transitionState(FT_LOBBY_STATES.CREATING, 'create_room');
    const token = issueToken(cleanHostId);
    members.set(cleanHostId, { playerId: cleanHostId, displayName: String(displayName || cleanHostId), joinOrder: ++nextJoinOrder, ready: false, connected: true, disconnectedAtMs: null, reconnectToken: token });
    hostPlayerId = cleanHostId;
    transitionState(FT_LOBBY_STATES.WAITING, 'room_ready');
    emit('player_joined', { playerId: cleanHostId, isHost: true });
    return { ok: true, roomId, hostPlayerId, reconnectToken: token, maxPlayers: roomCapacity };
  }

  function joinRoom({ roomId: targetRoomId, playerId, displayName = '' } = {}) {
    if (disposed) return { ok: false, reason: 'disposed' };
    const cleanRoomId = String(targetRoomId || roomId || '').trim(), cleanPlayerId = String(playerId || '').trim();
    if (!cleanRoomId || !cleanPlayerId) return { ok: false, reason: 'invalid_join_args' };
    if (state === FT_LOBBY_STATES.IDLE) { roomId = cleanRoomId; transitionState(FT_LOBBY_STATES.JOINING, 'join_room'); transitionState(FT_LOBBY_STATES.WAITING, 'joined_room'); }
    else if (roomId && cleanRoomId !== roomId) return { ok: false, reason: 'room_id_mismatch' };
    if (state === FT_LOBBY_STATES.IN_MATCH || state === FT_LOBBY_STATES.RECONNECTING) return { ok: false, reason: 'match_already_in_progress' };
    if (members.has(cleanPlayerId)) {
      const existing = members.get(cleanPlayerId); existing.connected = true; existing.disconnectedAtMs = null;
      return { ok: true, roomId, rejoined: true, reconnectToken: existing.reconnectToken, isHost: hostPlayerId === cleanPlayerId };
    }
    if (members.size >= roomCapacity) return { ok: false, reason: 'room_full', maxPlayers: roomCapacity };
    const token = issueToken(cleanPlayerId);
    members.set(cleanPlayerId, { playerId: cleanPlayerId, displayName: String(displayName || cleanPlayerId), joinOrder: ++nextJoinOrder, ready: false, connected: true, disconnectedAtMs: null, reconnectToken: token });
    if (!hostPlayerId) hostPlayerId = cleanPlayerId;
    emit('player_joined', { playerId: cleanPlayerId, isHost: hostPlayerId === cleanPlayerId });
    evaluateReadyCountdown();
    return { ok: true, roomId, reconnectToken: token, isHost: hostPlayerId === cleanPlayerId, memberCount: members.size };
  }

  /** 设置成员准备态：全员就绪且达最小人数即自动进入 Starting 倒计时。 */
  function setPlayerReady(playerId, isReady = true) {
    const member = members.get(String(playerId || ''));
    if (!member || !member.connected) return { ok: false, reason: 'player_not_connected' };
    if (state !== FT_LOBBY_STATES.WAITING && state !== FT_LOBBY_STATES.STARTING) {
      return { ok: false, reason: 'invalid_lobby_state', state };
    }
    member.ready = Boolean(isReady);
    emit('player_ready_changed', { playerId: member.playerId, ready: member.ready });
    evaluateReadyCountdown();
    return { ok: true, ready: member.ready, state, countdownRemainingSec };
  }

  /** 标记玩家掉线：保留断线重连令牌宽限窗；若掉线者为房主则立刻按入房顺位自动迁移房主！ */
  function markPlayerDisconnected(playerId, nowMs = 0) {
    const member = members.get(String(playerId || ''));
    if (!member) return { ok: false, reason: 'player_not_found' };
    member.connected = false;
    member.ready = false;
    member.disconnectedAtMs = finiteOr(nowMs, 0);
    emit('player_disconnected', { playerId: member.playerId });

    const migrated = migrateHostIfNeeded('host_disconnected');
    const connected = getConnectedMembersSorted();
    if (connected.length === 0 && (state === FT_LOBBY_STATES.IN_MATCH || state === FT_LOBBY_STATES.WAITING || state === FT_LOBBY_STATES.STARTING)) {
      countdownRemainingSec = 0;
      transitionState(FT_LOBBY_STATES.RECONNECTING, 'all_players_disconnected');
    } else {
      evaluateReadyCountdown();
    }
    return { ok: true, hostMigrated: migrated, newHostId: hostPlayerId, state };
  }

  /** 凭断线重连令牌在宽限期内恢复会话席位（令牌失效或超时则拒绝）。 */
  function reconnectPlayer({ playerId, reconnectToken, nowMs = 0 } = {}) {
    const member = members.get(String(playerId || ''));
    if (!member) return { ok: false, reason: 'player_not_found' };
    if (!reconnectToken || reconnectToken !== member.reconnectToken) return { ok: false, reason: 'invalid_reconnect_token' };
    const elapsedMs = member.disconnectedAtMs === null ? 0 : Math.max(0, finiteOr(nowMs, 0) - member.disconnectedAtMs);
    if (elapsedMs > graceWindowMs) {
      members.delete(member.playerId);
      return { ok: false, reason: 'reconnect_grace_expired', elapsedMs };
    }
    member.connected = true;
    member.disconnectedAtMs = null;
    if (!hostPlayerId) hostPlayerId = member.playerId;
    if (state === FT_LOBBY_STATES.RECONNECTING) {
      transitionState(FT_LOBBY_STATES.IN_MATCH, 'player_reconnected');
    }
    emit('player_reconnected', { playerId: member.playerId, isHost: hostPlayerId === member.playerId });
    return { ok: true, playerId: member.playerId, hostPlayerId, state };
  }

  function leaveRoom(playerId) {
    const cleanId = String(playerId || '');
    if (!members.delete(cleanId)) return false;
    emit('player_left', { playerId: cleanId });
    migrateHostIfNeeded('host_left');
    if (members.size === 0) {
      roomId = null; hostPlayerId = null; countdownRemainingSec = 0;
      transitionState(FT_LOBBY_STATES.IDLE, 'room_empty');
    } else {
      evaluateReadyCountdown();
    }
    return true;
  }

  /** 推进准备倒计时（Starting → InMatch）并自动清理超出宽限期的断线席位。 */
  function tick(deltaSeconds = 1 / 60, nowMs = 0) {
    const dt = Math.max(0, finiteOr(deltaSeconds, 0));
    const currentNow = finiteOr(nowMs, 0);
    for (const member of Array.from(members.values())) {
      if (!member.connected && member.disconnectedAtMs !== null && (currentNow - member.disconnectedAtMs) > graceWindowMs) {
        members.delete(member.playerId);
        emit('player_timed_out', { playerId: member.playerId });
      }
    }
    if (state === FT_LOBBY_STATES.STARTING) {
      countdownRemainingSec = Math.max(0, countdownRemainingSec - dt);
      if (countdownRemainingSec <= 1e-6) {
        countdownRemainingSec = 0;
        transitionState(FT_LOBBY_STATES.IN_MATCH, 'countdown_complete');
        emit('match_started', { hostPlayerId, playerCount: getConnectedMembersSorted().length });
      }
    }
    return getRoomSnapshot();
  }

  function getRoomSnapshot() {
    const playerList = Array.from(members.values())
      .sort((a, b) => a.joinOrder - b.joinOrder)
      .map((m) => ({ playerId: m.playerId, displayName: m.displayName, joinOrder: m.joinOrder, isHost: m.playerId === hostPlayerId, ready: m.ready, connected: m.connected }));
    return {
      roomId, state, hostPlayerId, maxPlayers: roomCapacity, minPlayersToStart: minReadyPlayers,
      playerCount: playerList.length, connectedCount: playerList.filter((p) => p.connected).length,
      countdownRemainingSec: Number(countdownRemainingSec.toFixed(3)), players: playerList,
    };
  }

  function reset() {
    members.clear(); roomId = null; hostPlayerId = null; nextJoinOrder = 0; countdownRemainingSec = 0;
    state = FT_LOBBY_STATES.IDLE;
  }

  return {
    createRoom, joinRoom, setPlayerReady, markPlayerDisconnected, reconnectPlayer, leaveRoom, tick, getRoomSnapshot, reset,
    onEvent(handler) { listeners.add(handler); return () => listeners.delete(handler); },
    getState: () => state,
    getHostPlayerId: () => hostPlayerId,
    dispose() { disposed = true; reset(); listeners.clear(); },
  };
}
