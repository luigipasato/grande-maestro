// GRANDE MAESTRO — Online 3 Giocatori (Scacchiera Esagonale SVG)
// Colori: W (BIANCO), G (GRIGIO), B (NERO) — Ordine orario: W -> G -> B -> W
// Dame contraddistinte graficamente da una stella a sei punte rossa.

const PLAYERS = ['W', 'G', 'B'];
const PLAYER_NAMES = {
  W: 'BIANCO',
  G: 'GRIGIO',
  B: 'NERO'
};
// Bersaglio in senso orario
const TARGET_OF = {
  W: 'G',
  G: 'B',
  B: 'W'
};

const PIECE_PAWN = 'PAWN';
const PIECE_DAMA = 'DAMA';
const PIECE_KING = 'KING';

const MAX_ROUNDS = 90;
const HEX_RADIUS = 5; // Griglia esagonale assiale di raggio 5 (91 caselle)
const HEX_SIZE = 32;
const BOARD_CENTER_X = 360;
const BOARD_CENTER_Y = 345;

// Configurazione ICE/STUN per connettere giocatori anche sotto rete 4G/5G o router diversi
const PEER_CONFIG = {
  debug: 1,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:global.stun.twilio.com:3478' }
    ]
  }
};

// Stato condiviso della partita
let gameState = {
  pieces: {}, // key "q,r" -> { owner: 'W'|'G'|'B', type: 'PAWN'|'DAMA'|'KING' }
  turn: 'W',
  round: 1,
  seats: { W: null, G: null, B: null }, // { peerId, name }
  eliminated: { W: false, G: false, B: false },
  ranking: [],
  logs: [],
  gameOver: false,
  endReason: ''
};

// Stato locale client
let peer = null;
let isHost = false;
let roomCode = '';
let myPeerId = '';
let myName = '';
let mySeat = null; // 'W' | 'G' | 'B' | null
let hostConn = null;
let clientConns = [];

let selectedKey = null;
let legalMovesCache = [];
let pieceValidMoves = [];
let multiCaptureKey = null;

// Riferimenti DOM (allineati a index.html e style.css)
const lobbyScreen = document.getElementById('lobby-screen');
const gameScreen = document.getElementById('game-screen');
const headerRoomCode = document.getElementById('header-room-code');
const copyRoomBtn = document.getElementById('copy-room-btn');
const leaveRoomBtn = document.getElementById('leave-room-btn');

const playerNameInput = document.getElementById('player-name-input');
const hostColorSelect = document.getElementById('host-color-select');
const createRoomBtn = document.getElementById('create-room-btn');
const joinCodeInput = document.getElementById('join-code-input');
const joinRoomBtn = document.getElementById('join-room-btn');
const lobbyStatus = document.getElementById('lobby-status');
const lobbyError = document.getElementById('lobby-error');

const turnBanner = document.getElementById('turn-banner');
const hexBoardSvg = document.getElementById('hex-board');
const roundCounter = document.getElementById('round-counter');
const captureAlert = document.getElementById('capture-alert');
const statusMessage = document.getElementById('status-message');
const moveLogEl = document.getElementById('move-log');

const cancelSelectionBtn = document.getElementById('cancel-selection-btn');
const rematchBtn = document.getElementById('rematch-btn');
const gameoverModal = document.getElementById('gameover-modal');
const gameoverReason = document.getElementById('gameover-reason');
const gameoverRanking = document.getElementById('gameover-ranking');
const modalRematchBtn = document.getElementById('modal-rematch-btn');

// --- GEOMETRIA ESAGONALE ASSIALE (q, r) ---

const HEX_DIRS = [
  { dq: 1, dr: 0 },
  { dq: 1, dr: -1 },
  { dq: 0, dr: -1 },
  { dq: -1, dr: 0 },
  { dq: -1, dr: 1 },
  { dq: 0, dr: 1 }
];

const ALL_CELLS = [];
const CELL_SET = new Set();

(function buildHexGrid() {
  for (let q = -HEX_RADIUS; q <= HEX_RADIUS; q++) {
    const r1 = Math.max(-HEX_RADIUS, -q - HEX_RADIUS);
    const r2 = Math.min(HEX_RADIUS, -q + HEX_RADIUS);
    for (let r = r1; r <= r2; r++) {
      const key = `${q},${r}`;
      ALL_CELLS.push({ q, r, key });
      CELL_SET.add(key);
    }
  }
})();

function parseKey(key) {
  const [q, r] = key.split(',').map(Number);
  return { q, r };
}

function toKey(q, r) {
  return `${q},${r}`;
}

function hexToPixel(q, r) {
  const x = BOARD_CENTER_X + HEX_SIZE * (Math.sqrt(3) * q + (Math.sqrt(3) / 2) * r);
  const y = BOARD_CENTER_Y + HEX_SIZE * ((3 / 2) * r);
  return { x, y };
}

function hexPolygonPoints(cx, cy, size) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    const px = cx + size * Math.cos(angle);
    const py = cy + size * Math.sin(angle);
    pts.push(`${px.toFixed(1)},${py.toFixed(1)}`);
  }
  return pts.join(' ');
}

function cellColorIndex(q, r) {
  // 3 colori armonici per la scacchiera esagonale
  return (((q - r) % 3) + 3) % 3;
}

// --- INIZIALIZZAZIONE E EVENTI ---

window.addEventListener('DOMContentLoaded', () => {
  const savedName = localStorage.getItem('gm_hex_name');
  if (savedName && playerNameInput) playerNameInput.value = savedName;

  const savedRoom = localStorage.getItem('gm_hex_room');
  if (savedRoom && joinCodeInput) joinCodeInput.value = savedRoom;

  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get('room');
  if (urlRoom && joinCodeInput) {
    const clean = urlRoom.trim().toUpperCase().slice(0, 5);
    joinCodeInput.value = clean;
    setLobbyStatus(`Codice stanza ${clean} caricato dal link. Inserisci il tuo nome e clicca "Entra nella Stanza".`);
  }

  bindEvents();
});

function bindEvents() {
  createRoomBtn.addEventListener('click', () => {
    hideLobbyError();
    myName = getPlayerName();
    const chosenSeat = hostColorSelect.value || 'W';
    const code = generateRoomCode(5);
    createHostRoom(code, chosenSeat);
  });

  joinRoomBtn.addEventListener('click', () => {
    hideLobbyError();
    const code = (joinCodeInput.value || '').trim().toUpperCase();
    if (code.length < 4) {
      showLobbyError('Inserisci un codice stanza valido a 5 caratteri (es. K7M2P).');
      return;
    }
    myName = getPlayerName();
    joinClientRoom(code);
  });

  copyRoomBtn.addEventListener('click', () => {
    if (!roomCode) return;
    const shareUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(roomCode)}`;
    navigator.clipboard.writeText(shareUrl).then(() => {
      statusMessage.textContent = `Link stanza copiato! Invialo ai tuoi amici: ${shareUrl}`;
    }).catch(() => {
      statusMessage.textContent = `Codice stanza: ${roomCode}`;
    });
  });

  leaveRoomBtn.addEventListener('click', () => {
    leaveRoom();
  });

  document.querySelectorAll('.btn-seat').forEach(btn => {
    btn.addEventListener('click', () => {
      const seat = btn.dataset.seat;
      requestSeatChange(seat);
    });
  });

  cancelSelectionBtn.addEventListener('click', () => {
    if (multiCaptureKey) return;
    selectedKey = null;
    pieceValidMoves = [];
    renderAll();
  });

  rematchBtn.addEventListener('click', () => {
    requestRematch();
  });

  modalRematchBtn.addEventListener('click', () => {
    gameoverModal.classList.add('hidden');
    requestRematch();
  });
}

function getPlayerName() {
  const val = (playerNameInput.value || '').trim();
  const finalName = val || `Giocatore_${Math.floor(100 + Math.random() * 899)}`;
  localStorage.setItem('gm_hex_name', finalName);
  return finalName;
}

function generateRoomCode(len = 5) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let res = '';
  for (let i = 0; i < len; i++) {
    res += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return res;
}

function setLobbyStatus(msg) {
  if (lobbyStatus) lobbyStatus.textContent = msg;
}

function showLobbyError(msg) {
  if (!lobbyError) return;
  lobbyError.textContent = msg;
  lobbyError.classList.remove('hidden');
}

function hideLobbyError() {
  if (!lobbyError) return;
  lobbyError.textContent = '';
  lobbyError.classList.add('hidden');
}

// --- RETE PEERJS (HOST & CLIENT) ---

function destroyNetwork() {
  if (hostConn) {
    try { hostConn.close(); } catch (_) {}
    hostConn = null;
  }
  clientConns.forEach(c => {
    try { c.close(); } catch (_) {}
  });
  clientConns = [];
  if (peer) {
    try { peer.destroy(); } catch (_) {}
    peer = null;
  }
}

function createHostRoom(code, chosenSeat) {
  destroyNetwork();
  if (typeof Peer === 'undefined') {
    showLobbyError('Libreria PeerJS non caricata. Verifica la connessione Internet.');
    return;
  }

  isHost = true;
  roomCode = code;
  localStorage.setItem('gm_hex_room', code);
  createRoomBtn.disabled = true;
  joinRoomBtn.disabled = true;
  setLobbyStatus(`Creazione stanza ${code} in corso...`);

  peer = new Peer(`GMHEX-${code}`, PEER_CONFIG);

  peer.on('open', (id) => {
    myPeerId = id;
    createRoomBtn.disabled = false;
    joinRoomBtn.disabled = false;

    resetMatchState();
    gameState.seats[chosenSeat] = { peerId: myPeerId, name: myName };
    mySeat = chosenSeat;
    pushLog(`${myName} ha creato la stanza (${PLAYER_NAMES[chosenSeat]}).`);

    switchToGameScreen();
    renderAll();
  });

  peer.on('connection', (conn) => {
    clientConns.push(conn);

    conn.on('open', () => {
      conn.send({ type: 'STATE_SYNC', state: gameState });
    });

    conn.on('data', (payload) => {
      handleClientPacket(conn, payload);
    });

    conn.on('close', () => {
      clientConns = clientConns.filter(c => c !== conn);
      let changed = false;
      for (const s of PLAYERS) {
        if (gameState.seats[s] && gameState.seats[s].peerId === conn.peer) {
          pushLog(`${gameState.seats[s].name} (${PLAYER_NAMES[s]}) ha lasciato il tavolo.`);
          gameState.seats[s] = null;
          changed = true;
        }
      }
      if (changed) {
        broadcastGameState();
        renderAll();
      }
    });
  });

  peer.on('error', (err) => {
    createRoomBtn.disabled = false;
    joinRoomBtn.disabled = false;
    if (err.type === 'unavailable-id') {
      showLobbyError(`Il codice ${code} è già in uso. Riprova a creare una nuova stanza.`);
    } else {
      showLobbyError(`Errore di rete (${err.type}). Riprova tra qualche secondo.`);
    }
  });
}

function joinClientRoom(code) {
  destroyNetwork();
  if (typeof Peer === 'undefined') {
    showLobbyError('Libreria PeerJS non caricata. Verifica la connessione Internet.');
    return;
  }

  isHost = false;
  roomCode = code;
  localStorage.setItem('gm_hex_room', code);
  createRoomBtn.disabled = true;
  joinRoomBtn.disabled = true;
  setLobbyStatus(`Connessione alla stanza ${code} in corso...`);

  peer = new Peer(PEER_CONFIG);

  const connectTimeout = setTimeout(() => {
    if (!hostConn || !hostConn.open) {
      createRoomBtn.disabled = false;
      joinRoomBtn.disabled = false;
      showLobbyError(`Impossibile raggiungere la stanza ${code}. Controlla che il codice sia esatto e che chi ha creato la stanza abbia la pagina aperta.`);
    }
  }, 12000);

  peer.on('open', (id) => {
    myPeerId = id;
    hostConn = peer.connect(`GMHEX-${code}`, { reliable: true });

    hostConn.on('open', () => {
      clearTimeout(connectTimeout);
      createRoomBtn.disabled = false;
      joinRoomBtn.disabled = false;
      mySeat = null;
      switchToGameScreen();
      hostConn.send({ type: 'AUTO_JOIN_SEAT', peerId: myPeerId, name: myName });
    });

    hostConn.on('data', (payload) => {
      if (!payload || typeof payload !== 'object') return;
      if (payload.type === 'STATE_SYNC') {
        gameState = payload.state;
        syncLocalSeat();
        renderAll();
      }
    });

    hostConn.on('close', () => {
      statusMessage.textContent = 'Connessione con la stanza interrotta.';
    });

    hostConn.on('error', (err) => {
      clearTimeout(connectTimeout);
      createRoomBtn.disabled = false;
      joinRoomBtn.disabled = false;
      showLobbyError(`Errore connessione verso ${code}: ${err}`);
    });
  });

  peer.on('error', (err) => {
    clearTimeout(connectTimeout);
    createRoomBtn.disabled = false;
    joinRoomBtn.disabled = false;
    showLobbyError(`Errore PeerJS (${err.type}). Verifica il codice stanza e riprova.`);
  });
}

function handleClientPacket(conn, payload) {
  if (!isHost || !payload || typeof payload !== 'object') return;

  if (payload.type === 'AUTO_JOIN_SEAT') {
    const freeSeat = PLAYERS.find(s => !gameState.seats[s]);
    if (freeSeat) {
      gameState.seats[freeSeat] = { peerId: payload.peerId, name: payload.name };
      pushLog(`${payload.name} si è seduto al posto ${PLAYER_NAMES[freeSeat]}.`);
    } else {
      pushLog(`${payload.name} è entrato come spettatore.`);
    }
    broadcastGameState();
    renderAll();
  } else if (payload.type === 'SIT_SEAT') {
    const targetSeat = payload.seat;
    if (PLAYERS.includes(targetSeat) && !gameState.seats[targetSeat]) {
      for (const s of PLAYERS) {
        if (gameState.seats[s] && gameState.seats[s].peerId === payload.peerId) {
          gameState.seats[s] = null;
        }
      }
      gameState.seats[targetSeat] = { peerId: payload.peerId, name: payload.name };
      pushLog(`${payload.name} si è seduto al posto ${PLAYER_NAMES[targetSeat]}.`);
      broadcastGameState();
      renderAll();
    }
  } else if (payload.type === 'SUBMIT_MOVE') {
    const currentSeat = gameState.seats[gameState.turn];
    if (currentSeat && currentSeat.peerId === payload.peerId) {
      processMoveOnHost(payload.move);
    }
  } else if (payload.type === 'REMATCH') {
    const preservedSeats = { ...gameState.seats };
    resetMatchState();
    gameState.seats = preservedSeats;
    pushLog('Nuova partita (rivincita) iniziata!');
    broadcastGameState();
    renderAll();
  }
}

function broadcastGameState() {
  if (!isHost) return;
  clientConns.forEach(c => {
    if (c.open) {
      c.send({ type: 'STATE_SYNC', state: gameState });
    }
  });
}

function syncLocalSeat() {
  mySeat = null;
  for (const s of PLAYERS) {
    if (gameState.seats[s] && gameState.seats[s].peerId === myPeerId) {
      mySeat = s;
      break;
    }
  }
}

function requestSeatChange(seat) {
  if (isHost) {
    if (!gameState.seats[seat]) {
      for (const s of PLAYERS) {
        if (gameState.seats[s] && gameState.seats[s].peerId === myPeerId) {
          gameState.seats[s] = null;
        }
      }
      gameState.seats[seat] = { peerId: myPeerId, name: myName };
      mySeat = seat;
      pushLog(`${myName} si è seduto al posto ${PLAYER_NAMES[seat]}.`);
      broadcastGameState();
      renderAll();
    }
  } else if (hostConn && hostConn.open) {
    hostConn.send({ type: 'SIT_SEAT', seat, peerId: myPeerId, name: myName });
  }
}

function requestRematch() {
  if (isHost) {
    const preservedSeats = { ...gameState.seats };
    resetMatchState();
    gameState.seats = preservedSeats;
    pushLog('Nuova partita (rivincita) iniziata!');
    broadcastGameState();
    renderAll();
  } else if (hostConn && hostConn.open) {
    hostConn.send({ type: 'REMATCH' });
  }
}

function switchToGameScreen() {
  lobbyScreen.classList.add('hidden');
  gameScreen.classList.remove('hidden');
  headerRoomCode.textContent = roomCode;
  copyRoomBtn.disabled = false;
  leaveRoomBtn.classList.remove('hidden');

  const newUrl = `${window.location.pathname}?room=${encodeURIComponent(roomCode)}`;
  window.history.replaceState({}, '', newUrl);
}

function leaveRoom() {
  destroyNetwork();
  roomCode = '';
  mySeat = null;
  selectedKey = null;
  pieceValidMoves = [];
  multiCaptureKey = null;
  gameoverModal.classList.add('hidden');

  gameScreen.classList.add('hidden');
  lobbyScreen.classList.remove('hidden');
  headerRoomCode.textContent = '----';
  copyRoomBtn.disabled = true;
  leaveRoomBtn.classList.add('hidden');
  window.history.replaceState({}, '', window.location.pathname);
  setLobbyStatus('Sei uscito dalla stanza.');
}

// --- POSIZIONAMENTO INIZIALE DEI 3 SCHIERAMENTI ---

function resetMatchState() {
  const pieces = {};

  // Schieramento BIANCO (W) - settore sud (r >= 3)
  for (const cell of ALL_CELLS) {
    const { q, r, key } = cell;
    // BIANCO (sud: r >= 3)
    if (r >= 3) {
      const isKing = (q === -2 && r === 5);
      pieces[key] = { owner: 'W', type: isKing ? PIECE_KING : PIECE_PAWN };
    }
    // GRIGIO (nord-ovest: q <= -3)
    else if (q <= -3) {
      const isKing = (q === -5 && r === 2);
      pieces[key] = { owner: 'G', type: isKing ? PIECE_KING : PIECE_PAWN };
    }
    // NERO (nord-est: q + r <= -3 && q >= 0 && r <= -1) -> vertice (5, -5) e adiacenti
    else if (q - r >= 6 || (q >= 3 && r <= -2)) {
      // Settore nord-est simmetrico: s = -q - r <= -3
    }
  }

  // Costruzione simmetrica esatta dei 3 settori ai vertici dell'esagono:
  // Vertice Sud (W): r >= 3 (15 caselle) -> Re in (-3, 5) o (-2, 5)
  // Vertice Nord-Ovest (G): q <= -3 (15 caselle) -> Re in (-5, 3)
  // Vertice Nord-Est (B): s = -q - r <= -3  <=> q + r >= 3 (15 caselle) -> Re in (5, -2)
  const cleanPieces = {};
  for (const cell of ALL_CELLS) {
    const { q, r, key } = cell;
    const s = -q - r;

    if (r >= 3) {
      const isKing = (q === -3 && r === 5);
      cleanPieces[key] = { owner: 'W', type: isKing ? PIECE_KING : PIECE_PAWN };
    } else if (q <= -3) {
      const isKing = (q === -5 && r === 3);
      cleanPieces[key] = { owner: 'G', type: isKing ? PIECE_KING : PIECE_PAWN };
    } else if (s <= -3) {
      const isKing = (q === 5 && r === -2);
      cleanPieces[key] = { owner: 'B', type: isKing ? PIECE_KING : PIECE_PAWN };
    }
  }

  gameState = {
    pieces: cleanPieces,
    turn: 'W',
    round: 1,
    seats: { W: null, G: null, B: null },
    eliminated: { W: false, G: false, B: false },
    ranking: [],
    logs: [],
    gameOver: false,
    endReason: ''
  };

  selectedKey = null;
  pieceValidMoves = [];
  multiCaptureKey = null;
}

function pushLog(msg) {
  gameState.logs.unshift(msg);
  if (gameState.logs.length > 50) gameState.logs.pop();
}

// --- REGOLE DI MOVIMENTO E CATTURA (BERSAGLIO IN SENSO ORARIO) ---

function computeLegalMoves(owner) {
  if (gameState.gameOver || gameState.eliminated[owner]) return [];
  const targetOwner = TARGET_OF[owner];

  let captures = [];
  let quiets = [];

  for (const [key, piece] of Object.entries(gameState.pieces)) {
    if (piece.owner !== owner) continue;
    const pCaps = getCapturesForPiece(key, piece, targetOwner);
    if (pCaps.length > 0) {
      captures.push(...pCaps);
    } else if (captures.length === 0) {
      quiets.push(...getQuietMovesForPiece(key, piece));
    }
  }

  return captures.length > 0 ? captures : quiets;
}

function getForwardDirs(owner) {
  // Direzioni di avanzamento per le pedine semplici verso i settori avversari
  if (owner === 'W') return [{ dq: 0, dr: -1 }, { dq: 1, dr: -1 }, { dq: -1, dr: 0 }];
  if (owner === 'G') return [{ dq: 1, dr: 0 }, { dq: 1, dr: -1 }, { dq: 0, dr: 1 }];
  return [{ dq: -1, dr: 1 }, { dq: -1, dr: 0 }, { dq: 0, dr: 1 }]; // B
}

function isPromotionHex(owner, q, r) {
  const s = -q - r;
  if (owner === 'W') return r === -HEX_RADIUS || s === -HEX_RADIUS;
  if (owner === 'G') return q === HEX_RADIUS || s === -HEX_RADIUS;
  if (owner === 'B') return q === -HEX_RADIUS || r === HEX_RADIUS;
  return false;
}

function getQuietMovesForPiece(fromKey, piece) {
  const { q, r } = parseKey(fromKey);
  const moves = [];

  if (piece.type === PIECE_PAWN) {
    for (const d of getForwardDirs(piece.owner)) {
      const nq = q + d.dq;
      const nr = r + d.dr;
      const nKey = toKey(nq, nr);
      if (CELL_SET.has(nKey) && !gameState.pieces[nKey]) {
        moves.push({ from: fromKey, to: nKey, capture: null });
      }
    }
  } else if (piece.type === PIECE_KING) {
    for (const d of HEX_DIRS) {
      const nq = q + d.dq;
      const nr = r + d.dr;
      const nKey = toKey(nq, nr);
      if (CELL_SET.has(nKey) && !gameState.pieces[nKey]) {
        moves.push({ from: fromKey, to: nKey, capture: null });
      }
    }
  } else if (piece.type === PIECE_DAMA) {
    for (const d of HEX_DIRS) {
      let nq = q + d.dq;
      let nr = r + d.dr;
      while (CELL_SET.has(toKey(nq, nr)) && !gameState.pieces[toKey(nq, nr)]) {
        moves.push({ from: fromKey, to: toKey(nq, nr), capture: null });
        nq += d.dq;
        nr += d.dr;
      }
    }
  }

  return moves;
}

function getCapturesForPiece(fromKey, piece, targetOwner) {
  const { q, r } = parseKey(fromKey);
  const captures = [];

  if (piece.type === PIECE_PAWN || piece.type === PIECE_KING) {
    for (const d of HEX_DIRS) {
      const mq = q + d.dq;
      const mr = r + d.dr;
      const lq = q + 2 * d.dq;
      const lr = r + 2 * d.dr;
      const mKey = toKey(mq, mr);
      const lKey = toKey(lq, lr);

      if (CELL_SET.has(lKey) && !gameState.pieces[lKey]) {
        const victim = gameState.pieces[mKey];
        if (victim && victim.owner === targetOwner) {
          // Una pedina semplice può catturare solo altre pedine semplici
          if (piece.type === PIECE_PAWN && victim.type !== PIECE_PAWN) continue;
          captures.push({ from: fromKey, to: lKey, capture: mKey });
        }
      }
    }
  } else if (piece.type === PIECE_DAMA) {
    for (const d of HEX_DIRS) {
      let nq = q + d.dq;
      let nr = r + d.dr;
      let enemyKey = null;

      while (CELL_SET.has(toKey(nq, nr))) {
        const curKey = toKey(nq, nr);
        const occupant = gameState.pieces[curKey];
        if (!occupant) {
          if (enemyKey) {
            captures.push({ from: fromKey, to: curKey, capture: enemyKey });
          }
        } else if (occupant.owner === targetOwner && !enemyKey) {
          enemyKey = curKey;
        } else {
          break;
        }
        nq += d.dq;
        nr += d.dr;
      }
    }
  }

  return captures;
}

function processMoveOnHost(move) {
  const piece = gameState.pieces[move.from];
  if (!piece || piece.owner !== gameState.turn) return;

  delete gameState.pieces[move.from];
  gameState.pieces[move.to] = piece;

  let captureLabel = '';
  if (move.capture) {
    const victim = gameState.pieces[move.capture];
    delete gameState.pieces[move.capture];
    if (victim) {
      const vType = victim.type === PIECE_KING ? 'RE' : victim.type === PIECE_DAMA ? 'Dama' : 'pedina';
      captureLabel = ` x ${vType} ${PLAYER_NAMES[victim.owner]}`;
    }
  }

  let promoted = false;
  const dest = parseKey(move.to);
  if (piece.type === PIECE_PAWN && isPromotionHex(piece.owner, dest.q, dest.r)) {
    piece.type = PIECE_DAMA;
    promoted = true;
  }

  pushLog(`${PLAYER_NAMES[piece.owner]}: [${move.from}] → [${move.to}]${captureLabel}${promoted ? ' ★ DAMA' : ''}`);

  // Verifica cattura multipla
  if (move.capture && !promoted) {
    const furtherCaps = getCapturesForPiece(move.to, piece, TARGET_OF[piece.owner]);
    if (furtherCaps.length > 0) {
      multiCaptureKey = move.to;
      broadcastGameState();
      renderAll();
      return;
    }
  }

  multiCaptureKey = null;
  advanceTurnAndCheckEnd();
  broadcastGameState();
  renderAll();
}

function advanceTurnAndCheckEnd() {
  // Controllo eliminazione Re
  for (const p of PLAYERS) {
    if (!gameState.eliminated[p] && !hasKingOnBoard(p)) {
      gameState.eliminated[p] = true;
      gameState.ranking.unshift(p);
      pushLog(`Il Re ${PLAYER_NAMES[p]} è stato catturato! ${PLAYER_NAMES[p]} eliminato.`);
      for (const [k, piece] of Object.entries(gameState.pieces)) {
        if (piece.owner === p) {
          delete gameState.pieces[k];
        }
      }
    }
  }

  const survivors = PLAYERS.filter(p => !gameState.eliminated[p]);
  if (survivors.length === 1) {
    const winner = survivors[0];
    gameState.ranking.unshift(winner);
    gameState.gameOver = true;
    const wName = gameState.seats[winner] ? gameState.seats[winner].name : PLAYER_NAMES[winner];
    gameState.endReason = `Vince ${PLAYER_NAMES[winner]} (${wName})!`;
    pushLog(`PARTITA TERMINATA: ${gameState.endReason}`);
    return;
  }

  // Prossimo turno in ordine orario
  const curIdx = PLAYERS.indexOf(gameState.turn);
  for (let i = 1; i <= 3; i++) {
    const candidate = PLAYERS[(curIdx + i) % 3];
    if (!gameState.eliminated[candidate]) {
      if (candidate === 'W') gameState.round += 1;
      gameState.turn = candidate;
      break;
    }
  }

  if (gameState.round > MAX_ROUNDS) {
    gameState.gameOver = true;
    gameState.endReason = 'Raggiunto il limite di 90 round: Partita Patta!';
    pushLog(gameState.endReason);
    return;
  }

  const nextLegal = computeLegalMoves(gameState.turn);
  if (nextLegal.length === 0) {
    gameState.gameOver = true;
    gameState.endReason = `${PLAYER_NAMES[gameState.turn]} non ha più mosse legali disponibili.`;
    pushLog(gameState.endReason);
  }
}

function hasKingOnBoard(owner) {
  return Object.values(gameState.pieces).some(p => p.owner === owner && p.type === PIECE_KING);
}

// --- CLICK SULLE CASELLE ESAGONALI ---

function handleHexClick(key) {
  if (gameState.gameOver) return;
  if (!mySeat || mySeat !== gameState.turn) {
    statusMessage.textContent = `Attendi il turno di ${PLAYER_NAMES[gameState.turn]}.`;
    return;
  }

  const chosenMove = pieceValidMoves.find(m => m.to === key);
  if (chosenMove) {
    selectedKey = null;
    pieceValidMoves = [];
    if (isHost) {
      processMoveOnHost(chosenMove);
    } else if (hostConn && hostConn.open) {
      hostConn.send({ type: 'SUBMIT_MOVE', peerId: myPeerId, move: chosenMove });
    }
    return;
  }

  const piece = gameState.pieces[key];
  if (!piece || piece.owner !== mySeat) {
    if (!multiCaptureKey) {
      selectedKey = null;
      pieceValidMoves = [];
      renderAll();
    }
    return;
  }

  if (multiCaptureKey && multiCaptureKey !== key) return;

  selectedKey = key;
  pieceValidMoves = legalMovesCache.filter(m => m.from === key);
  renderAll();
}

// --- RENDERING COMPLETO (INCLUSA STELLA A SEI PUNTE ROSSA SULLE DAME) ---

function renderAll() {
  legalMovesCache = computeLegalMoves(gameState.turn);
  renderSlots();
  renderHexBoard();
  renderMoveLog();
  updateStatusAndModal();
}

function renderSlots() {
  for (const p of PLAYERS) {
    const slotEl = document.getElementById(`slot-${p}`);
    const nameEl = document.getElementById(`name-${p}`);
    const sitBtn = slotEl ? slotEl.querySelector('.btn-seat') : null;

    if (slotEl) {
      slotEl.classList.toggle('active-turn', gameState.turn === p && !gameState.gameOver);
    }

    const seatData = gameState.seats[p];
    if (nameEl) {
      if (gameState.eliminated[p]) {
        nameEl.textContent = 'ELIMINATO';
        nameEl.style.color = '#dc2626';
      } else if (seatData) {
        nameEl.textContent = seatData.peerId === myPeerId ? `${seatData.name} (Tu)` : seatData.name;
        nameEl.style.color = '#16a34a';
      } else {
        nameEl.textContent = 'Posto libero...';
        nameEl.style.color = '#475569';
      }
    }

    if (sitBtn) {
      sitBtn.classList.toggle('hidden', Boolean(seatData) || gameState.eliminated[p]);
    }
  }
}

function renderHexBoard() {
  if (!hexBoardSvg) return;
  hexBoardSvg.innerHTML = '';

  const svgNS = 'http://www.w3.org/2000/svg';
  const cellPalette = ['#f8fafc', '#cbd5e1', '#94a3b8'];

  // 1. Disegna gli esagoni del tavoliere
  for (const cell of ALL_CELLS) {
    const { q, r, key } = cell;
    const { x, y } = hexToPixel(q, r);
    const poly = document.createElementNS(svgNS, 'polygon');
    poly.setAttribute('points', hexPolygonPoints(x, y, HEX_SIZE - 1));

    let fill = cellPalette[cellColorIndex(q, r)];
    let stroke = '#475569';
    let strokeWidth = '1.5';

    if (selectedKey === key) {
      fill = '#fde047';
      stroke = '#ca8a04';
      strokeWidth = '3';
    }

    const validMove = pieceValidMoves.find(m => m.to === key);
    if (validMove) {
      fill = validMove.capture ? '#fecaca' : '#bbf7d0';
      stroke = validMove.capture ? '#dc2626' : '#16a34a';
      strokeWidth = '3';
    }

    poly.setAttribute('fill', fill);
    poly.setAttribute('stroke', stroke);
    poly.setAttribute('stroke-width', strokeWidth);
    poly.style.cursor = 'pointer';
    poly.addEventListener('click', () => handleHexClick(key));
    hexBoardSvg.appendChild(poly);

    // Pallino indicatore mossa valida
    if (validMove) {
      const dot = document.createElementNS(svgNS, 'circle');
      dot.setAttribute('cx', x);
      dot.setAttribute('cy', y);
      dot.setAttribute('r', validMove.capture ? '8' : '6');
      dot.setAttribute('fill', validMove.capture ? '#dc2626' : '#16a34a');
      dot.style.pointerEvents = 'none';
      hexBoardSvg.appendChild(dot);
    }
  }

  // 2. Disegna i pezzi (Pedina, Dama con stella a sei punte rossa, Re con corona dorata)
  for (const [key, piece] of Object.entries(gameState.pieces)) {
    const { q, r } = parseKey(key);
    const { x, y } = hexToPixel(q, r);

    const g = document.createElementNS(svgNS, 'g');
    g.style.cursor = 'pointer';
    g.addEventListener('click', () => handleHexClick(key));

    // Evidenziazione pezzi movibili nel turno corrente
    const canMoveThis = mySeat === gameState.turn && piece.owner === mySeat && legalMovesCache.some(m => m.from === key);
    if (canMoveThis) {
      const halo = document.createElementNS(svgNS, 'circle');
      halo.setAttribute('cx', x);
      halo.setAttribute('cy', y);
      halo.setAttribute('r', '23');
      halo.setAttribute('fill', 'none');
      halo.setAttribute('stroke', '#16a34a');
      halo.setAttribute('stroke-width', '2.5');
      halo.setAttribute('stroke-dasharray', '4 2');
      g.appendChild(halo);
    }

    // Disco base della pedina
    const disc = document.createElementNS(svgNS, 'circle');
    disc.setAttribute('cx', x);
    disc.setAttribute('cy', y);
    disc.setAttribute('r', '19');

    if (piece.owner === 'W') {
      disc.setAttribute('fill', '#ffffff');
      disc.setAttribute('stroke', '#0f172a');
    } else if (piece.owner === 'G') {
      disc.setAttribute('fill', '#64748b');
      disc.setAttribute('stroke', '#0f172a');
    } else {
      disc.setAttribute('fill', '#1e293b');
      disc.setAttribute('stroke', '#000000');
    }
    disc.setAttribute('stroke-width', '2.5');
    g.appendChild(disc);

    // Simbolo distintivo per DAMA: STELLA A SEI PUNTE ROSSA
    if (piece.type === PIECE_DAMA) {
      const star = document.createElementNS(svgNS, 'polygon');
      star.setAttribute('points', buildSixPointStarPoints(x, y, 13, 6.2));
      star.setAttribute('fill', '#D90429');
      star.setAttribute('stroke', '#7A0016');
      star.setAttribute('stroke-width', '1.2');
      star.setAttribute('stroke-linejoin', 'round');
      g.appendChild(star);
    }
    // Simbolo distintivo per RE: CORONA DORATA
    else if (piece.type === PIECE_KING) {
      const crown = document.createElementNS(svgNS, 'path');
      crown.setAttribute(
        'd',
        `M ${x - 10} ${y + 7} L ${x - 10} ${y - 4} L ${x - 4} ${y + 1} L ${x} ${y - 8} L ${x + 4} ${y + 1} L ${x + 10} ${y - 4} L ${x + 10} ${y + 7} Z`
      );
      crown.setAttribute('fill', '#facc15');
      crown.setAttribute('stroke', '#854d0e');
      crown.setAttribute('stroke-width', '1.3');
      crown.setAttribute('stroke-linejoin', 'round');
      g.appendChild(crown);
    }

    hexBoardSvg.appendChild(g);
  }
}

// Calcola i 12 vertici di una stella a 6 punte centrata in (cx, cy)
function buildSixPointStarPoints(cx, cy, outerR, innerR) {
  const pts = [];
  for (let i = 0; i < 12; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (Math.PI / 6) * i - Math.PI / 2;
    const px = cx + r * Math.cos(angle);
    const py = cy + r * Math.sin(angle);
    pts.push(`${px.toFixed(1)},${py.toFixed(1)}`);
  }
  return pts.join(' ');
}

function renderMoveLog() {
  if (!moveLogEl) return;
  moveLogEl.innerHTML = '';
  gameState.logs.forEach(entry => {
    const div = document.createElement('div');
    div.className = 'log-entry';
    div.textContent = entry;
    moveLogEl.appendChild(div);
  });
}

function updateStatusAndModal() {
  if (roundCounter) {
    roundCounter.textContent = `Round: ${gameState.round} / ${MAX_ROUNDS}`;
  }

  const mustCapture = legalMovesCache.some(m => m.capture !== null);
  if (captureAlert) {
    captureAlert.classList.toggle('hidden', !mustCapture || gameState.gameOver);
  }

  if (turnBanner) {
    const activeSeat = gameState.seats[gameState.turn];
    const activeLabel = activeSeat ? `${PLAYER_NAMES[gameState.turn]} (${activeSeat.name})` : PLAYER_NAMES[gameState.turn];
    turnBanner.textContent = `Turno: ${activeLabel} — Bersaglio: ${PLAYER_NAMES[TARGET_OF[gameState.turn]]}`;
    turnBanner.classList.toggle('my-turn', Boolean(mySeat && mySeat === gameState.turn && !gameState.gameOver));
  }

  if (gameState.gameOver) {
    statusMessage.textContent = gameState.endReason;
    if (gameoverModal && gameoverReason && gameoverRanking) {
      gameoverReason.textContent = gameState.endReason;
      gameoverRanking.innerHTML = gameState.ranking
        .map((p, idx) => `${idx + 1}° Posto: ${PLAYER_NAMES[p]} (${gameState.seats[p] ? gameState.seats[p].name : '---'})`)
        .join('<br>');
      gameoverModal.classList.remove('hidden');
    }
    return;
  }

  if (mySeat && mySeat === gameState.turn) {
    statusMessage.textContent = mustCapture
      ? `È il tuo turno (${PLAYER_NAMES[mySeat]}): PRESA OBBLIGATORIA su ${PLAYER_NAMES[TARGET_OF[mySeat]]}!`
      : `È il tuo turno (${PLAYER_NAMES[mySeat]}). Clicca su un tuo pezzo evidenziato.`;
  } else {
    statusMessage.textContent = `In attesa della mossa di ${PLAYER_NAMES[gameState.turn]}...`;
  }
}
