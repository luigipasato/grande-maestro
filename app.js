// GRANDE MAESTRO — Online 3 Giocatori con Firebase Realtime Database (grande-maestro-online)
// Server europeo configurato: https://grande-maestro-online-default-rtdb.europe-west1.firebasedatabase.app
// Partite persistenti non cancellabili/resettabili, posti liberabili ("Alzati" / "Siediti")
// e Dame contraddistinte graficamente da una stella a sei punte rossa.

const firebaseConfig = {
  projectId: "grande-maestro-online",
  databaseURL: "https://grande-maestro-online-default-rtdb.europe-west1.firebasedatabase.app"
};

let db = null;
let roomRef = null;

const PLAYERS = ['W', 'G', 'B'];
const PLAYER_NAMES = {
  W: 'BIANCO',
  G: 'GRIGIO',
  B: 'NERO'
};
// Bersaglio in senso orario: Bianco -> Grigio -> Nero -> Bianco
const TARGET_OF = {
  W: 'G',
  G: 'B',
  B: 'W'
};

const PIECE_PAWN = 'PAWN';
const PIECE_DAMA = 'DAMA';
const PIECE_KING = 'KING';

const MAX_ROUNDS = 90;
const HEX_RADIUS = 5;
const HEX_SIZE = 32;
const BOARD_CENTER_X = 360;
const BOARD_CENTER_Y = 345;

// Identificativo persistente del giocatore su questo dispositivo
const MY_CLIENT_ID = (() => {
  let id = localStorage.getItem('gm_client_uid');
  if (!id) {
    id = 'user_' + Math.random().toString(36).substring(2, 11) + Date.now().toString(36);
    localStorage.setItem('gm_client_uid', id);
  }
  return id;
})();

// Stato sincronizzato dal cloud
let gameState = {
  pieces: {},
  turn: 'W',
  round: 1,
  seats: { W: null, G: null, B: null },
  eliminated: { W: false, G: false, B: false },
  ranking: [],
  logs: [],
  gameOver: false,
  endReason: '',
  multiCaptureKey: null
};

let roomCode = '';
let myName = '';
let mySeat = null; // 'W' | 'G' | 'B' | null

let selectedKey = null;
let legalMovesCache = [];
let pieceValidMoves = [];

// Riferimenti DOM
const lobbyScreen = document.getElementById('lobby-screen');
const gameScreen = document.getElementById('game-screen');
const headerRoomCode = document.getElementById('header-room-code');
const copyRoomBtn = document.getElementById('copy-room-btn');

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
const gameoverModal = document.getElementById('gameover-modal');
const gameoverReason = document.getElementById('gameover-reason');
const gameoverRanking = document.getElementById('gameover-ranking');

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
  return (((q - r) % 3) + 3) % 3;
}

// --- INIZIALIZZAZIONE FIREBASE & EVENTI ---

window.addEventListener('DOMContentLoaded', () => {
  initFirebase();

  const savedName = localStorage.getItem('gm_hex_name');
  if (savedName && playerNameInput) playerNameInput.value = savedName;

  const savedRoom = localStorage.getItem('gm_hex_room');
  if (savedRoom && joinCodeInput) joinCodeInput.value = savedRoom;

  bindEvents();

  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get('room');
  if (urlRoom && joinCodeInput) {
    const clean = urlRoom.trim().toUpperCase().slice(0, 5);
    joinCodeInput.value = clean;
    myName = getPlayerName();
    connectToRoom(clean, false, null);
  }
});

function initFirebase() {
  try {
    if (!firebase.apps.length) {
      firebase.initializeApp(firebaseConfig);
    }
    db = firebase.database();
    setLobbyStatus('Connesso al cloud Firebase (europe-west1).');
  } catch (err) {
    showLobbyError('Errore inizializzazione Firebase: ' + err.message);
  }
}

function bindEvents() {
  createRoomBtn.addEventListener('click', () => {
    hideLobbyError();
    myName = getPlayerName();
    const chosenSeat = hostColorSelect.value || 'W';
    const code = generateRoomCode(5);
    connectToRoom(code, true, chosenSeat);
  });

  joinRoomBtn.addEventListener('click', () => {
    hideLobbyError();
    const code = (joinCodeInput.value || '').trim().toUpperCase();
    if (code.length < 4) {
      showLobbyError('Inserisci un codice stanza valido a 5 caratteri (es. CA6WL).');
      return;
    }
    myName = getPlayerName();
    connectToRoom(code, false, null);
  });

  copyRoomBtn.addEventListener('click', () => {
    if (!roomCode) return;
    const shareUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(roomCode)}`;
    navigator.clipboard.writeText(shareUrl).then(() => {
      statusMessage.textContent = `Link stanza copiato! Condividilo con i tuoi amici: ${shareUrl}`;
    }).catch(() => {
      statusMessage.textContent = `Codice stanza: ${roomCode}`;
    });
  });

  // Pulsante "Siediti"
  document.querySelectorAll('.btn-seat').forEach(btn => {
    btn.addEventListener('click', () => {
      const seat = btn.dataset.seat;
      sitAtSeat(seat);
    });
  });

  // Pulsante "Alzati"
  document.querySelectorAll('.btn-stand').forEach(btn => {
    btn.addEventListener('click', () => {
      const seat = btn.dataset.seat;
      standUpFromSeat(seat);
    });
  });

  cancelSelectionBtn.addEventListener('click', () => {
    if (gameState.multiCaptureKey) return;
    selectedKey = null;
    pieceValidMoves = [];
    renderAll();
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

// --- CONNESSIONE PERSISTENTE ALLA STANZA SU FIREBASE ---

async function connectToRoom(code, isCreating, chosenSeat) {
  if (!db) {
    showLobbyError('Database non connesso. Ricarica la pagina.');
    return;
  }

  createRoomBtn.disabled = true;
  joinRoomBtn.disabled = true;
  setLobbyStatus(isCreating ? `Creazione stanza ${code}...` : `Ricerca stanza ${code} nel cloud...`);

  const candidateRef = db.ref(`rooms/${code}`);

  try {
    const snapshot = await candidateRef.once('value');
    const exists = snapshot.exists();

    if (isCreating) {
      if (exists) {
        createRoomBtn.disabled = false;
        joinRoomBtn.disabled = false;
        showLobbyError(`Il codice ${code} esiste già. Riprova.`);
        return;
      }

      const initialState = createInitialMatchState();
      initialState.seats[chosenSeat] = { uid: MY_CLIENT_ID, name: myName };
      initialState.logs = [`${myName} ha creato la stanza (${PLAYER_NAMES[chosenSeat]}).`];

      await candidateRef.set(initialState);
      attachRoomListener(candidateRef, code);
    } else {
      if (!exists) {
        createRoomBtn.disabled = false;
        joinRoomBtn.disabled = false;
        showLobbyError(`La stanza "${code}" non esiste nel database. Controlla il codice e riprova.`);
        return;
      }

      attachRoomListener(candidateRef, code);
    }
  } catch (err) {
    createRoomBtn.disabled = false;
    joinRoomBtn.disabled = false;
    showLobbyError(`Errore di accesso al database (${err.message}). Verifica le regole di Firebase.`);
  }
}

function attachRoomListener(ref, code) {
  roomRef = ref;
  roomCode = code;
  localStorage.setItem('gm_hex_room', code);

  lobbyScreen.classList.add('hidden');
  gameScreen.classList.remove('hidden');
  headerRoomCode.textContent = roomCode;
  copyRoomBtn.disabled = false;

  const newUrl = `${window.location.pathname}?room=${encodeURIComponent(roomCode)}`;
  window.history.replaceState({}, '', newUrl);

  roomRef.on('value', (snap) => {
    const data = snap.val();
    if (!data) return;

    // Normalizza i campi sia per nuove stanze che per stanze già esistenti (es. CA6WL)
    gameState = {
      pieces: data.pieces || {},
      turn: data.turn || 'W',
      round: data.round || 1,
      seats: {
        W: (data.seats && data.seats.W) || null,
        G: (data.seats && data.seats.G) || null,
        B: (data.seats && data.seats.B) || null
      },
      eliminated: {
        W: Boolean(data.eliminated && data.eliminated.W),
        G: Boolean(data.eliminated && data.eliminated.G),
        B: Boolean(data.eliminated && data.eliminated.B)
      },
      ranking: Array.isArray(data.ranking) ? data.ranking : [],
      logs: Array.isArray(data.logs) ? data.logs : [],
      gameOver: Boolean(data.gameOver),
      endReason: data.endReason || '',
      multiCaptureKey: data.multiCaptureKey || null
    };

    // Riconosce il posto occupato da questo giocatore (per uid o per nome)
    mySeat = null;
    for (const s of PLAYERS) {
      const seatObj = gameState.seats[s];
      if (seatObj && (seatObj.uid === MY_CLIENT_ID || (seatObj.name && seatObj.name.toLowerCase() === myName.toLowerCase()))) {
        mySeat = s;
        break;
      }
    }

    if (gameState.multiCaptureKey && mySeat === gameState.turn) {
      selectedKey = gameState.multiCaptureKey;
      legalMovesCache = computeLegalMoves(gameState.turn);
      pieceValidMoves = legalMovesCache.filter(m => m.from === selectedKey);
    } else if (mySeat !== gameState.turn) {
      selectedKey = null;
      pieceValidMoves = [];
    }

    renderAll();
  });
}

// --- GESTIONE POSTI AL TAVOLO ("SIEDITI" / "ALZATI") ---

function sitAtSeat(seatColor) {
  if (!roomRef || gameState.eliminated[seatColor]) return;

  roomRef.transaction((current) => {
    if (!current) return current;
    if (!current.seats) current.seats = { W: null, G: null, B: null };

    // Se il posto è già occupato da qualcun altro, annulla
    if (current.seats[seatColor] && current.seats[seatColor].uid !== MY_CLIENT_ID) {
      return;
    }

    // Libera eventuale altro posto occupato dallo stesso giocatore
    for (const s of PLAYERS) {
      if (current.seats[s] && current.seats[s].uid === MY_CLIENT_ID) {
        current.seats[s] = null;
      }
    }

    current.seats[seatColor] = { uid: MY_CLIENT_ID, name: myName };
    if (!Array.isArray(current.logs)) current.logs = [];
    current.logs.unshift(`${myName} si è seduto al posto ${PLAYER_NAMES[seatColor]}.`);
    if (current.logs.length > 50) current.logs.pop();

    return current;
  });
}

function standUpFromSeat(seatColor) {
  if (!roomRef) return;

  roomRef.transaction((current) => {
    if (!current || !current.seats || !current.seats[seatColor]) return current;

    const occupant = current.seats[seatColor];
    const isOwner = (occupant.uid === MY_CLIENT_ID) || (occupant.name && occupant.name.toLowerCase() === myName.toLowerCase());
    if (!isOwner) {
      return;
    }

    current.seats[seatColor] = null;
    if (!Array.isArray(current.logs)) current.logs = [];
    current.logs.unshift(`${occupant.name} si è alzato dal posto ${PLAYER_NAMES[seatColor]} (posto ora libero).`);
    if (current.logs.length > 50) current.logs.pop();

    return current;
  });

  selectedKey = null;
  pieceValidMoves = [];
}

// --- POSIZIONAMENTO INIZIALE DEI 3 SCHIERAMENTI ---

function createInitialMatchState() {
  const pieces = {};

  for (const cell of ALL_CELLS) {
    const { q, r, key } = cell;
    const s = -q - r;

    // BIANCO (W) - settore sud
    if (r >= 3) {
      const isKing = (q === -3 && r === 5);
      pieces[key] = { owner: 'W', type: isKing ? PIECE_KING : PIECE_PAWN };
    }
    // GRIGIO (G) - settore nord-ovest
    else if (q <= -3) {
      const isKing = (q === -5 && r === 3);
      pieces[key] = { owner: 'G', type: isKing ? PIECE_KING : PIECE_PAWN };
    }
    // NERO (B) - settore nord-est
    else if (s <= -3) {
      const isKing = (q === 5 && r === -2);
      pieces[key] = { owner: 'B', type: isKing ? PIECE_KING : PIECE_PAWN };
    }
  }

  return {
    pieces,
    turn: 'W',
    round: 1,
    seats: { W: null, G: null, B: null },
    eliminated: { W: false, G: false, B: false },
    ranking: [],
    logs: [],
    gameOver: false,
    endReason: '',
    multiCaptureKey: null
  };
}

// --- REGOLE DI MOVIMENTO E PRESA OBBLIGATORIA (BERSAGLIO IN SENSO ORARIO) ---

function computeLegalMoves(owner) {
  if (gameState.gameOver || gameState.eliminated[owner]) return [];
  const targetOwner = TARGET_OF[owner];

  let captures = [];
  let quiets = [];

  for (const [key, piece] of Object.entries(gameState.pieces)) {
    if (!piece || piece.owner !== owner) continue;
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
  if (owner === 'W') return [{ dq: 0, dr: -1 }, { dq: 1, dr: -1 }, { dq: -1, dr: 0 }];
  if (owner === 'G') return [{ dq: 1, dr: 0 }, { dq: 1, dr: -1 }, { dq: 0, dr: 1 }];
  return [{ dq: -1, dr: 1 }, { dq: -1, dr: 0 }, { dq: 0, dr: 1 }];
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
      const nKey = toKey(q + d.dq, r + d.dr);
      if (CELL_SET.has(nKey) && !gameState.pieces[nKey]) {
        moves.push({ from: fromKey, to: nKey, capture: null });
      }
    }
  } else if (piece.type === PIECE_KING) {
    for (const d of HEX_DIRS) {
      const nKey = toKey(q + d.dq, r + d.dr);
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
      const mKey = toKey(q + d.dq, r + d.dr);
      const lKey = toKey(q + 2 * d.dq, r + 2 * d.dr);

      if (CELL_SET.has(lKey) && !gameState.pieces[lKey]) {
        const victim = gameState.pieces[mKey];
        if (victim && victim.owner === targetOwner) {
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

function commitMoveToFirebase(move) {
  if (!roomRef) return;

  roomRef.transaction((current) => {
    if (!current || current.gameOver) return current;
    if (current.turn !== mySeat) return;

    const pieces = current.pieces || {};
    const piece = pieces[move.from];
    if (!piece || piece.owner !== mySeat) return;

    delete pieces[move.from];
    pieces[move.to] = piece;

    let captureText = '';
    if (move.capture && pieces[move.capture]) {
      const victim = pieces[move.capture];
      delete pieces[move.capture];
      const vLabel = victim.type === PIECE_KING ? 'RE' : victim.type === PIECE_DAMA ? 'Dama' : 'pedina';
      captureText = ` x ${vLabel} ${PLAYER_NAMES[victim.owner]}`;
    }

    let promoted = false;
    const dest = parseKey(move.to);
    if (piece.type === PIECE_PAWN && isPromotionHex(piece.owner, dest.q, dest.r)) {
      piece.type = PIECE_DAMA;
      promoted = true;
    }

    if (!Array.isArray(current.logs)) current.logs = [];
    current.logs.unshift(`${PLAYER_NAMES[piece.owner]}: [${move.from}] → [${move.to}]${captureText}${promoted ? ' ★ DAMA' : ''}`);
    if (current.logs.length > 50) current.logs.pop();

    // Controlla cattura multipla
    if (move.capture && !promoted) {
      gameState.pieces = pieces;
      const moreCaps = getCapturesForPiece(move.to, piece, TARGET_OF[piece.owner]);
      if (moreCaps.length > 0) {
        current.pieces = pieces;
        current.multiCaptureKey = move.to;
        return current;
      }
    }

    current.multiCaptureKey = null;

    // Controlla eliminazione Re
    if (!current.eliminated) current.eliminated = { W: false, G: false, B: false };
    if (!Array.isArray(current.ranking)) current.ranking = [];

    for (const p of PLAYERS) {
      if (!current.eliminated[p]) {
        const kingExists = Object.values(pieces).some(item => item && item.owner === p && item.type === PIECE_KING);
        if (!kingExists) {
          current.eliminated[p] = true;
          current.ranking.unshift(p);
          current.logs.unshift(`Il Re ${PLAYER_NAMES[p]} è stato catturato! ${PLAYER_NAMES[p]} eliminato.`);
          for (const [k, item] of Object.entries(pieces)) {
            if (item && item.owner === p) {
              delete pieces[k];
            }
          }
        }
      }
    }

    const activePlayers = PLAYERS.filter(p => !current.eliminated[p]);
    if (activePlayers.length === 1) {
      const winner = activePlayers[0];
      current.ranking.unshift(winner);
      current.gameOver = true;
      const wName = (current.seats && current.seats[winner]) ? current.seats[winner].name : PLAYER_NAMES[winner];
      current.endReason = `Vince ${PLAYER_NAMES[winner]} (${wName})!`;
      current.logs.unshift(`PARTITA TERMINATA: ${current.endReason}`);
      current.pieces = pieces;
      return current;
    }

    // Passa al turno successivo in senso orario
    const curIdx = PLAYERS.indexOf(current.turn);
    for (let i = 1; i <= 3; i++) {
      const nextP = PLAYERS[(curIdx + i) % 3];
      if (!current.eliminated[nextP]) {
        if (nextP === 'W') current.round = (current.round || 1) + 1;
        current.turn = nextP;
        break;
      }
    }

    if (current.round > MAX_ROUNDS) {
      current.gameOver = true;
      current.endReason = 'Limite di 90 round raggiunto: Partita Patta!';
      current.logs.unshift(current.endReason);
    }

    current.pieces = pieces;
    return current;
  });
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
    commitMoveToFirebase(chosenMove);
    return;
  }

  const piece = gameState.pieces[key];
  if (!piece || piece.owner !== mySeat) {
    if (!gameState.multiCaptureKey) {
      selectedKey = null;
      pieceValidMoves = [];
      renderAll();
    }
    return;
  }

  if (gameState.multiCaptureKey && gameState.multiCaptureKey !== key) return;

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
    const standBtn = slotEl ? slotEl.querySelector('.btn-stand') : null;

    if (slotEl) {
      slotEl.classList.toggle('active-turn', gameState.turn === p && !gameState.gameOver);
    }

    const seatData = gameState.seats[p];
    const isMine = Boolean(
      seatData &&
      (seatData.uid === MY_CLIENT_ID || (seatData.name && seatData.name.toLowerCase() === myName.toLowerCase()))
    );

    if (nameEl) {
      if (gameState.eliminated[p]) {
        nameEl.textContent = 'ELIMINATO';
        nameEl.style.color = '#dc2626';
      } else if (seatData) {
        nameEl.textContent = isMine ? `${seatData.name} (Tu)` : seatData.name;
        nameEl.style.color = '#16a34a';
      } else {
        nameEl.textContent = 'Posto libero...';
        nameEl.style.color = '#475569';
      }
    }

    if (sitBtn) {
      sitBtn.classList.toggle('hidden', Boolean(seatData) || gameState.eliminated[p] || gameState.gameOver);
    }

    if (standBtn) {
      standBtn.classList.toggle('hidden', !isMine || gameState.eliminated[p] || gameState.gameOver);
    }
  }
}

function renderHexBoard() {
  if (!hexBoardSvg) return;
  hexBoardSvg.innerHTML = '';

  const svgNS = 'http://www.w3.org/2000/svg';
  const cellPalette = ['#f8fafc', '#cbd5e1', '#94a3b8'];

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

  for (const [key, piece] of Object.entries(gameState.pieces)) {
    if (!piece) continue;
    const { q, r } = parseKey(key);
    const { x, y } = hexToPixel(q, r);

    const g = document.createElementNS(svgNS, 'g');
    g.style.cursor = 'pointer';
    g.addEventListener('click', () => handleHexClick(key));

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

    // DAMA: stella a sei punte rossa al centro
    if (piece.type === PIECE_DAMA) {
      const star = document.createElementNS(svgNS, 'polygon');
      star.setAttribute('points', buildSixPointStarPoints(x, y, 13, 6.2));
      star.setAttribute('fill', '#D90429');
      star.setAttribute('stroke', '#7A0016');
      star.setAttribute('stroke-width', '1.2');
      star.setAttribute('stroke-linejoin', 'round');
      g.appendChild(star);
    }
    // RE: corona dorata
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
