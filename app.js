// GRANDE MAESTRO — Online 3 Giocatori (BIANCO, GRIGIO, NERO)
// Logica completa di gioco, posti al tavolo, presa obbligatoria sul bersaglio orario e sincronizzazione PeerJS.

const COLORS = ['WHITE', 'GRAY', 'BLACK'];
const COLOR_LABELS = {
    WHITE: 'BIANCO',
    GRAY: 'GRIGIO',
    BLACK: 'NERO'
};
// Ordine orario: Bianco -> Grigio -> Nero -> Bianco
const TARGET_MAP = {
    WHITE: 'GRAY',
    GRAY: 'BLACK',
    BLACK: 'WHITE'
};

const TYPE_PAWN = 'PAWN';
const TYPE_DAMA = 'DAMA';
const TYPE_KING = 'KING';

const GRID_SIZE = 12;
const MAX_ROUNDS = 90;

// Stato partita condiviso
let state = {
    board: [],
    turn: 'WHITE',
    round: 1,
    seats: {
        WHITE: null, // { id, name }
        GRAY: null,
        BLACK: null
    },
    eliminated: {
        WHITE: false,
        GRAY: false,
        BLACK: false
    },
    logs: [],
    gameOver: false,
    winnerText: ''
};

// Stato locale client
let peer = null;
let isHost = false;
let roomCode = '';
let myPeerId = '';
let myName = '';
let mySeat = null; // 'WHITE', 'GRAY', 'BLACK' oppure null (spettatore)
let hostConn = null; // Connessione client -> host
let clientConns = []; // Connessioni host -> clients

let selectedCell = null;
let validMoves = [];
let multiCaptureLock = null;

// Riferimenti DOM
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

const boardContainer = document.getElementById('board-container');
const roundIndicator = document.getElementById('round-indicator');
const mandatoryBadge = document.getElementById('mandatory-capture-badge');
const statusText = document.getElementById('status-text');
const moveLogEl = document.getElementById('move-log');

const cancelSelectBtn = document.getElementById('cancel-select-btn');
const newRematchBtn = document.getElementById('new-rematch-btn');
const gameoverModal = document.getElementById('gameover-modal');
const gameoverMessage = document.getElementById('gameover-message');
const modalRematchBtn = document.getElementById('modal-rematch-btn');

// --- INIZIALIZZAZIONE ---

window.addEventListener('DOMContentLoaded', () => {
    restoreSavedPrefs();
    bindUiEvents();
    checkUrlRoomParam();
});

function restoreSavedPrefs() {
    const savedName = localStorage.getItem('gm3_name');
    if (savedName && playerNameInput) {
        playerNameInput.value = savedName;
    }
    const savedRoom = localStorage.getItem('gm3_room');
    if (savedRoom && joinCodeInput) {
        joinCodeInput.value = savedRoom;
    }
}

function checkUrlRoomParam() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('room');
    if (code && joinCodeInput) {
        const clean = code.trim().toUpperCase().slice(0, 5);
        joinCodeInput.value = clean;
        setLobbyStatus(`Codice stanza ${clean} rilevato dal link. Inserisci il tuo nome e clicca "Entra nella Stanza".`);
    }
}

function bindUiEvents() {
    createRoomBtn.addEventListener('click', () => {
        myName = getCleanName();
        const chosenColor = hostColorSelect.value || 'WHITE';
        const code = generateRoomCode(5);
        startAsHost(code, chosenColor);
    });

    joinRoomBtn.addEventListener('click', () => {
        const code = (joinCodeInput.value || '').trim().toUpperCase();
        if (code.length < 4) {
            setLobbyStatus('Errore: inserisci un codice stanza valido (es. K7M2P).', true);
            return;
        }
        myName = getCleanName();
        joinAsClient(code);
    });

    copyRoomBtn.addEventListener('click', () => {
        if (!roomCode) return;
        const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(roomCode)}`;
        navigator.clipboard.writeText(url).then(() => {
            setStatus(`Link stanza copiato: ${url}`);
        }).catch(() => {
            setStatus(`Codice stanza: ${roomCode}`);
        });
    });

    leaveRoomBtn.addEventListener('click', () => {
        leaveRoom();
    });

    document.querySelectorAll('.sit-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const seatColor = btn.dataset.color;
            requestSeat(seatColor);
        });
    });

    cancelSelectBtn.addEventListener('click', () => {
        if (multiCaptureLock) return;
        selectedCell = null;
        validMoves = [];
        renderAll();
    });

    newRematchBtn.addEventListener('click', () => {
        requestRematch();
    });

    modalRematchBtn.addEventListener('click', () => {
        gameoverModal.style.display = 'none';
        requestRematch();
    });
}

function getCleanName() {
    const raw = (playerNameInput.value || '').trim();
    const finalName = raw || `Giocatore_${Math.floor(100 + Math.random() * 899)}`;
    localStorage.setItem('gm3_name', finalName);
    return finalName;
}

function generateRoomCode(len = 5) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < len; i++) {
        out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
}

function setLobbyStatus(msg, isError = false) {
    if (!lobbyStatus) return;
    lobbyStatus.textContent = msg;
    lobbyStatus.style.color = isError ? '#ff4d6d' : '#e0a938';
}

function setStatus(msg) {
    if (statusText) statusText.textContent = msg;
}

function updateUrlParam(code) {
    const newUrl = code
        ? `${window.location.pathname}?room=${encodeURIComponent(code)}`
        : window.location.pathname;
    window.history.replaceState({}, '', newUrl);
}

// --- RETE PEERJS (HOST & CLIENT) ---

function cleanupPeer() {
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

function startAsHost(code, hostColor) {
    cleanupPeer();
    if (typeof Peer === 'undefined') {
        setLobbyStatus('Errore: libreria PeerJS non caricata. Controlla la connessione Internet.', true);
        return;
    }

    isHost = true;
    roomCode = code;
    localStorage.setItem('gm3_room', code);
    setLobbyStatus(`Creazione stanza ${code} in corso...`);
    createRoomBtn.disabled = true;
    joinRoomBtn.disabled = true;

    peer = new Peer(`GM3-${code}`, {
        debug: 1
    });

    peer.on('open', (id) => {
        myPeerId = id;
        createRoomBtn.disabled = false;
        joinRoomBtn.disabled = false;

        initNewMatchState();
        state.seats[hostColor] = { id: myPeerId, name: myName };
        mySeat = hostColor;
        addLog(`${myName} ha creato la stanza (${COLOR_LABELS[hostColor]}).`);

        enterGameView();
        renderAll();
    });

    peer.on('connection', (conn) => {
        clientConns.push(conn);

        conn.on('open', () => {
            conn.send({ type: 'SYNC_STATE', state });
        });

        conn.on('data', (msg) => {
            handleHostMessage(conn, msg);
        });

        conn.on('close', () => {
            clientConns = clientConns.filter(c => c !== conn);
            // Libera eventuale posto occupato dal client disconnesso
            let freed = false;
            for (const col of COLORS) {
                if (state.seats[col] && state.seats[col].id === conn.peer) {
                    addLog(`${state.seats[col].name} (${COLOR_LABELS[col]}) ha lasciato il tavolo.`);
                    state.seats[col] = null;
                    freed = true;
                }
            }
            if (freed) {
                broadcastState();
                renderAll();
            }
        });
    });

    peer.on('error', (err) => {
        createRoomBtn.disabled = false;
        joinRoomBtn.disabled = false;
        setLobbyStatus(`Errore di connessione (${err.type}). Riprova tra qualche secondo.`, true);
    });
}

function joinAsClient(code) {
    cleanupPeer();
    if (typeof Peer === 'undefined') {
        setLobbyStatus('Errore: libreria PeerJS non caricata. Controlla la connessione Internet.', true);
        return;
    }

    isHost = false;
    roomCode = code;
    localStorage.setItem('gm3_room', code);
    setLobbyStatus(`Connessione alla stanza ${code}...`);
    createRoomBtn.disabled = true;
    joinRoomBtn.disabled = true;

    peer = new Peer({
        debug: 1
    });

    const timeoutTimer = setTimeout(() => {
        if (!hostConn || !hostConn.open) {
            createRoomBtn.disabled = false;
            joinRoomBtn.disabled = false;
            setLobbyStatus(`Stanza ${code} non trovata o host non raggiungibile. Verifica il codice.`, true);
        }
    }, 10000);

    peer.on('open', (id) => {
        myPeerId = id;
        hostConn = peer.connect(`GM3-${code}`, { reliable: true });

        hostConn.on('open', () => {
            clearTimeout(timeoutTimer);
            createRoomBtn.disabled = false;
            joinRoomBtn.disabled = false;
            mySeat = null;
            enterGameView();
            // Chiede subito un posto libero automatico se disponibile
            hostConn.send({ type: 'AUTO_SIT', peerId: myPeerId, name: myName });
        });

        hostConn.on('data', (msg) => {
            if (!msg || typeof msg !== 'object') return;
            if (msg.type === 'SYNC_STATE') {
                state = msg.state;
                syncMySeatFromState();
                renderAll();
            }
        });

        hostConn.on('close', () => {
            setStatus('Connessione con la stanza persa.');
        });
    });

    peer.on('error', (err) => {
        clearTimeout(timeoutTimer);
        createRoomBtn.disabled = false;
        joinRoomBtn.disabled = false;
        setLobbyStatus(`Impossibile entrare nella stanza ${code}: ${err.type}`, true);
    });
}

function handleHostMessage(conn, msg) {
    if (!isHost || !msg || typeof msg !== 'object') return;

    if (msg.type === 'AUTO_SIT') {
        const freeColor = COLORS.find(c => !state.seats[c]);
        if (freeColor) {
            state.seats[freeColor] = { id: msg.peerId, name: msg.name };
            addLog(`${msg.name} si è seduto al posto ${COLOR_LABELS[freeColor]}.`);
        } else {
            addLog(`${msg.name} è entrato come spettatore.`);
        }
        broadcastState();
        renderAll();
    } else if (msg.type === 'SIT_REQUEST') {
        const col = msg.color;
        if (COLORS.includes(col) && !state.seats[col]) {
            // Libera eventuale posto precedente dello stesso giocatore
            for (const c of COLORS) {
                if (state.seats[c] && state.seats[c].id === msg.peerId) {
                    state.seats[c] = null;
                }
            }
            state.seats[col] = { id: msg.peerId, name: msg.name };
            addLog(`${msg.name} si è seduto al posto ${COLOR_LABELS[col]}.`);
            broadcastState();
            renderAll();
        }
    } else if (msg.type === 'MOVE_REQUEST') {
        if (state.seats[state.turn] && state.seats[state.turn].id === msg.peerId) {
            executeMoveOnHost(msg.move);
        }
    } else if (msg.type === 'REMATCH_REQUEST') {
        const savedSeats = { ...state.seats };
        initNewMatchState();
        state.seats = savedSeats;
        addLog('Nuova partita (rivincita) avviata!');
        broadcastState();
        renderAll();
    }
}

function broadcastState() {
    if (!isHost) return;
    clientConns.forEach(conn => {
        if (conn.open) {
            conn.send({ type: 'SYNC_STATE', state });
        }
    });
}

function syncMySeatFromState() {
    mySeat = null;
    for (const col of COLORS) {
        if (state.seats[col] && state.seats[col].id === myPeerId) {
            mySeat = col;
            break;
        }
    }
}

function requestSeat(color) {
    if (isHost) {
        if (!state.seats[color]) {
            for (const c of COLORS) {
                if (state.seats[c] && state.seats[c].id === myPeerId) {
                    state.seats[c] = null;
                }
            }
            state.seats[color] = { id: myPeerId, name: myName };
            mySeat = color;
            addLog(`${myName} si è seduto al posto ${COLOR_LABELS[color]}.`);
            broadcastState();
            renderAll();
        }
    } else if (hostConn && hostConn.open) {
        hostConn.send({ type: 'SIT_REQUEST', color, peerId: myPeerId, name: myName });
    }
}

function requestRematch() {
    if (isHost) {
        const savedSeats = { ...state.seats };
        initNewMatchState();
        state.seats = savedSeats;
        addLog('Nuova partita (rivincita) avviata!');
        broadcastState();
        renderAll();
    } else if (hostConn && hostConn.open) {
        hostConn.send({ type: 'REMATCH_REQUEST' });
    }
}

function enterGameView() {
    lobbyScreen.style.display = 'none';
    gameScreen.style.display = 'grid';
    headerRoomCode.textContent = roomCode;
    copyRoomBtn.disabled = false;
    leaveRoomBtn.style.display = 'inline-block';
    updateUrlParam(roomCode);
}

function leaveRoom() {
    cleanupPeer();
    roomCode = '';
    mySeat = null;
    selectedCell = null;
    validMoves = [];
    multiCaptureLock = null;
    gameoverModal.style.display = 'none';

    gameScreen.style.display = 'none';
    lobbyScreen.style.display = 'block';
    headerRoomCode.textContent = '----';
    copyRoomBtn.disabled = true;
    leaveRoomBtn.style.display = 'none';
    updateUrlParam('');
    setLobbyStatus('Sei uscito dalla stanza.');
}

// --- TAVOLIERE 3 GIOCATORI E POSIZIONAMENTO INIZIALE ---

// Maschera valida della plancia a 3 settori (12x12 con angoli smussati per 3 schieramenti simmetrici)
function isValidBoardCell(r, c) {
    if (r < 0 || r >= GRID_SIZE || c < 0 || c >= GRID_SIZE) return false;
    // Esclude i due angoli superiori esterni per dare la geometria a 3 fronti
    if (r + c < 3) return false;
    if (r + (GRID_SIZE - 1 - c) < 3) return false;
    if ((GRID_SIZE - 1 - r) + c < 3) return false;
    if ((GRID_SIZE - 1 - r) + (GRID_SIZE - 1 - c) < 3) return false;
    return true;
}

function initNewMatchState() {
    const board = Array.from({ length: GRID_SIZE }, () => Array(GRID_SIZE).fill(null));

    // Posizionamento dei 3 schieramenti sulle caselle scure dei 3 settori:
    // - WHITE (in basso: righe 9..11)
    // - GRAY (in alto a sinistra: righe 0..4, colonne 0..4)
    // - BLACK (in alto a destra: righe 0..4, colonne 7..11)
    for (let r = 0; r < GRID_SIZE; r++) {
        for (let c = 0; c < GRID_SIZE; c++) {
            if (!isValidBoardCell(r, c)) continue;
            if ((r + c) % 2 !== 1) continue; // Solo caselle scure

            // Settore BIANCO (sud)
            if (r >= 9 && c >= 3 && c <= 8) {
                const isKing = (r === 11 && c === 6);
                board[r][c] = { color: 'WHITE', type: isKing ? TYPE_KING : TYPE_PAWN };
            }
            // Settore GRIGIO (nord-ovest)
            else if (r <= 4 && c <= 3 && r + c >= 3) {
                const isKing = (r === 2 && c === 1);
                board[r][c] = { color: 'GRAY', type: isKing ? TYPE_KING : TYPE_PAWN };
            }
            // Settore NERO (nord-est)
            else if (r <= 4 && c >= 8 && r + (GRID_SIZE - 1 - c) >= 3) {
                const isKing = (r === 2 && c === 10);
                board[r][c] = { color: 'BLACK', type: isKing ? TYPE_KING : TYPE_PAWN };
            }
        }
    }

    state = {
        board,
        turn: 'WHITE',
        round: 1,
        seats: { WHITE: null, GRAY: null, BLACK: null },
        eliminated: { WHITE: false, GRAY: false, BLACK: false },
        logs: [],
        gameOver: false,
        winnerText: ''
    };

    selectedCell = null;
    validMoves = [];
    multiCaptureLock = null;
}

function addLog(text) {
    state.logs.unshift(text);
    if (state.logs.length > 40) state.logs.pop();
}

// --- REGOLE DI MOVIMENTO E PRESA OBBLIGATORIA SUL BERSAGLIO ORARIO ---

function getLegalMovesForColor(color) {
    if (state.gameOver || state.eliminated[color]) return [];
    const targetColor = TARGET_MAP[color];

    let captures = [];
    let quiets = [];

    for (let r = 0; r < GRID_SIZE; r++) {
        for (let c = 0; c < GRID_SIZE; c++) {
            const p = state.board[r][c];
            if (p && p.color === color) {
                const pCaps = getPieceCaptures(r, c, p, targetColor);
                if (pCaps.length > 0) {
                    captures.push(...pCaps);
                } else if (captures.length === 0) {
                    quiets.push(...getPieceQuietMoves(r, c, p));
                }
            }
        }
    }

    return captures.length > 0 ? captures : quiets;
}

function getPieceQuietMoves(r, c, piece) {
    const moves = [];
    const dirs = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

    if (piece.type === TYPE_PAWN) {
        // Le pedine avanzano verso il centro/settori avversari
        const allowedDirs = getPawnForwardDirs(piece.color);
        for (const [dr, dc] of allowedDirs) {
            const nr = r + dr;
            const nc = c + dc;
            if (isValidBoardCell(nr, nc) && !state.board[nr][nc]) {
                moves.push({ from: { r, c }, to: { r: nr, c: nc }, capture: null });
            }
        }
    } else if (piece.type === TYPE_KING) {
        for (const [dr, dc] of dirs) {
            const nr = r + dr;
            const nc = c + dc;
            if (isValidBoardCell(nr, nc) && !state.board[nr][nc]) {
                moves.push({ from: { r, c }, to: { r: nr, c: nc }, capture: null });
            }
        }
    } else if (piece.type === TYPE_DAMA) {
        for (const [dr, dc] of dirs) {
            let nr = r + dr;
            let nc = c + dc;
            while (isValidBoardCell(nr, nc) && !state.board[nr][nc]) {
                moves.push({ from: { r, c }, to: { r: nr, c: nc }, capture: null });
                nr += dr;
                nc += dc;
            }
        }
    }

    return moves;
}

function getPawnForwardDirs(color) {
    if (color === 'WHITE') return [[-1, -1], [-1, 1]];
    if (color === 'GRAY') return [[1, 1], [-1, 1]];
    return [[1, -1], [-1, -1]]; // BLACK
}

function isPromotionSquare(color, r, c) {
    if (color === 'WHITE') return r === 0;
    if (color === 'GRAY') return c === GRID_SIZE - 1;
    if (color === 'BLACK') return c === 0;
    return false;
}

function getPieceCaptures(r, c, piece, targetColor) {
    const captures = [];
    const dirs = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

    if (piece.type === TYPE_PAWN || piece.type === TYPE_KING) {
        for (const [dr, dc] of dirs) {
            const mr = r + dr;
            const mc = c + dc;
            const lr = r + 2 * dr;
            const lc = c + 2 * dc;
            if (isValidBoardCell(lr, lc) && !state.board[lr][lc]) {
                const victim = state.board[mr][mc];
                if (victim && victim.color === targetColor) {
                    // Una pedina semplice non può catturare una Dama o un Re
                    if (piece.type === TYPE_PAWN && victim.type !== TYPE_PAWN) continue;
                    captures.push({
                        from: { r, c },
                        to: { r: lr, c: lc },
                        capture: { r: mr, c: mc }
                    });
                }
            }
        }
    } else if (piece.type === TYPE_DAMA) {
        for (const [dr, dc] of dirs) {
            let nr = r + dr;
            let nc = c + dc;
            let foundEnemy = null;

            while (isValidBoardCell(nr, nc)) {
                const cell = state.board[nr][nc];
                if (!cell) {
                    if (foundEnemy) {
                        captures.push({
                            from: { r, c },
                            to: { r: nr, c: nc },
                            capture: foundEnemy
                        });
                    }
                } else if (cell.color === targetColor && !foundEnemy) {
                    foundEnemy = { r: nr, c: nc };
                } else {
                    break;
                }
                nr += dr;
                nc += dc;
            }
        }
    }

    return captures;
}

function executeMoveOnHost(move) {
    const piece = state.board[move.from.r][move.from.c];
    if (!piece || piece.color !== state.turn) return;

    state.board[move.from.r][move.from.c] = null;
    state.board[move.to.r][move.to.c] = piece;

    let capturedInfo = '';
    if (move.capture) {
        const victim = state.board[move.capture.r][move.capture.c];
        state.board[move.capture.r][move.capture.c] = null;
        if (victim) {
            capturedInfo = ` (cattura ${victim.type === TYPE_KING ? 'RE' : victim.type === TYPE_DAMA ? 'Dama' : 'pedina'} ${COLOR_LABELS[victim.color]})`;
        }
    }

    // Promozione a Dama
    let promoted = false;
    if (piece.type === TYPE_PAWN && isPromotionSquare(piece.color, move.to.r, move.to.c)) {
        piece.type = TYPE_DAMA;
        promoted = true;
    }

    addLog(`${COLOR_LABELS[piece.color]}: (${move.from.r + 1},${move.from.c + 1}) -> (${move.to.r + 1},${move.to.c + 1})${capturedInfo}${promoted ? ' [PROMOSSO A DAMA]' : ''}`);

    // Controlla cattura multipla
    if (move.capture && !promoted) {
        const nextCaps = getPieceCaptures(move.to.r, move.to.c, piece, TARGET_MAP[piece.color]);
        if (nextCaps.length > 0) {
            multiCaptureLock = { r: move.to.r, c: move.to.c };
            broadcastState();
            renderAll();
            return;
        }
    }

    multiCaptureLock = null;
    advanceTurnAndCheckVictory();
    broadcastState();
    renderAll();
}

function advanceTurnAndCheckVictory() {
    // Verifica quali giocatori hanno ancora il Re in gioco
    for (const col of COLORS) {
        if (!state.eliminated[col] && !playerHasKing(col)) {
            state.eliminated[col] = true;
            addLog(`Il Re ${COLOR_LABELS[col]} è stato catturato! ${COLOR_LABELS[col]} eliminato.`);
            // Rimuove eventuali pezzi rimasti al giocatore eliminato
            for (let r = 0; r < GRID_SIZE; r++) {
                for (let c = 0; c < GRID_SIZE; c++) {
                    if (state.board[r][c] && state.board[r][c].color === col) {
                        state.board[r][c] = null;
                    }
                }
            }
        }
    }

    const activeColors = COLORS.filter(c => !state.eliminated[c]);
    if (activeColors.length === 1) {
        state.gameOver = true;
        const winCol = activeColors[0];
        const winName = state.seats[winCol] ? state.seats[winCol].name : COLOR_LABELS[winCol];
        state.winnerText = `Vince ${COLOR_LABELS[winCol]} (${winName})!`;
        addLog(`PARTITA TERMINATA: ${state.winnerText}`);
        return;
    }

    // Passa al prossimo giocatore attivo in senso orario
    let idx = COLORS.indexOf(state.turn);
    for (let i = 1; i <= 3; i++) {
        const nextCol = COLORS[(idx + i) % 3];
        if (!state.eliminated[nextCol]) {
            if (nextCol === 'WHITE') state.round += 1;
            state.turn = nextCol;
            break;
        }
    }

    if (state.round > MAX_ROUNDS) {
        state.gameOver = true;
        state.winnerText = 'Limite di 90 round raggiunto: Partita Patta!';
        addLog(state.winnerText);
        return;
    }

    // Controlla se il nuovo giocatore ha mosse legali
    const moves = getLegalMovesForColor(state.turn);
    if (moves.length === 0) {
        state.gameOver = true;
        state.winnerText = `${COLOR_LABELS[state.turn]} non ha più mosse disponibili!`;
        addLog(state.winnerText);
    }
}

function playerHasKing(color) {
    for (let r = 0; r < GRID_SIZE; r++) {
        for (let c = 0; c < GRID_SIZE; c++) {
            const p = state.board[r][c];
            if (p && p.color === color && p.type === TYPE_KING) return true;
        }
    }
    return false;
}

// --- INTERAZIONE SULLA SCACCHIERA ---

function onCellClick(r, c) {
    if (state.gameOver) return;
    if (!mySeat || mySeat !== state.turn) {
        setStatus(`Attendi il turno di ${COLOR_LABELS[state.turn]}.`);
        return;
    }

    // Se clicco una destinazione valida, invio la mossa
    const chosenMove = validMoves.find(m => m.to.r === r && m.to.c === c);
    if (chosenMove) {
        selectedCell = null;
        validMoves = [];
        if (isHost) {
            executeMoveOnHost(chosenMove);
        } else if (hostConn && hostConn.open) {
            hostConn.send({ type: 'MOVE_REQUEST', peerId: myPeerId, move: chosenMove });
        }
        return;
    }

    // Altrimenti seleziono un mio pezzo
    const piece = state.board[r][c];
    if (!piece || piece.color !== mySeat) {
        if (!multiCaptureLock) {
            selectedCell = null;
            validMoves = [];
            renderAll();
        }
        return;
    }

    if (multiCaptureLock && (multiCaptureLock.r !== r || multiCaptureLock.c !== c)) {
        return;
    }

    const allMoves = getLegalMovesForColor(mySeat);
    const pieceMoves = allMoves.filter(m => m.from.r === r && m.from.c === c);

    selectedCell = { r, c };
    validMoves = pieceMoves;
    renderAll();
}

// --- RENDERING GRAFICO COMPLETO (INCLUSA STELLA ROSSA A 6 PUNTE SULLE DAME) ---

function renderAll() {
    renderSeats();
    renderBoard();
    renderLogs();
    updateTurnAndBadges();
}

function renderSeats() {
    for (const col of COLORS) {
        const card = document.getElementById(`seat-${col}`);
        const nameSpan = document.getElementById(`player-${col}-name`);
        const btn = card ? card.querySelector('.sit-btn') : null;

        if (card) {
            card.classList.toggle('active-turn', state.turn === col && !state.gameOver);
        }

        const occupant = state.seats[col];
        if (nameSpan) {
            if (state.eliminated[col]) {
                nameSpan.textContent = 'ELIMINATO';
                nameSpan.style.color = '#ff4d6d';
            } else if (occupant) {
                nameSpan.textContent = occupant.id === myPeerId ? `${occupant.name} (Tu)` : occupant.name;
                nameSpan.style.color = '#2ec4b6';
            } else {
                nameSpan.textContent = 'Posto libero...';
                nameSpan.style.color = '#9aa3b2';
            }
        }

        if (btn) {
            btn.style.display = (!occupant && !state.eliminated[col]) ? 'inline-block' : 'none';
        }
    }
}

function renderBoard() {
    if (!boardContainer) return;
    boardContainer.innerHTML = '';

    for (let r = 0; r < GRID_SIZE; r++) {
        for (let c = 0; c < GRID_SIZE; c++) {
            const cellEl = document.createElement('div');
            cellEl.classList.add('cell');

            if (!isValidBoardCell(r, c)) {
                cellEl.classList.add('void');
                boardContainer.appendChild(cellEl);
                continue;
            }

            const isDark = (r + c) % 2 === 1;
            cellEl.classList.add(isDark ? 'dark' : 'light');

            if (selectedCell && selectedCell.r === r && selectedCell.c === c) {
                cellEl.classList.add('selected');
            }

            const moveHere = validMoves.find(m => m.to.r === r && m.to.c === c);
            if (moveHere) {
                cellEl.classList.add('valid-move');
                if (moveHere.capture) {
                    cellEl.classList.add('capture-move');
                }
            }

            const piece = state.board[r][c];
            if (piece) {
                cellEl.appendChild(buildPieceElement(piece));
            }

            cellEl.addEventListener('click', () => onCellClick(r, c));
            boardContainer.appendChild(cellEl);
        }
    }
}

function buildPieceElement(piece) {
    const el = document.createElement('div');
    el.classList.add('piece', piece.color);

    if (piece.type === TYPE_DAMA) {
        // DAMA: contraddistinta da una stella a sei punte rossa
        el.title = `Dama ${COLOR_LABELS[piece.color]}`;
        el.innerHTML = `
            <svg class="dama-star" viewBox="0 0 100 100" aria-hidden="true">
                <polygon
                    points="50,4 61.5,30 90,27 73,50 90,73 61.5,70 50,96 38.5,70 10,73 27,50 10,27 38.5,30"
                    fill="#D90429"
                    stroke="#7A0016"
                    stroke-width="3"
                    stroke-linejoin="round"
                />
            </svg>
        `;
    } else if (piece.type === TYPE_KING) {
        // RE: contraddistinto dalla corona dorata
        el.title = `Re ${COLOR_LABELS[piece.color]}`;
        el.innerHTML = `
            <svg class="king-crown" viewBox="0 0 100 100" aria-hidden="true">
                <path
                    d="M15,75 L15,35 L35,52 L50,25 L65,52 L85,35 L85,75 Z"
                    fill="#F4C430"
                    stroke="#8C6200"
                    stroke-width="4"
                    stroke-linejoin="round"
                />
                <rect x="15" y="78" width="70" height="8" rx="3" fill="#F4C430" stroke="#8C6200" stroke-width="3"/>
            </svg>
        `;
    } else {
        // PEDINA SEMPLICE: disco liscio senza simboli
        el.title = `Pedina ${COLOR_LABELS[piece.color]}`;
    }

    return el;
}

function renderLogs() {
    if (!moveLogEl) return;
    moveLogEl.innerHTML = '';
    state.logs.forEach(entry => {
        const div = document.createElement('div');
        div.textContent = entry;
        moveLogEl.appendChild(div);
    });
}

function updateTurnAndBadges() {
    if (roundIndicator) {
        roundIndicator.textContent = `Round: ${state.round} / ${MAX_ROUNDS}`;
    }

    const legalMoves = getLegalMovesForColor(state.turn);
    const hasMandatoryCapture = legalMoves.some(m => m.capture !== null);

    if (mandatoryBadge) {
        mandatoryBadge.style.display = hasMandatoryCapture && !state.gameOver ? 'inline-block' : 'none';
    }

    if (state.gameOver) {
        setStatus(state.winnerText);
        if (gameoverModal && gameoverMessage) {
            gameoverMessage.textContent = state.winnerText;
            gameoverModal.style.display = 'flex';
        }
        return;
    }

    if (mySeat && mySeat === state.turn) {
        setStatus(
            hasMandatoryCapture
                ? `Tocca a te (${COLOR_LABELS[mySeat]}): PRESA OBBLIGATORIA sul bersaglio ${COLOR_LABELS[TARGET_MAP[mySeat]]}!`
                : `Tocca a te (${COLOR_LABELS[mySeat]}). Seleziona un pezzo da muovere.`
        );
    } else {
        const activePlayer = state.seats[state.turn];
        const who = activePlayer ? activePlayer.name : COLOR_LABELS[state.turn];
        setStatus(`Turno di ${COLOR_LABELS[state.turn]} (${who}). Bersaglio: ${COLOR_LABELS[TARGET_MAP[state.turn]]}.`);
    }
}
