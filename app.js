import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase,
  ref,
  set,
  get,
  update,
  onValue,
  off
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

// ============================================================================
// 1. CONFIGURAZIONE FIREBASE (GRANDE-MAESTRO-ONLINE)
// ============================================================================
const firebaseConfig = {
  apiKey: "AIzaSyBlUH1S8iDV3dx-DTCFh4Zvr-nyArue1cg",
  authDomain: "grande-maestro-online.firebaseapp.com",
  databaseURL: "https://grande-maestro-online-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "grande-maestro-online",
  storageBucket: "grande-maestro-online.firebasestorage.app",
  messagingSenderId: "709839228534",
  appId: "1:709839228534:web:c0006d7b583216a748d957",
  measurementId: "G-R63LQD13FQ"
};

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);

// ============================================================================
// 2. COSTANTI E GEOMETRIA ESAGONALE DI "GRANDE MAESTRO"
// ============================================================================
const COLORS = ["W", "G", "B"];
const COLOR_NAMES = { W: "Bianco", G: "Grigio", B: "Nero" };
const TARGET = { W: "G", G: "B", B: "W" };     // Giocatore a sinistra / Bersaglio
const RIGHT_OF = { W: "B", G: "W", B: "G" };   // Giocatore a destra

const DIRS = [
  [1, 0], [1, -1], [0, -1],
  [-1, 0], [-1, 1], [0, 1]
];

const FORWARD_DIRS = {
  W: [[0, -1], [1, -1]],   // Verso r = -5 (Nord)
  G: [[1, 0], [0, 1]],     // Verso q + r = +5 (Sud-Est)
  B: [[-1, 0], [-1, 1]]    // Verso q = -5 (Sud-Ovest)
};

const HEX_SIZE = 32;

function keyOf(q, r) {
  return `${q},${r}`;
}

function parseKey(k) {
  const [q, r] = k.split(",").map(Number);
  return [q, r];
}

function isValidHex(q, r) {
  return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) <= 5;
}

function isOppositeBase(color, q, r) {
  if (color === "W") return r === -5;
  if (color === "G") return (q + r) === 5;
  if (color === "B") return q === -5;
  return false;
}

function hexToPixel(q, r) {
  const x = HEX_SIZE * (Math.sqrt(3) * q + (Math.sqrt(3) / 2) * r);
  const y = HEX_SIZE * (1.5 * r);
  return { x, y };
}

// Angolo di rotazione della vista per portare la Base Casa del giocatore sempre in basso
function getViewRotationDeg(seat) {
  if (seat === "G") return -120; // Base Casa Grigia (Nord-Ovest) -> portata in basso
  if (seat === "B") return 120;  // Base Casa Nera (Nord-Est) -> portata in basso
  return 0;                      // Base Casa Bianca (Sud) -> già in basso
}

// Genera i 12 vertici di una stella a sei punte centrata in (cx, cy)
function buildSixPointStarPoints(cx, cy, outerR, innerR) {
  const pts = [];
  for (let i = 0; i < 12; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = (Math.PI / 6) * i - Math.PI / 2;
    const px = cx + r * Math.cos(angle);
    const py = cy + r * Math.sin(angle);
    pts.push(`${px.toFixed(1)},${py.toFixed(1)}`);
  }
  return pts.join(" ");
}

const ALL_HEXES = [];
for (let q = -5; q <= 5; q++) {
  for (let r = -5; r <= 5; r++) {
    if (isValidHex(q, r)) ALL_HEXES.push([q, r]);
  }
}

// ============================================================================
// 3. MOTORE DI REGOLE UFFICIALE (SETUP 6-7-4-1, PRESE, PROMOZIONE, 90° ROUND)
// ============================================================================
function createInitialBoard() {
  const b = {};
  // Bianco: Base Casa Sud (r = 5 -> 4 -> 3 -> 2)
  for (let q = -5; q <= 0; q++) b[keyOf(q, 5)] = { c: "W", t: "P" };
  for (let i = 0, q = -5; q <= 1; q++, i++) b[keyOf(q, 4)] = { c: "W", t: i === 3 ? "K" : "P" };
  for (let q = -3; q <= 0; q++) b[keyOf(q, 3)] = { c: "W", t: "P" };
  b[keyOf(-1, 2)] = { c: "W", t: "P" };

  // Grigio: Base Casa Nord-Ovest (q + r = -5 -> -4 -> -3 -> -2)
  for (let q = -5; q <= 0; q++) b[keyOf(q, -5 - q)] = { c: "G", t: "P" };
  for (let i = 0, q = -5; q <= 1; q++, i++) b[keyOf(q, -4 - q)] = { c: "G", t: i === 3 ? "K" : "P" };
  for (let q = -3; q <= 0; q++) b[keyOf(q, -3 - q)] = { c: "G", t: "P" };
  b[keyOf(-1, -1)] = { c: "G", t: "P" };

  // Nero: Base Casa Nord-Est (q = 5 -> 4 -> 3 -> 2)
  for (let r = -5; r <= 0; r++) b[keyOf(5, r)] = { c: "B", t: "P" };
  for (let i = 0, r = -5; r <= 1; r++, i++) b[keyOf(4, r)] = { c: "B", t: i === 3 ? "K" : "P" };
  for (let r = -3; r <= 0; r++) b[keyOf(3, r)] = { c: "B", t: "P" };
  b[keyOf(2, -1)] = { c: "B", t: "P" };

  return b;
}

function getCaptureSequences(board, posKey, piece, capturedSet) {
  const sequences = [];
  const [pq, pr] = parseKey(posKey);
  const color = piece.c;
  const ptype = piece.t;

  for (const [dq, dr] of DIRS) {
    const midKey = keyOf(pq + dq, pr + dr);
    const landQ = pq + 2 * dq;
    const landR = pr + 2 * dr;
    const landKey = keyOf(landQ, landR);

    if (isValidHex(landQ, landR) && board[midKey] && !capturedSet.has(midKey)) {
      const target = board[midKey];
      if (target.c !== color && (!board[landKey] || capturedSet.has(landKey))) {
        // Pedine e Re non possono catturare Dame
        if ((ptype === "P" || ptype === "K") && target.t === "Q") continue;

        const nextCaptured = new Set(capturedSet);
        nextCaptured.add(midKey);
        const subSeqs = getCaptureSequences(board, landKey, piece, nextCaptured);

        if (subSeqs.length > 0) {
          for (const sub of subSeqs) {
            sequences.push({
              path: [posKey, ...sub.path],
              captured: sub.captured,
              finalType: sub.finalType
            });
          }
        } else {
          const promoted = ptype === "P" && isOppositeBase(color, landQ, landR);
          sequences.push({
            path: [posKey, landKey],
            captured: Array.from(nextCaptured),
            finalType: promoted ? "Q" : ptype
          });
        }
      }
    }
  }
  return sequences;
}

function getLegalMoves(board, player) {
  if (!board) return [];
  const allCaptures = [];

  for (const [posKey, piece] of Object.entries(board)) {
    if (piece.c !== player) continue;
    const tempBoard = { ...board };
    delete tempBoard[posKey];
    const seqs = getCaptureSequences(tempBoard, posKey, piece, new Set());
    for (const s of seqs) {
      allCaptures.push({
        type: "capture",
        pieceType: piece.t,
        path: s.path,
        captured: s.captured,
        finalType: s.finalType
      });
    }
  }

  // Cattura obbligatoria; scelta libera della sequenza completa
  if (allCaptures.length > 0) return allCaptures;

  const normalMoves = [];
  for (const [posKey, piece] of Object.entries(board)) {
    if (piece.c !== player) continue;
    const [pq, pr] = parseKey(posKey);
    const allowedDirs = (piece.t === "P" || piece.t === "K") ? FORWARD_DIRS[player] : DIRS;

    for (const [dq, dr] of allowedDirs) {
      const destQ = pq + dq;
      const destR = pr + dr;
      const destKey = keyOf(destQ, destR);
      if (isValidHex(destQ, destR) && !board[destKey]) {
        const promoted = piece.t === "P" && isOppositeBase(player, destQ, destR);
        normalMoves.push({
          type: "move",
          pieceType: piece.t,
          path: [posKey, destKey],
          captured: [],
          finalType: promoted ? "Q" : piece.t
        });
      }
    }
  }
  return normalMoves;
}

function computeNextGameState(state, move) {
  const board = { ...state.board };
  const player = state.turn;
  const startKey = move.path[0];
  const endKey = move.path[move.path.length - 1];
  const [endQ, endR] = parseKey(endKey);

  delete board[startKey];
  const capturedKings = [];
  for (const cKey of move.captured || []) {
    if (board[cKey] && board[cKey].t === "K") {
      capturedKings.push(board[cKey].c);
    }
    delete board[cKey];
  }

  board[endKey] = { c: player, t: move.finalType };

  const newTotalMoves = (state.totalMoves || 0) + 1;
  const pLabel = move.pieceType === "K" ? "Re" : (move.pieceType === "Q" ? "Dama" : "Pedina");
  const actionStr = move.type === "capture"
    ? `#${newTotalMoves} ${COLOR_NAMES[player]}: ${pLabel} cattura (${move.path.join(" -> ")})`
    : `#${newTotalMoves} ${COLOR_NAMES[player]}: ${pLabel} ${startKey} -> ${endKey}`;
  const logs = [...(state.logs || []).slice(-29), actionStr];

  let winner = null;
  let winReason = "";
  let losers = null;

  const setWin = (w, reason) => {
    winner = w;
    winReason = reason;
    losers = COLORS.filter((c) => c !== w);
  };

  const kingReachedBase = move.finalType === "K" && isOppositeBase(player, endQ, endR);

  // 1. Spareggio doppia cattura Re
  if (capturedKings.length === 2) {
    const winP = TARGET[player];
    setWin(winP, `Doppia cattura simultanea dei Re! Vince ${COLOR_NAMES[winP]} (alla sinistra di ${COLOR_NAMES[player]}).`);
  }
  // 2. Spareggio Re in Base Opposta catturando Re del giocatore a destra
  else if (kingReachedBase && capturedKings.includes(RIGHT_OF[player])) {
    const winP = TARGET[player];
    setWin(winP, `Re ${COLOR_NAMES[player]} in Base Opposta catturando il Re ${COLOR_NAMES[RIGHT_OF[player]]}! Vince ${COLOR_NAMES[winP]}.`);
  }
  // 3. Cattura singola di un Re
  else if (capturedKings.length === 1) {
    const deadKing = capturedKings[0];
    const winP = COLORS.find((c) => TARGET[c] === deadKing);
    setWin(winP, `Il Re ${COLOR_NAMES[deadKing]} è stato catturato da ${COLOR_NAMES[player]}!`);
  }
  // 4. Arrivo del Re in Base Opposta
  else if (kingReachedBase) {
    setWin(player, `Il Re ${COLOR_NAMES[player]} ha raggiunto la Base Opposta!`);
  }
  // 5. Limite massimo del 90° round (270 mosse totali) -> Vince Nero, Bianco e Grigio perdenti
  else if (newTotalMoves >= 270) {
    setWin("B", "Termine al 90° Round! Il Nero è dichiarato Vincitore per bilanciamento del turno.");
  }

  let nextTurn = COLORS[(COLORS.indexOf(player) + 1) % 3];

  // 6. Controllo stallo a inizio turno del prossimo giocatore
  if (!winner) {
    const nextLegal = getLegalMoves(board, nextTurn);
    if (nextLegal.length === 0) {
      const winP = COLORS.find((c) => TARGET[c] === nextTurn);
      setWin(winP, `Stallo: ${COLOR_NAMES[nextTurn]} non ha alcuna mossa legale a inizio turno.`);
    }
  }

  return {
    board,
    turn: nextTurn,
    totalMoves: newTotalMoves,
    logs,
    winner,
    winReason,
    losers,
    lastMove: move
  };
}

// ============================================================================
// 4. STATO LOCALE UI & GESTIONE STANZE PERSISTENTI FIREBASE
// ============================================================================
let myPlayerId = localStorage.getItem("gm_player_id");
if (!myPlayerId) {
  myPlayerId = "usr_" + Math.random().toString(36).substring(2, 10);
  localStorage.setItem("gm_player_id", myPlayerId);
}

let currentRoomCode = null;
let roomRef = null;
let roomData = null;
let selectedPieceKey = null;
let validMovesForTurn = [];

const lobbyScreen = document.getElementById("lobby-screen");
const gameScreen = document.getElementById("game-screen");
const roomBadge = document.getElementById("room-badge");
const displayRoomCode = document.getElementById("display-room-code");
const lobbyError = document.getElementById("lobby-error");
const hexBoardSvg = document.getElementById("hex-board");
const turnBanner = document.getElementById("turn-banner");
const roundCounter = document.getElementById("round-counter");
const captureAlert = document.getElementById("capture-alert");
const helperText = document.getElementById("helper-text");
const btnCancelSelection = document.getElementById("btn-cancel-selection");
const moveLogEl = document.getElementById("move-log");
const victoryModal = document.getElementById("victory-modal");

// Rendi sempre visibili i pulsanti "Alzati" con stile nitido e leggibile
const dynamicCss = document.createElement("style");
dynamicCss.textContent = `
  .btn-stand {
    padding: 4px 10px;
    background: #fee2e2;
    color: #b91c1c;
    border: 1px solid #ef4444;
    border-radius: 4px;
    cursor: pointer;
    font-size: 0.8rem;
    font-weight: 600;
  }
  .btn-stand:hover {
    background: #fecaca;
  }
`;
document.head.appendChild(dynamicCss);

function showError(msg) {
  lobbyError.textContent = msg;
  lobbyError.classList.remove("hidden");
}

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

// Restituisce il colore del posto occupato dal giocatore corrente (riconosciuto tramite ID o Nome)
function getMySeat() {
  if (!roomData || !roomData.seats) return null;
  const savedName = (localStorage.getItem("gm_player_name") || "").trim().toLowerCase();

  for (const c of COLORS) {
    if (roomData.seats[c] && roomData.seats[c].id === myPlayerId) return c;
  }
  if (savedName) {
    for (const c of COLORS) {
      if (
        roomData.seats[c] &&
        roomData.seats[c].name &&
        roomData.seats[c].name.trim().toLowerCase() === savedName
      ) {
        return c;
      }
    }
  }
  return null;
}

async function createRoom() {
  const name = document.getElementById("player-name").value.trim() || "Giocatore 1";
  const chosenColor = document.getElementById("create-color").value;
  localStorage.setItem("gm_player_name", name);

  const code = generateRoomCode();
  const initialState = {
    code,
    seats: {
      W: chosenColor === "W" ? { id: myPlayerId, name } : null,
      G: chosenColor === "G" ? { id: myPlayerId, name } : null,
      B: chosenColor === "B" ? { id: myPlayerId, name } : null
    },
    board: createInitialBoard(),
    turn: "W",
    totalMoves: 0,
    logs: ["Partita creata! In attesa che tutti i giocatori prendano posto."],
    winner: null,
    winReason: "",
    losers: null,
    lastMove: null
  };

  try {
    await set(ref(db, `rooms/${code}`), initialState);
    enterRoom(code);
  } catch (err) {
    showError("Errore di connessione a Firebase: " + err.message);
  }
}

async function joinRoom(autoCode = null) {
  const inputName = document.getElementById("player-name").value.trim();
  const storedName = localStorage.getItem("gm_player_name") || "";
  const name = inputName || storedName || "Ospite";
  const code = (autoCode || document.getElementById("join-code").value).trim().toUpperCase();
  if (!code) return showError("Inserisci un codice stanza valido.");
  if (inputName) localStorage.setItem("gm_player_name", inputName);

  try {
    const snap = await get(ref(db, `rooms/${code}`));
    if (!snap.exists()) return showError("Stanza non trovata. Verifica il codice.");
    const data = snap.val();

    const seats = data.seats || {};
    const alreadySeated = COLORS.some(
      (c) =>
        seats[c] &&
        (seats[c].id === myPlayerId ||
          (seats[c].name && seats[c].name.trim().toLowerCase() === name.toLowerCase()))
    );
    if (!alreadySeated && inputName) {
      const freeSeat = COLORS.find((c) => !seats[c]);
      if (freeSeat) {
        await update(ref(db, `rooms/${code}/seats`), {
          [freeSeat]: { id: myPlayerId, name }
        });
      }
    }
    enterRoom(code);
  } catch (err) {
    showError("Errore durante l'accesso alla stanza: " + err.message);
  }
}

function enterRoom(code) {
  currentRoomCode = code;
  localStorage.setItem("gm_last_room", code);

  const newUrl = `${window.location.pathname}?room=${encodeURIComponent(code)}`;
  window.history.replaceState({}, "", newUrl);

  lobbyError.classList.add("hidden");
  lobbyScreen.classList.add("hidden");
  gameScreen.classList.remove("hidden");
  roomBadge.classList.remove("hidden");
  displayRoomCode.textContent = code;

  if (roomRef) off(roomRef);
  roomRef = ref(db, `rooms/${code}`);
  onValue(roomRef, (snapshot) => {
    if (!snapshot.exists()) return;
    roomData = snapshot.val();
    selectedPieceKey = null;
    updateUI();
  });
}

// Permette a un giocatore di sedersi in un posto libero
async function claimSeat(seatColor) {
  if (!currentRoomCode || !roomData || roomData.winner) return;
  let name = document.getElementById("player-name").value.trim() || localStorage.getItem("gm_player_name") || "";
  if (!name) {
    const prompted = window.prompt("Inserisci il tuo nome per sederti al tavolo:", "");
    if (!prompted || !prompted.trim()) return;
    name = prompted.trim();
  }
  localStorage.setItem("gm_player_name", name);

  const seats = roomData.seats || {};
  if (seats[seatColor]) return;

  const updates = {};
  for (const c of COLORS) {
    if (seats[c] && seats[c].id === myPlayerId) updates[c] = null;
  }
  updates[seatColor] = { id: myPlayerId, name };

  const newLogs = [...(roomData.logs || []).slice(-29), `${name} si è seduto al posto ${COLOR_NAMES[seatColor]}.`];
  await update(ref(db, `rooms/${currentRoomCode}/seats`), updates);
  await update(ref(db, `rooms/${currentRoomCode}`), { logs: newLogs });
}

// Permette al giocatore seduto di alzarsi dal tavolo lasciando il posto libero per sé o per un altro giocatore
async function standUpFromSeat(seatColor) {
  if (!currentRoomCode || !roomData || roomData.winner) return;
  const seats = roomData.seats || {};
  const seatObj = seats[seatColor];
  if (!seatObj) return;

  const leavingName = seatObj.name || "Un giocatore";
  selectedPieceKey = null;

  const newLogs = [
    ...(roomData.logs || []).slice(-29),
    `${leavingName} si è alzato dal posto ${COLOR_NAMES[seatColor]} (posto ora libero).`
  ];
  await update(ref(db, `rooms/${currentRoomCode}/seats`), { [seatColor]: null });
  await update(ref(db, `rooms/${currentRoomCode}`), { logs: newLogs });
}

// ============================================================================
// 5. RENDERING TAVOLIERE SVG INTERATTIVO (FEDELE ALL'ORIGINALE + VISTA RUOTATA)
// ============================================================================
function updateUI() {
  if (!roomData) return;
  const mySeat = getMySeat();
  const isMyTurn = !roomData.winner && mySeat === roomData.turn;
  const board = roomData.board || {};

  validMovesForTurn = isMyTurn ? getLegalMoves(board, mySeat) : [];
  const mustCapture = validMovesForTurn.length > 0 && validMovesForTurn[0].type === "capture";

  const seats = roomData.seats || {};
  const savedName = (localStorage.getItem("gm_player_name") || "").trim().toLowerCase();

  for (const c of COLORS) {
    const slotEl = document.getElementById(`slot-${c}`);
    const nameEl = document.getElementById(`name-${c}`);
    const seatBtn = slotEl.querySelector(".btn-seat");
    const standBtn = slotEl.querySelector(".btn-stand");

    slotEl.classList.toggle("active-turn", !roomData.winner && roomData.turn === c);

    if (seats[c]) {
      const isMe =
        seats[c].id === myPlayerId ||
        (savedName && seats[c].name && seats[c].name.trim().toLowerCase() === savedName);
      nameEl.textContent = seats[c].name + (isMe ? " (Tu)" : "");
      seatBtn.classList.add("hidden");
      if (standBtn) {
        // Mostra il tasto "Alzati" sul proprio posto (oppure su tutti i posti se si è entrati da un browser non ancora associato a un posto)
        const canStandHere = isMe || !mySeat;
        standBtn.classList.toggle("hidden", Boolean(roomData.winner) || !canStandHere);
      }
    } else {
      nameEl.textContent = "Posto libero";
      seatBtn.classList.toggle("hidden", Boolean(roomData.winner));
      if (standBtn) {
        standBtn.classList.add("hidden");
      }
    }
  }

  const currentRound = Math.min(90, Math.floor((roomData.totalMoves || 0) / 3) + 1);
  roundCounter.textContent = `Round: ${currentRound} / 90 (Mossa ${(roomData.totalMoves || 0) + 1})`;

  if (roomData.winner) {
    turnBanner.textContent = `Partita Terminata — Vincitore: ${COLOR_NAMES[roomData.winner]}!`;
    turnBanner.classList.remove("my-turn");
    captureAlert.classList.add("hidden");
  } else if (isMyTurn) {
    turnBanner.textContent = `TOCCA A TE (${COLOR_NAMES[mySeat].toUpperCase()})!`;
    turnBanner.classList.add("my-turn");
    captureAlert.classList.toggle("hidden", !mustCapture);
  } else {
    const activeName = seats[roomData.turn] ? seats[roomData.turn].name : COLOR_NAMES[roomData.turn];
    turnBanner.textContent = `Turno di ${COLOR_NAMES[roomData.turn]} (${activeName})`;
    turnBanner.classList.remove("my-turn");
    captureAlert.classList.add("hidden");
  }

  if (!mySeat) {
    helperText.textContent = "Non sei ancora seduto a un colore. Clicca 'Siediti' su un posto libero (o 'Alzati' sul tuo posto se hai cambiato dispositivo).";
  } else if (isMyTurn) {
    helperText.textContent = selectedPieceKey
      ? "Clicca su una casella di destinazione evidenziata in verde per completare la mossa."
      : (mustCapture
          ? "Hai una presa obbligatoria! Clicca su uno dei tuoi pezzi evidenziati."
          : "Clicca su uno dei tuoi pezzi evidenziati per vedere dove può muovere.");
  } else {
    helperText.textContent = `Giochi con il ${COLOR_NAMES[mySeat]} (la tua Base Casa è orientata in basso). Attendi la mossa degli avversari.`;
  }

  btnCancelSelection.classList.toggle("hidden", !selectedPieceKey);

  moveLogEl.innerHTML = (roomData.logs || [])
    .map((l) => `<div class="log-entry">${l}</div>`)
    .join("");
  moveLogEl.scrollTop = moveLogEl.scrollHeight;

  if (roomData.winner) {
    const loserList = (roomData.losers || COLORS.filter((c) => c !== roomData.winner))
      .map((c) => COLOR_NAMES[c])
      .join(" e ");
    document.getElementById("victory-title").textContent = `Vincitore: ${COLOR_NAMES[roomData.winner]}!`;
    document.getElementById("victory-reason").textContent = roomData.winReason;
    document.getElementById("victory-ranking").innerHTML = `
      🏆 Vincitore: <strong>${COLOR_NAMES[roomData.winner]}</strong><br/>
      Perdenti (pari merito): <strong>${loserList}</strong>
    `;
    victoryModal.classList.remove("hidden");
  } else {
    victoryModal.classList.add("hidden");
  }

  renderBoardSVG(board, isMyTurn, mySeat);
}

function renderBoardSVG(board, isMyTurn, mySeat) {
  hexBoardSvg.innerHTML = "";
  const ns = "http://www.w3.org/2000/svg";

  // Ruota l'intero tavoliere in modo che la Base Casa del giocatore seduto sia sempre in basso
  const viewRot = getViewRotationDeg(mySeat);
  const rootGroup = document.createElementNS(ns, "g");
  if (viewRot !== 0) {
    rootGroup.setAttribute("transform", `rotate(${viewRot})`);
  }
  hexBoardSvg.appendChild(rootGroup);

  const sides = [
    { c1: hexToPixel(-5, 5), c2: hexToPixel(0, 5), fill: "#ffffff", textCol: "#0f172a", label: "1. BASE CASA BIANCA", rot: 0 },
    { c1: hexToPixel(-5, 0), c2: hexToPixel(-5, 5), fill: "#1e293b", textCol: "#ffffff", label: "2. BASE OPPOSTA NERA", rot: 60 },
    { c1: hexToPixel(0, -5), c2: hexToPixel(-5, 0), fill: "#94a3b8", textCol: "#0f172a", label: "3. BASE CASA GRIGIA", rot: -60 },
    { c1: hexToPixel(5, -5), c2: hexToPixel(0, -5), fill: "#ffffff", textCol: "#0f172a", label: "4. BASE OPPOSTA BIANCA", rot: 0 },
    { c1: hexToPixel(5, 0), c2: hexToPixel(5, -5), fill: "#1e293b", textCol: "#ffffff", label: "5. BASE CASA NERA", rot: 60 },
    { c1: hexToPixel(0, 5), c2: hexToPixel(5, 0), fill: "#94a3b8", textCol: "#0f172a", label: "6. BASE OPPOSTA GRIGIA", rot: -60 }
  ];

  for (const s of sides) {
    const mx = (s.c1.x + s.c2.x) / 2;
    const my = (s.c1.y + s.c2.y) / 2;
    const distCenter = Math.hypot(mx, my);
    const nx = mx / distCenter;
    const ny = my / distCenter;

    const tx = (s.c2.x - s.c1.x) / Math.hypot(s.c2.x - s.c1.x, s.c2.y - s.c1.y);
    const ty = (s.c2.y - s.c1.y) / Math.hypot(s.c2.x - s.c1.x, s.c2.y - s.c1.y);

    const halfLen = Math.hypot(s.c2.x - s.c1.x, s.c2.y - s.c1.y) / 2 + HEX_SIZE * 0.45;
    const inOff = HEX_SIZE * 1.05;
    const outOff = inOff + 18;

    const pts = [
      `${mx - tx * halfLen + nx * inOff},${my - ty * halfLen + ny * inOff}`,
      `${mx + tx * halfLen + nx * inOff},${my + ty * halfLen + ny * inOff}`,
      `${mx + tx * halfLen + nx * outOff},${my + ty * halfLen + ny * outOff}`,
      `${mx - tx * halfLen + nx * outOff},${my - ty * halfLen + ny * outOff}`
    ].join(" ");

    const poly = document.createElementNS(ns, "polygon");
    poly.setAttribute("points", pts);
    poly.setAttribute("fill", s.fill);
    poly.setAttribute("stroke", "#0f172a");
    poly.setAttribute("stroke-width", "1.5");
    rootGroup.appendChild(poly);

    const lx = mx + nx * (inOff + 9);
    const ly = my + ny * (inOff + 9);

    // Mantiene le scritte esterne sempre dritte e leggibili anche dopo la rotazione
    let effectiveRot = s.rot;
    const totalAngle = (((s.rot + viewRot) % 360) + 360) % 360;
    if (totalAngle > 95 && totalAngle < 265) {
      effectiveRot += 180;
    }

    const txt = document.createElementNS(ns, "text");
    txt.setAttribute("x", lx);
    txt.setAttribute("y", ly);
    txt.setAttribute("fill", s.textCol);
    txt.setAttribute("font-size", "9.5");
    txt.setAttribute("font-weight", "bold");
    txt.setAttribute("text-anchor", "middle");
    txt.setAttribute("dominant-baseline", "central");
    txt.setAttribute("transform", `rotate(${effectiveRot}, ${lx}, ${ly})`);
    txt.textContent = s.label;
    rootGroup.appendChild(txt);
  }

  const movableStartKeys = new Set(validMovesForTurn.map((m) => m.path[0]));
  const candidateMoves = selectedPieceKey
    ? validMovesForTurn.filter((m) => m.path[0] === selectedPieceKey)
    : [];
  const destMap = new Map();
  for (const m of candidateMoves) {
    const dest = m.path[m.path.length - 1];
    destMap.set(dest, m);
  }

  const lastMove = roomData.lastMove;
  const lastStart = lastMove ? lastMove.path[0] : null;
  const lastEnd = lastMove ? lastMove.path[lastMove.path.length - 1] : null;

  for (const [q, r] of ALL_HEXES) {
    const k = keyOf(q, r);
    const { x, y } = hexToPixel(q, r);

    const corners = [];
    for (let i = 0; i < 6; i++) {
      const angle = (Math.PI / 180) * (60 * i - 30);
      corners.push(`${x + HEX_SIZE * 0.96 * Math.cos(angle)},${y + HEX_SIZE * 0.96 * Math.sin(angle)}`);
    }

    let fillCol = "#dcfce7";
    let strokeCol = "#475569";
    let strokeW = "1.2";

    if (k === lastStart || k === lastEnd) {
      fillCol = "#fef9c3";
    }
    if (k === selectedPieceKey) {
      fillCol = "#fde047";
      strokeCol = "#ca8a04";
      strokeW = "2.5";
    } else if (destMap.has(k)) {
      fillCol = "#86efac";
      strokeCol = "#16a34a";
      strokeW = "2.8";
    }

    const hex = document.createElementNS(ns, "polygon");
    hex.setAttribute("points", corners.join(" "));
    hex.setAttribute("fill", fillCol);
    hex.setAttribute("stroke", strokeCol);
    hex.setAttribute("stroke-width", strokeW);
    hex.style.cursor = (destMap.has(k) || (isMyTurn && movableStartKeys.has(k))) ? "pointer" : "default";

    hex.addEventListener("click", () => handleHexClick(k, destMap, movableStartKeys));
    rootGroup.appendChild(hex);

    if (destMap.has(k)) {
      const targetDot = document.createElementNS(ns, "circle");
      targetDot.setAttribute("cx", x);
      targetDot.setAttribute("cy", y);
      targetDot.setAttribute("r", "7");
      targetDot.setAttribute("fill", "#15803d");
      targetDot.setAttribute("pointer-events", "none");
      rootGroup.appendChild(targetDot);
    }

    const piece = board[k];
    if (piece) {
      const pFill = piece.c === "W" ? "#ffffff" : (piece.c === "G" ? "#94a3b8" : "#1e293b");

      const circle = document.createElementNS(ns, "circle");
      circle.setAttribute("cx", x);
      circle.setAttribute("cy", y);
      circle.setAttribute("r", HEX_SIZE * 0.58);
      circle.setAttribute("fill", pFill);
      circle.setAttribute("stroke", (isMyTurn && movableStartKeys.has(k)) ? "#16a34a" : "#0f172a");
      circle.setAttribute("stroke-width", (isMyTurn && movableStartKeys.has(k)) ? "3" : "1.8");
      circle.style.cursor = (isMyTurn && movableStartKeys.has(k)) ? "pointer" : "default";
      circle.addEventListener("click", () => handleHexClick(k, destMap, movableStartKeys));
      rootGroup.appendChild(circle);

      // RE: disco dorato al centro
      if (piece.t === "K") {
        const gold = document.createElementNS(ns, "circle");
        gold.setAttribute("cx", x);
        gold.setAttribute("cy", y);
        gold.setAttribute("r", HEX_SIZE * 0.27);
        gold.setAttribute("fill", "#fbbf24");
        gold.setAttribute("stroke", "#b45309");
        gold.setAttribute("stroke-width", "1.5");
        gold.setAttribute("pointer-events", "none");
        rootGroup.appendChild(gold);
      }
      // DAMA: stella a sei punte rossa al centro
      else if (piece.t === "Q") {
        const star = document.createElementNS(ns, "polygon");
        star.setAttribute("points", buildSixPointStarPoints(x, y, HEX_SIZE * 0.42, HEX_SIZE * 0.20));
        star.setAttribute("fill", "#dc2626");
        star.setAttribute("stroke", "#7f1d1d");
        star.setAttribute("stroke-width", "1.2");
        star.setAttribute("stroke-linejoin", "round");
        star.setAttribute("pointer-events", "none");
        rootGroup.appendChild(star);
      }
    }
  }
}

async function handleHexClick(k, destMap, movableStartKeys) {
  if (!roomData || roomData.winner) return;

  if (destMap.has(k)) {
    const chosenMove = destMap.get(k);
    selectedPieceKey = null;
    const nextState = computeNextGameState(roomData, chosenMove);
    await update(ref(db, `rooms/${currentRoomCode}`), nextState);
    return;
  }

  if (movableStartKeys.has(k)) {
    selectedPieceKey = selectedPieceKey === k ? null : k;
    updateUI();
  }
}

// ============================================================================
// 6. EVENT LISTENERS DOM & RIPRISTINO STANZA DA URL
// ============================================================================
document.getElementById("player-name").value = localStorage.getItem("gm_player_name") || "";
document.getElementById("btn-create-room").addEventListener("click", createRoom);
document.getElementById("btn-join-room").addEventListener("click", () => joinRoom());
document.getElementById("btn-cancel-selection").addEventListener("click", () => {
  selectedPieceKey = null;
  updateUI();
});

document.getElementById("btn-copy-code").addEventListener("click", () => {
  if (!currentRoomCode) return;
  const shareUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(currentRoomCode)}`;
  navigator.clipboard.writeText(shareUrl);
  const btn = document.getElementById("btn-copy-code");
  btn.textContent = "Copiato!";
  setTimeout(() => (btn.textContent = "Copia"), 1500);
});

document.querySelectorAll(".btn-seat").forEach((btn) => {
  btn.addEventListener("click", () => claimSeat(btn.dataset.seat));
});

document.querySelectorAll(".btn-stand").forEach((btn) => {
  btn.addEventListener("click", () => standUpFromSeat(btn.dataset.seat));
});

// Precompila l'ultimo codice stanza salvato o entra automaticamente se passato nell'URL (?room=CA6WL)
const urlParams = new URLSearchParams(window.location.search);
const roomFromUrl = urlParams.get("room");
const lastSavedRoom = localStorage.getItem("gm_last_room");

if (roomFromUrl) {
  const cleanCode = roomFromUrl.trim().toUpperCase();
  document.getElementById("join-code").value = cleanCode;
  joinRoom(cleanCode);
} else if (lastSavedRoom) {
  document.getElementById("join-code").value = lastSavedRoom;
}
