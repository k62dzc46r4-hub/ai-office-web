/* AI 비서실 대시보드 — 로그인 게이트 · 비서실 지시 · 에이전트 채팅방
   비밀값은 여기에도, config.js에도 넣지 않습니다. (클라이언트 ID·릴레이 주소만) */
(() => {
  'use strict';

  const cfg = window.AI_OFFICE_CONFIG || {};
  const RELAY = String(cfg.relayUrl || '').trim().replace(/\/+$/, '');
  const CLIENT_ID = String(cfg.googleClientId || '').trim();

  const SESSION_KEY = 'aiOffice.session';
  const PREFS_KEY = 'aiOffice.prefs';
  const POLL_DESK_MS = 25000;
  const POLL_ROOM_MS = 28000;
  const TURN_ROLES = ['기획·아이디어', '실행 가능성 점검', '보완·카피', '마무리'];

  const state = {
    token: '',
    email: '',
    expiresAt: 0,
    tab: 'desk',
    deskTarget: 'muse',
    roomTarget: 'muse',
    mode: 'single',
    turns: 4,
    feed: [],
    acked: new Set(),
    hideBefore: 0,
    sending: false,
    timer: 0,
    preview: false,
  };

  const $ = (id) => document.getElementById(id);
  const isTouch = () => window.matchMedia('(hover: none)').matches;

  /* ───────────────────────── 공통 유틸 ───────────────────────── */

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clock(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }

  function speakerOf(source) {
    return source === 'pickle' ? 'pickle' : 'muse';
  }

  function speakerName(source) {
    return source === 'pickle' ? '피클 AI' : '메타 뮤즈';
  }

  function speakerEmoji(source) {
    return source === 'pickle' ? '🥒' : '🎭';
  }

  function topicOf(item) {
    const match = /^\[자동 회의 (\d+)\/(\d+)\] 주제:\s*([\s\S]*)$/.exec(item.message || '');
    if (match) return { turn: Number(match[1]), max: Number(match[2]), topic: match[3].split('\n')[0].trim() };
    return null;
  }

  function roleFor(turn) {
    return TURN_ROLES[(Math.max(1, turn) - 1) % TURN_ROLES.length];
  }

  function savePrefs() {
    if (state.preview) return; // 미리보기는 여러 프레임이 sessionStorage를 공유하므로 저장하지 않음
    try {
      sessionStorage.setItem(
        PREFS_KEY,
        JSON.stringify({
          tab: state.tab,
          mode: state.mode,
          turns: state.turns,
          deskTarget: state.deskTarget,
          roomTarget: state.roomTarget,
        })
      );
    } catch (_) {
      /* 저장 실패는 무시 */
    }
  }

  function loadPrefs() {
    if (state.preview) return;
    try {
      const raw = sessionStorage.getItem(PREFS_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (['desk', 'room'].includes(saved.tab)) state.tab = saved.tab;
      if (['single', 'meeting'].includes(saved.mode)) state.mode = saved.mode;
      if ([4, 6, 8].includes(Number(saved.turns))) state.turns = Number(saved.turns);
      if (['muse', 'pickle'].includes(saved.deskTarget)) state.deskTarget = saved.deskTarget;
      if (['muse', 'pickle'].includes(saved.roomTarget)) state.roomTarget = saved.roomTarget;
    } catch (_) {
      /* 무시 */
    }
  }

  /* ───────────────────────── 세션 ───────────────────────── */

  function readSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      if (!saved || !saved.token) return null;
      if (saved.expiresAt && Date.now() > saved.expiresAt * 1000) return null;
      return saved;
    } catch (_) {
      return null;
    }
  }

  function writeSession(token, email, expiresAt) {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token, email, expiresAt }));
    } catch (_) {
      /* 무시 */
    }
  }

  function clearSession() {
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch (_) {
      /* 무시 */
    }
  }

  /* ───────────────────────── API ───────────────────────── */

  async function api(path, options = {}) {
    if (state.preview) throw new Error('preview');
    const headers = {};
    if (options.body) headers['Content-Type'] = 'application/json';
    if (options.apiKey) headers['X-API-Key'] = options.apiKey;
    else if (state.token) headers.Authorization = `Bearer ${state.token}`;

    let response;
    try {
      response = await fetch(RELAY + path, {
        method: options.method || 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        cache: 'no-store',
      });
    } catch (_) {
      const err = new Error('릴레이에 연결하지 못했어요. 무료 플랜은 첫 요청에 30~50초 걸릴 수 있어요.');
      err.offline = true;
      throw err;
    }

    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch (_) {
      data = {};
    }

    if (response.status === 401) {
      logout('세션이 만료되었어요. 다시 로그인해 주세요.');
      const err = new Error('unauthorized');
      err.status = 401;
      throw err;
    }
    if (!response.ok) {
      const detail = typeof data.detail === 'string' ? data.detail : '';
      const err = new Error(detail || `요청을 처리하지 못했어요 (${response.status})`);
      err.status = response.status;
      throw err;
    }
    return data;
  }

  /* ───────────────────────── 로그인 ───────────────────────── */

  function showGate(message, ok) {
    $('app').hidden = true;
    $('gate').hidden = false;
    $('logoutBtn').hidden = true;
    $('userChip').hidden = true;
    const msg = $('gateMsg');
    if (message !== undefined) {
      msg.textContent = message;
      msg.classList.toggle('ok', Boolean(ok));
    }
  }

  function showApp() {
    $('gate').hidden = true;
    $('app').hidden = false;
    $('logoutBtn').hidden = false;
    const chip = $('userChip');
    chip.textContent = state.email || '';
    chip.hidden = !state.email;
  }

  function logout(message) {
    stopPolling();
    clearSession();
    state.token = '';
    state.email = '';
    state.feed = [];
    state.acked.clear();
    if (window.google?.accounts?.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (_) {
        /* 무시 */
      }
    }
    showGate(message || '');
  }

  function setupGoogle() {
    const notice = $('setupNotice');
    const missing = !RELAY || !CLIENT_ID;
    notice.hidden = !missing;
    if (missing) {
      $('gsiButton').hidden = true;
      return;
    }
    $('gsiButton').hidden = false;

    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (window.google?.accounts?.id) {
        clearInterval(timer);
        window.google.accounts.id.initialize({
          client_id: CLIENT_ID,
          callback: onCredential,
          ux_mode: 'popup',
          auto_select: false,
        });
        window.google.accounts.id.renderButton($('gsiButton'), {
          type: 'standard',
          theme: 'filled_black',
          size: 'large',
          shape: 'pill',
          text: 'signin_with',
          locale: 'ko',
          width: 240,
        });
      } else if (tries > 60) {
        clearInterval(timer);
        showGate('Google 로그인 스크립트를 불러오지 못했어요. 광고 차단 설정을 확인해 주세요.');
      }
    }, 200);
  }

  async function onCredential(response) {
    const idToken = response?.credential;
    if (!idToken) {
      showGate('Google 로그인 응답을 받지 못했어요.');
      return;
    }
    $('gateMsg').textContent = '확인 중…';
    try {
      const data = await api('/api/auth/google', { method: 'POST', body: { id_token: idToken } });
      state.token = data.token;
      state.email = data.email || '';
      state.expiresAt = data.expires_at || 0;
      writeSession(state.token, state.email, state.expiresAt);
      $('gateMsg').textContent = '';
      showApp();
      await refreshFeed({ initial: true });
      startPolling();
    } catch (err) {
      if (err.status === 403) showGate('허용된 계정이 아니에요. (ALLOWED_EMAILS 확인)');
      else if (err.status === 401) showGate('로그인을 확인하지 못했어요. 다시 시도해 주세요.');
      else showGate(err.message || '로그인에 실패했어요.');
    }
  }

  /* ───────────────────────── 탭 ───────────────────────── */

  function setTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.tab').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $('deskPanel').hidden = tab !== 'desk';
    $('roomPanel').hidden = tab !== 'room';
    savePrefs();
    render();
    startPolling();
  }

  /* ───────────────────────── 데이터 ───────────────────────── */

  async function refreshFeed(options = {}) {
    if (state.preview) {
      render();
      return;
    }
    try {
      const data = await api('/api/agent-chat/feed?limit=200');
      state.feed = Array.isArray(data.items) ? data.items : [];
      render();
    } catch (err) {
      if (err.status === 401) return;
      setStatus(err.message || '새로 고치지 못했어요.');
    }
  }

  function startPolling() {
    stopPolling();
    if (!state.token || state.preview) return;
    const interval = state.tab === 'room' ? POLL_ROOM_MS : POLL_DESK_MS;
    state.timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshFeed();
    }, interval);
  }

  function stopPolling() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = 0;
    }
  }

  /* ───────────────────────── 렌더 ───────────────────────── */

  function render() {
    if (state.tab === 'desk') renderDesk();
    else renderRoom();
  }

  function sortedFeed() {
    return [...state.feed].sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  }

  function setStatus(text) {
    const node = state.tab === 'desk' ? $('deskStatus') : $('roomStatus');
    if (node) node.textContent = text;
  }

  function emptyBlock(text) {
    return make('p', 'empty', text);
  }

  /* ── 탭 ①: 비서실 지시 ── */
  function renderDesk() {
    const thread = $('deskThread');
    const items = sortedFeed().filter((item) => !item.meeting_id);
    thread.textContent = '';

    if (!items.length) {
      thread.append(emptyBlock('아직 보낸 지시가 없어요.\n대상을 고르고 한 번만 물어보세요.'));
      setStatus('1회 질문을 보내면 답이 여기에 쌓여요.');
      return;
    }

    const pending = items.filter((item) => item.status === 'pending');
    items.slice().reverse().forEach((item) => {
      thread.append(deskCard(item));
    });

    setStatus(
      pending.length
        ? `⏳ 답변을 기다리는 중 ${pending.length}건 · ${POLL_DESK_MS / 1000}초마다 새로 확인해요`
        : `✅ 모두 답변받았어요 · ${POLL_DESK_MS / 1000}초마다 새로 확인해요`
    );

    /* 화면에 뜬 완료 항목은 즉시 ack */
    const needAck = items
      .filter((item) => item.status === 'done' && item.reply && !item.acked && !state.acked.has(item.id))
      .map((item) => item.id);
    if (needAck.length && !state.preview && state.token) {
      needAck.forEach((id) => state.acked.add(id));
      api('/api/muse-chat/ack', { method: 'POST', body: { ids: needAck } }).catch(() => {});
    }
  }

  function deskCard(item) {
    const card = make('div', 'desk-item');
    const top = make('div', 'desk-top');
    const who = item.meeting_id ? 'agent-room' : item.source;
    top.append(make('span', `chip ${speakerOf(who)}`, speakerName(who)));
    top.append(make('span', `chip ${item.status === 'done' ? 'done' : 'pending'}`, item.status === 'done' ? '답변 도착' : '대기 중'));
    top.append(make('span', 'desk-time', clock(item.created_at)));
    card.append(top);
    card.append(make('div', 'desk-q', item.message || ''));

    if (item.status === 'done' && item.reply) {
      const answer = make('div', `desk-a ${speakerOf(item.source)}`);
      answer.textContent = item.reply;
      card.append(answer);
    } else {
      card.append(make('div', 'desk-wait', `${speakerName(item.source)}가 답을 준비하고 있어요…`));
    }
    return card;
  }

  /* ── 탭 ②: 에이전트 채팅방 ── */
  function roomRows() {
    const rows = [];
    const items = sortedFeed();
    items.forEach((item, index) => {
      const parts = topicOf(item);
      const isMeeting = Boolean(item.meeting_id);
      const isRelay = isMeeting && Number(item.turn_index || 1) > 1;

      if (isRelay) {
        const badge = make(
          'div',
          'relay-badge',
          `🤝 회의 ${item.turn_index}/${item.max_turns} · ${speakerName(item.source)}에게 전달 중`
        );
        rows.push({ index, node: badge });
      } else {
        const text = parts ? parts.topic : item.message || '';
        rows.push({
          index,
          node: bubbleRow('me', text, clock(item.created_at), index, isMeeting ? { turn: item.turn_index, max: item.max_turns } : null),
        });
      }

      if (item.reply) {
        const who = speakerOf(item.source);
        rows.push({
          index,
          node: bubbleRow(who, item.reply, clock(item.replied_at), index, isMeeting ? { turn: item.turn_index, max: item.max_turns } : null),
        });
      } else if (index === items.length - 1) {
        const typing = make('div', 'typing', `${speakerName(item.source)}가 답을 쓰는 중…`);
        rows.push({ index, node: typing });
      }
    });
    return rows;
  }

  function bubbleRow(who, text, time, index, meeting) {
    const row = make('div', `row ${who === 'me' ? 'me' : 'left'}`);
    const col = make('div', 'msg-col');

    if (who !== 'me') {
      row.append(make('div', `avatar ${who}`, speakerEmoji(who === 'pickle' ? 'pickle' : 'agent-room')));
      const label = make('div', `name-label ${who}`, speakerName(who === 'pickle' ? 'pickle' : 'agent-room'));
      if (meeting) label.append(make('span', 'turn-chip', `${meeting.turn}/${meeting.max}`));
      col.append(label);
    } else {
      const label = make('div', 'name-label me', '나');
      if (meeting) label.append(make('span', 'turn-chip', `${meeting.turn}/${meeting.max}`));
      col.append(label);
    }

    col.append(make('div', `bubble ${who}`, text));
    if (time) col.append(make('div', 'meta', time));
    row.append(col);
    row.dataset.index = String(index);
    return row;
  }

  function renderRoom() {
    const thread = $('roomThread');
    const rows = roomRows();
    thread.textContent = '';

    if (!rows.length) {
      thread.append(emptyBlock('아직 대화가 없어요.\n💬 1회 질문으로 한 번 묻거나 🤝 자동 회의를 켜 보세요.'));
      setStatus('28초마다 새 대화를 확인해요.');
      return;
    }

    if (state.hideBefore > 0) {
      const hiddenItems = Math.min(state.hideBefore, state.feed.length);
      thread.append(make('div', 'collapsed-note', `앞선 ${hiddenItems}개 대화 접힘 · 되돌리기로 복원`));
    }
    rows
      .filter((row) => row.index >= state.hideBefore)
      .forEach((row) => thread.append(row.node));

    updateRoomStatus();
  }

  function updateRoomStatus() {
    const items = sortedFeed();
    if (!items.length) {
      setStatus('28초마다 새 대화를 확인해요.');
      return;
    }
    const last = items[items.length - 1];
    if (last.status === 'pending') {
      const isMeeting = Boolean(last.meeting_id);
      if (isMeeting) {
        const next = speakerName(last.source);
        setStatus(
          `🤝 회의 ${last.turn_index}/${last.max_turns} · ${roleFor(last.turn_index)} — ${next} 다음 답변을 기다려요`
        );
      } else {
        setStatus(`💬 ${speakerName(last.source)} 다음 답변을 기다려요`);
      }
      return;
    }
    setStatus(`✅ 최신 상태예요 · ${POLL_ROOM_MS / 1000}초마다 새로 확인해요`);
  }

  /* ───────────────────────── 보내기 ───────────────────────── */

  async function submitDesk(event) {
    event.preventDefault();
    if (state.sending) return;
    const input = $('deskInput');
    const message = input.value.trim();
    if (!message) return;
    state.sending = true;
    $('deskStatus').textContent = '보내는 중…';
    try {
      await sendInstruction(message, state.deskTarget === 'pickle' ? 'pickle' : 'web', 1);
      input.value = '';
      autoGrow(input);
      await refreshFeed();
    } catch (err) {
      if (err.status !== 401) setStatus(err.message || '보내지 못했어요.');
    } finally {
      state.sending = false;
    }
  }

  async function submitRoom(event) {
    event.preventDefault();
    if (state.sending) return;
    const input = $('roomInput');
    const message = input.value.trim();
    if (!message) return;
    state.sending = true;
    const meeting = state.mode === 'meeting';
    $('roomStatus').textContent = meeting ? `🤝 ${state.turns}턴 회의를 시작하는 중…` : '보내는 중…';
    try {
      if (meeting) await sendInstruction(message, 'web', state.turns);
      else await sendInstruction(message, state.roomTarget === 'pickle' ? 'pickle' : 'web', 1);
      input.value = '';
      autoGrow(input);
      await refreshFeed();
    } catch (err) {
      if (err.status !== 401) setStatus(err.message || '보내지 못했어요.');
    } finally {
      state.sending = false;
    }
  }

  async function sendInstruction(message, source, meetingTurns) {
    if (state.preview) {
      previewSend(message, source, meetingTurns);
      return;
    }
    await api('/api/muse-chat/send', {
      method: 'POST',
      body: { message, source, meeting_turns: meetingTurns },
    });
  }

  /* ───────────────────────── 프리뷰(디자인 확인용) ───────────────────────── */

  function previewSend(message, source, meetingTurns) {
    const now = new Date().toISOString();
    const id = `p${Date.now()}`;
    if (meetingTurns >= 2) {
      state.feed.push({
        id,
        message: `[자동 회의 1/${meetingTurns}] 주제: ${message}`,
        source: 'agent-room',
        status: 'done',
        reply: '기획 관점에서 세 갈래로 나눠 봤어요: ① 이번 주 안에 끝내는 최소 버전 ② 다음 주까지 확장 ③ 보류.',
        created_at: now,
        replied_at: now,
        acked: false,
        meeting_id: 'preview',
        topic: message,
        turn_index: 1,
        max_turns: meetingTurns,
        turns_left: meetingTurns - 1,
      });
      state.feed.push({
        id: `${id}b`,
        message: `[자동 회의 2/${meetingTurns}] 주제: ${message}\n\n직전 답변: "…"`,
        source: 'pickle',
        status: 'pending',
        reply: null,
        created_at: now,
        replied_at: null,
        acked: false,
        meeting_id: 'preview',
        topic: message,
        turn_index: 2,
        max_turns: meetingTurns,
        turns_left: meetingTurns - 2,
      });
    } else {
      state.feed.push({
        id,
        message,
        source,
        status: 'pending',
        reply: null,
        created_at: now,
        replied_at: null,
        acked: false,
        meeting_id: null,
        topic: null,
        turn_index: 1,
        max_turns: 1,
        turns_left: 0,
      });
    }
    render();
  }

  function loadPreviewFixtures() {
    const base = Date.now() - 1000 * 60 * 7;
    const at = (minutes) => new Date(base + minutes * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    state.feed = [
      {
        id: 'f1',
        message: '상하이 4인 여행 준비물 점검',
        source: 'web',
        status: 'done',
        reply: '여권 유효기간 6개월, 4인 좌석 지정, 위탁수하물 23kg 2개까지 확인했어요.',
        created_at: at(0),
        replied_at: at(1),
        acked: true,
        meeting_id: null,
        topic: null,
        turn_index: 1,
        max_turns: 1,
        turns_left: 0,
      },
      {
        id: 'f2',
        message: '[자동 회의 1/4] 주제: 12월 화담 매출 올리기',
        source: 'agent-room',
        status: 'done',
        reply: '기획: ① 연말 네일 패키지 ② 단골 리뷰 이벤트 ③ 오후 시간대 할인. 셋 중 둘만 골라도 충분해요.',
        created_at: at(2),
        replied_at: at(3),
        acked: false,
        meeting_id: 'm1',
        topic: '12월 화담 매출 올리기',
        turn_index: 1,
        max_turns: 4,
        turns_left: 3,
      },
      {
        id: 'f3',
        message: '[자동 회의 2/4] 주제: 12월 화담 매출 올리기\n\n직전 답변: "…"',
        source: 'pickle',
        status: 'done',
        reply: '실행 점검: 패키지 가격은 8만원, 리뷰 이벤트는 재료비 3천원 이하로 잡으면 마진이 남아요.',
        created_at: at(4),
        replied_at: at(5),
        acked: false,
        meeting_id: 'm1',
        topic: '12월 화담 매출 올리기',
        turn_index: 2,
        max_turns: 4,
        turns_left: 2,
      },
      {
        id: 'f4',
        message: '[자동 회의 3/4] 주제: 12월 화담 매출 올리기\n\n직전 답변: "…"',
        source: 'agent-room',
        status: 'pending',
        reply: null,
        created_at: at(6),
        replied_at: null,
        acked: false,
        meeting_id: 'm1',
        topic: '12월 화담 현황',
        turn_index: 3,
        max_turns: 4,
        turns_left: 1,
      },
    ];
  }

  /* ───────────────────────── UI 배선 ───────────────────────── */

  function autoGrow(node) {
    node.style.height = 'auto';
    node.style.height = `${Math.min(node.scrollHeight, 132)}px`;
  }

  function setSeg(container, selector, activeValue, key) {
    container.querySelectorAll(selector).forEach((btn) => {
      const isActive = btn.dataset[key] === activeValue;
      btn.classList.toggle('active', isActive);
    });
  }

  function syncModeUi() {
    setSeg($('modeSeg'), '[data-mode]', state.mode, 'mode');
    $('turnPills').hidden = state.mode !== 'meeting';
    setSeg($('turnPills'), '[data-turns]', String(state.turns), 'turns');
    setSeg($('roomTargetSeg'), '[data-target]', state.roomTarget, 'target');
    setSeg($('deskTargetSeg'), '[data-target]', state.deskTarget, 'target');
    $('roomTargetSeg').style.opacity = state.mode === 'meeting' ? '0.45' : '1';
    $('roomTargetSeg').title = state.mode === 'meeting' ? '자동 회의는 메타 뮤즈가 먼저 시작해요' : '';

    const input = $('roomInput');
    if (state.mode === 'meeting') {
      input.placeholder = `회의 주제를 적어 주세요 · ${state.turns}턴 자동 회의 (메타 뮤즈 → 피클 AI → … 마무리)`;
    } else {
      input.placeholder =
        state.roomTarget === 'pickle' ? '피클 AI에게 한 번 물어보세요' : '메타 뮤즈에게 한 번 물어보세요';
    }
    const deskInput = $('deskInput');
    deskInput.placeholder =
      state.deskTarget === 'pickle' ? '피클 AI에게 한 번 물어보세요' : '메타 뮤즈에게 한 번 물어보세요';
  }

  function wire() {
    document.querySelectorAll('.tab').forEach((btn) => {
      btn.addEventListener('click', () => setTab(btn.dataset.tab));
    });

    $('logoutBtn').addEventListener('click', () => logout('로그아웃했어요.'));

    $('deskTargetSeg').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-target]');
      if (!btn) return;
      state.deskTarget = btn.dataset.target;
      savePrefs();
      syncModeUi();
    });

    $('roomTargetSeg').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-target]');
      if (!btn) return;
      state.roomTarget = btn.dataset.target;
      savePrefs();
      syncModeUi();
    });

    $('modeSeg').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-mode]');
      if (!btn) return;
      state.mode = btn.dataset.mode;
      savePrefs();
      syncModeUi();
    });

    $('turnPills').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-turns]');
      if (!btn) return;
      state.turns = Number(btn.dataset.turns);
      savePrefs();
      syncModeUi();
    });

    $('collapseBtn').addEventListener('click', () => {
      const items = sortedFeed();
      state.hideBefore = Math.max(0, items.length - 2);
      $('undoBtn').hidden = state.hideBefore === 0;
      renderRoom();
    });

    $('undoBtn').addEventListener('click', () => {
      state.hideBefore = 0;
      $('undoBtn').hidden = true;
      renderRoom();
    });

    $('deskForm').addEventListener('submit', submitDesk);
    $('roomForm').addEventListener('submit', submitRoom);

    ['deskInput', 'roomInput'].forEach((id) => {
      const input = $(id);
      input.addEventListener('input', () => autoGrow(input));
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !isTouch() && !event.isComposing) {
          event.preventDefault();
          const form = input.form;
          if (!form) return;
          if (typeof form.requestSubmit === 'function') form.requestSubmit();
          else form.dispatchEvent(new Event('submit', { cancelable: true }));
        }
      });
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.token && !state.preview) refreshFeed();
    });
  }

  async function boot() {
    const params = new URLSearchParams(location.search);
    if (params.get('preview') === '1') state.preview = true;

    loadPrefs();
    wire();

    const requestedTab = params.get('tab');
    if (requestedTab === 'room' || requestedTab === 'desk') state.tab = requestedTab;
    syncModeUi();

    if (state.preview) {
      state.email = '미리보기';
      state.token = 'preview';
      loadPreviewFixtures();
      showApp();
      setTab(state.tab);
      return;
    }

    const session = readSession();
    if (session) {
      state.token = session.token;
      state.email = session.email || '';
      state.expiresAt = session.expiresAt || 0;
      showApp();
      setTab(state.tab);
      await refreshFeed({ initial: true });
      startPolling();
      /* 세션 확인(만료면 api가 401→로그아웃 처리) */
      api('/api/me').catch(() => {});
    } else {
      showGate('');
    }
    setupGoogle();
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
