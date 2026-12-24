// GRANDE MAESTRO - Logica completa di gioco & Sincronizzazione Online (PeerJS)

const BOARD_SIZE = 10;
const PLAYER_WHITE = 'W';
const PLAYER_BLACK = 'B';

const PIECE_NORMAL = 'N';
const PIECE_DAMA = 'D';
const PIECE_KING = 'K';

// Stato globale del gioco
let board = [];
let turn = PLAYER_WHITE;
let selectedSquare = null;
let validMoves = [];
let gameMode = 'local'; // 'local', 'ai', 'online'
let humanColor = PLAYER_WHITE;
let aiColor = PLAYER_BLACK;
let aiDifficulty = 'medium';
let gameOver = false;
let multiCapturePiece = null;

// Stato Multiplayer Online (PeerJS)
let peer = null;
let conn = null;
let myOnlineColor = null;
let roomCode = '';
let isHost = false;

// Riferimenti DOM
const boardEl = document.getElementById('board');
const statusEl = document.getElementById('status');
const modeSelect = document.getElementById('mode-select');
const difficultySelect = document.getElementById('difficulty-select');
const resetBtn = document.getElementById('reset-btn');
const flipBtn = document.getElementById('flip-btn');
const onlinePanel = document.getElementById('online-panel');
const roomInput = document.getElementById('room-input');
const createRoomBtn = document.getElementById('create-room-btn');
const joinRoomBtn = document.getElementById('join-room-btn');
const copyLinkBtn = document.getElementById('copy-link-btn');
const connectionStatus = document.getElementById('connection-status');

let isFlipped = false;

// Inizializzazione al caricamento della pagina
window.addEventListener('DOMContentLoaded', () => {
    injectCustomStyles();
    initBoard();
    renderBoard();
    updateStatus();
    setupEventListeners();
    checkUrlForRoom();
});

// Inietta gli stili CSS per il simbolo della Dama (stella a sei punte rossa)
function injectCustomStyles() {
    if (document.getElementById('gm-custom-styles')) return;
    const style = document.createElement('style');
    style.id = 'gm-custom-styles';
    style.textContent = `
        .piece {
            position: relative;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        .dama-star {
            width: 58%;
            height: 58%;
            pointer-events: none;
            filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.55));
        }
        .king-crown {
            width: 62%;
            height: 62%;
            pointer-events: none;
            filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.6));
        }
    `;
    document.head.appendChild(style);
}

// Controlla parametri URL (?room=...) e memoria locale
function checkUrlForRoom() {
    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room');
    const savedRoom = localStorage.getItem('gm_last_room');

    if (urlRoom) {
        const cleanCode = urlRoom.trim().toUpperCase();
        if (modeSelect) modeSelect.value = 'online';
        gameMode = 'online';
        if (onlinePanel) onlinePanel.style.display = 'block';
        if (roomInput) roomInput.value = cleanCode;
        localStorage.setItem('gm_last_room', cleanCode);
        joinOnlineRoom(cleanCode);
    } else if (savedRoom && roomInput) {
        roomInput.value = savedRoom;
    }
}

function setupEventListeners() {
    if (modeSelect) {
        modeSelect.addEventListener('change', (e) => {
            gameMode = e.target.value;
            if (onlinePanel) {
                onlinePanel.style.display = gameMode === 'online' ? 'block' : 'none';
            }
            if (difficultySelect) {
                difficultySelect.style.display = gameMode === 'ai' ? 'inline-block' : 'none';
            }
            if (gameMode !== 'online') {
                disconnectOnline();
                isFlipped = false;
            }
            resetGame();
        });
    }

    if (difficultySelect) {
        difficultySelect.addEventListener('change', (e) => {
            aiDifficulty = e.target.value;
            resetGame();
        });
    }

    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            if (gameMode === 'online' && conn && conn.open) {
                conn.send({ type: 'reset' });
            }
            resetGame();
        });
    }

    if (flipBtn) {
        flipBtn.addEventListener('click', () => {
            isFlipped = !isFlipped;
            renderBoard();
        });
    }

    if (createRoomBtn) {
        createRoomBtn.addEventListener('click', () => {
            const code = (roomInput && roomInput.value.trim().toUpperCase()) || generateRoomCode();
            if (roomInput) roomInput.value = code;
            localStorage.setItem('gm_last_room', code);
            updateUrlWithRoom(code);
            createOnlineRoom(code);
        });
    }

    if (joinRoomBtn) {
        joinRoomBtn.addEventListener('click', () => {
            const code = roomInput ? roomInput.value.trim().toUpperCase() : '';
            if (!code) {
                setConnectionStatus('Inserisci un codice stanza valido.', 'error');
                return;
            }
            localStorage.setItem('gm_last_room', code);
            updateUrlWithRoom(code);
            joinOnlineRoom(code);
        });
    }

    if (copyLinkBtn) {
        copyLinkBtn.addEventListener('click', () => {
            const code = roomInput ? roomInput.value.trim().toUpperCase() : roomCode;
            if (!code) return;
            const shareUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(code)}`;
            navigator.clipboard.writeText(shareUrl).then(() => {
                setConnectionStatus('Link copiato! Invialo al tuo avversario.', 'ok');
            }).catch(() => {
                setConnectionStatus(`Link: ${shareUrl}`, 'ok');
            });
        });
    }
}

function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let res = '';
    for (let i = 0; i < 6; i++) {
        res += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return res;
}

function updateUrlWithRoom(code) {
    const newUrl = `${window.location.pathname}?room=${encodeURIComponent(code)}`;
    window.history.replaceState({ room: code }, '', newUrl);
}

function setConnectionStatus(msg, type = 'info') {
    if (!connectionStatus) return;
    connectionStatus.textContent = msg;
    connectionStatus.dataset.status = type;
}

// --- GESTIONE MULTIPLAYER ONLINE (PeerJS) ---

function disconnectOnline() {
    if (conn) {
        try { conn.close(); } catch (_) {}
        conn = null;
    }
    if (peer) {
        try { peer.destroy(); } catch (_) {}
        peer = null;
    }
    myOnlineColor = null;
    isHost = false;
}

function createOnlineRoom(code) {
    disconnectOnline();
    if (typeof Peer === 'undefined') {
        setConnectionStatus('Libreria PeerJS non caricata.', 'error');
        return;
    }

    roomCode = code;
    isHost = true;
    myOnlineColor = PLAYER_WHITE;
    isFlipped = false;
    setConnectionStatus(`Creazione stanza ${code}...`, 'info');

    peer = new Peer(`GM-${code}`);

    peer.on('open', () => {
        setConnectionStatus(`Stanza ${code} pronta. In attesa dell'avversario (tu sei il Bianco)...`, 'info');
        resetGame();
    });

    peer.on('connection', (connection) => {
        if (conn && conn.open) {
            connection.close();
            return;
        }
        conn = connection;
        setupConnectionHandlers();
        setConnectionStatus(`Avversario connesso alla stanza ${code}! Partita avviata.`, 'ok');
    });

    peer.on('error', (err) => {
        if (err.type === 'unavailable-id') {
            setConnectionStatus(`Codice ${code} già in uso. Provo a unirmi...`, 'info');
            joinOnlineRoom(code);
        } else {
            setConnectionStatus(`Errore di rete: ${err.type}`, 'error');
        }
    });
}

function joinOnlineRoom(code) {
    disconnectOnline();
    if (typeof Peer === 'undefined') {
        setConnectionStatus('Libreria PeerJS non caricata.', 'error');
        return;
    }

    roomCode = code;
    isHost = false;
    myOnlineColor = PLAYER_BLACK;
    isFlipped = true; // Il Nero vede il tavoliere dal proprio lato
    setConnectionStatus(`Connessione alla stanza ${code}...`, 'info');

    peer = new Peer();

    peer.on('open', () => {
        conn = peer.connect(`GM-${code}`, { reliable: true });
        setupConnectionHandlers();
    });

    peer.on('error', (err) => {
        setConnectionStatus(`Impossibile unirsi a ${code}: ${err.type}`, 'error');
    });
}

function setupConnectionHandlers() {
    if (!conn) return;

    conn.on('open', () => {
        setConnectionStatus(
            `Connesso a ${roomCode} (${myOnlineColor === PLAYER_WHITE ? 'Bianco' : 'Nero'}).`,
            'ok'
        );
        resetGame();
        if (isHost) {
            conn.send({
                type: 'sync',
                board,
                turn,
                gameOver
            });
        }
    });

    conn.on('data', (data) => {
        if (!data || typeof data !== 'object') return;
        if (data.type === 'move') {
            applyMove(data.move, false);
        } else if (data.type === 'reset') {
            resetGame();
        } else if (data.type === 'sync') {
            board = data.board;
            turn = data.turn;
            gameOver = data.gameOver;
            selectedSquare = null;
            validMoves = [];
            multiCapturePiece = null;
            renderBoard();
            updateStatus();
        }
    });

    conn.on('close', () => {
        setConnectionStatus('Connessione con l\'avversario interrotta.', 'error');
    });
}

// --- INIZIALIZZAZIONE TAVOLIERE (10x10 GRANDE MAESTRO) ---

function initBoard() {
    board = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));

    // Posizionamento pezzi Neri (righe 0..3) e Bianchi (righe 6..9) sulle caselle scure
    for (let r = 0; r < BOARD_SIZE; r++) {
        for (let c = 0; c < BOARD_SIZE; c++) {
            if ((r + c) % 2 === 1) {
                if (r < 4) {
                    // Riga 0 centrale: Re Nero; le altre sono pedine normali
                    const isKingPos = (r === 0 && c === 5);
                    board[r][c] = {
                        color: PLAYER_BLACK,
                        type: isKingPos ? PIECE_KING : PIECE_NORMAL
                    };
                } else if (r > 5) {
                    // Riga 9 centrale: Re Bianco; le altre sono pedine normali
                    const isKingPos = (r === 9 && c === 4);
                    board[r][c] = {
                        color: PLAYER_WHITE,
                        type: isKingPos ? PIECE_KING : PIECE_NORMAL
                    };
                }
            }
        }
    }

    turn = PLAYER_WHITE;
    selectedSquare = null;
    validMoves = [];
    gameOver = false;
    multiCapturePiece = null;
}

function resetGame() {
    initBoard();
    renderBoard();
    updateStatus();
}

// --- RENDERING GRAFICO DEL TAVOLIERE E DEI PEZZI ---

function renderBoard() {
    if (!boardEl) return;
    boardEl.innerHTML = '';

    for (let i = 0; i < BOARD_SIZE; i++) {
        for (let j = 0; j < BOARD_SIZE; j++) {
            const r = isFlipped ? BOARD_SIZE - 1 - i : i;
            const c = isFlipped ? BOARD_SIZE - 1 - j : j;

            const sq = document.createElement('div');
            sq.classList.add('square');
            const isDark = (r + c) % 2 === 1;
            sq.classList.add(isDark ? 'dark' : 'light');
            sq.dataset.row = r;
            sq.dataset.col = c;

            if (selectedSquare && selectedSquare.r === r && selectedSquare.c === c) {
                sq.classList.add('selected');
            }

            const moveHere = validMoves.find(m => m.to.r === r && m.to.c === c);
            if (moveHere) {
                sq.classList.add('valid-move');
                if (moveHere.captures && moveHere.captures.length > 0) {
                    sq.classList.add('capture-move');
                }
            }

            const piece = board[r][c];
            if (piece) {
                const pieceEl = createPieceElement(piece);
                sq.appendChild(pieceEl);
            }

            sq.addEventListener('click', () => handleSquareClick(r, c));
            boardEl.appendChild(sq);
        }
    }
}

// Crea l'elemento grafico del pezzo:
// - Pedina semplice: disco liscio del colore del giocatore
// - Dama: disco con stella a sei punte rossa al centro
// - Re: disco con corona dorata
function createPieceElement(piece) {
    const el = document.createElement('div');
    el.classList.add('piece', piece.color === PLAYER_WHITE ? 'white' : 'black');

    if (piece.type === PIECE_DAMA) {
        el.classList.add('dama');
        el.title = piece.color === PLAYER_WHITE ? 'Dama Bianca' : 'Dama Nera';
        // Stella a sei punte rossa (esagramma / stella a 6 punte piena)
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
    } else if (piece.type === PIECE_KING) {
        el.classList.add('king');
        el.title = piece.color === PLAYER_WHITE ? 'Re Bianco' : 'Re Nero';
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
        el.title = piece.color === PLAYER_WHITE ? 'Pedina Bianca' : 'Pedina Nera';
    }

    return el;
}

// --- INTERAZIONE E REGOLE DI MOVIMENTO ---

function handleSquareClick(r, c) {
    if (gameOver) return;

    // Controllo turno in modalità Online o contro IA
    if (gameMode === 'online') {
        if (!conn || !conn.open) return;
        if (turn !== myOnlineColor) return;
    } else if (gameMode === 'ai') {
        if (turn === aiColor) return;
    }

    // Se è stato cliccato un bersaglio valido, esegui la mossa
    const chosenMove = validMoves.find(m => m.to.r === r && m.to.c === c);
    if (chosenMove) {
        applyMove(chosenMove, true);
        return;
    }

    // Altrimenti seleziona un pezzo proprio
    const piece = board[r][c];
    if (!piece || piece.color !== turn) {
        if (!multiCapturePiece) {
            selectedSquare = null;
            validMoves = [];
            renderBoard();
        }
        return;
    }

    // Se è in corso una cattura multipla, si può muovere solo quel pezzo
    if (multiCapturePiece && (multiCapturePiece.r !== r || multiCapturePiece.c !== c)) {
        return;
    }

    const allLegalMoves = getAllLegalMoves(turn);
    const pieceMoves = allLegalMoves.filter(m => m.from.r === r && m.from.c === c);

    selectedSquare = { r, c };
    validMoves = pieceMoves;
    renderBoard();
}

function applyMove(move, broadcast = true) {
    const piece = board[move.from.r][move.from.c];
    if (!piece) return;

    board[move.from.r][move.from.c] = null;
    board[move.to.r][move.to.c] = piece;

    // Rimuovi eventuali pezzi catturati
    if (move.captures && move.captures.length > 0) {
        for (const cap of move.captures) {
            board[cap.r][cap.c] = null;
        }
    }

    // Promozione a Dama se una pedina semplice raggiunge l'ultima traversa avversaria
    let promoted = false;
    if (piece.type === PIECE_NORMAL) {
        if ((piece.color === PLAYER_WHITE && move.to.r === 0) ||
            (piece.color === PLAYER_BLACK && move.to.r === BOARD_SIZE - 1)) {
            piece.type = PIECE_DAMA;
            promoted = true;
        }
    }

    if (broadcast && gameMode === 'online' && conn && conn.open) {
        conn.send({ type: 'move', move });
    }

    // Verifica catture multiple successive (se non appena promossa)
    if (move.captures && move.captures.length > 0 && !promoted) {
        const furtherCaptures = getPieceCaptures(move.to.r, move.to.c, piece);
        if (furtherCaptures.length > 0) {
            multiCapturePiece = { r: move.to.r, c: move.to.c };
            selectedSquare = { r: move.to.r, c: move.to.c };
            validMoves = furtherCaptures;
            renderBoard();
            updateStatus('Cattura multipla obbligatoria!');
            return;
        }
    }

    // Fine turno
    multiCapturePiece = null;
    selectedSquare = null;
    validMoves = [];
    turn = turn === PLAYER_WHITE ? PLAYER_BLACK : PLAYER_WHITE;

    // Controllo vittoria / fine partita
    const nextMoves = getAllLegalMoves(turn);
    const kingAlive = hasKing(turn);
    if (!kingAlive || nextMoves.length === 0) {
        gameOver = true;
        const winner = turn === PLAYER_WHITE ? 'Nero' : 'Bianco';
        renderBoard();
        updateStatus(`Partita terminata! Vince il ${winner}.`);
        return;
    }

    renderBoard();
    updateStatus();

    // Turno dell'IA se attivo
    if (gameMode === 'ai' && turn === aiColor && !gameOver) {
        setTimeout(makeAiMove, 350);
    }
}

function hasKing(color) {
    for (let r = 0; r < BOARD_SIZE; r++) {
        for (let c = 0; c < BOARD_SIZE; c++) {
            const p = board[r][c];
            if (p && p.color === color && p.type === PIECE_KING) {
                return true;
            }
        }
    }
    return false;
}

// --- GENERAZIONE MOSSE E CATTURE ---

function getAllLegalMoves(color) {
    let captures = [];
    let quietMoves = [];

    for (let r = 0; r < BOARD_SIZE; r++) {
        for (let c = 0; c < BOARD_SIZE; c++) {
            const p = board[r][c];
            if (p && p.color === color) {
                const pCaps = getPieceCaptures(r, c, p);
                if (pCaps.length > 0) {
                    captures.push(...pCaps);
                } else if (captures.length === 0) {
                    quietMoves.push(...getPieceQuietMoves(r, c, p));
                }
            }
        }
    }

    // Presa obbligatoria
    return captures.length > 0 ? captures : quietMoves;
}

function getPieceQuietMoves(r, c, piece) {
    const moves = [];
    const dirs = [
        [-1, -1], [-1, 1],
        [1, -1], [1, 1]
    ];

    if (piece.type === PIECE_NORMAL) {
        const forward = piece.color === PLAYER_WHITE ? -1 : 1;
        for (const dc of [-1, 1]) {
            const nr = r + forward;
            const nc = c + dc;
            if (isInside(nr, nc) && !board[nr][nc]) {
                moves.push({ from: { r, c }, to: { r: nr, c: nc }, captures: [] });
            }
        }
    } else if (piece.type === PIECE_KING) {
        for (const [dr, dc] of dirs) {
            const nr = r + dr;
            const nc = c + dc;
            if (isInside(nr, nc) && !board[nr][nc]) {
                moves.push({ from: { r, c }, to: { r: nr, c: nc }, captures: [] });
            }
        }
    } else if (piece.type === PIECE_DAMA) {
        // La Dama scorre lungo le diagonali
        for (const [dr, dc] of dirs) {
            let nr = r + dr;
            let nc = c + dc;
            while (isInside(nr, nc) && !board[nr][nc]) {
                moves.push({ from: { r, c }, to: { r: nr, c: nc }, captures: [] });
                nr += dr;
                nc += dc;
            }
        }
    }

    return moves;
}

function getPieceCaptures(r, c, piece) {
    const captures = [];
    const dirs = [
        [-1, -1], [-1, 1],
        [1, -1], [1, 1]
    ];

    if (piece.type === PIECE_NORMAL || piece.type === PIECE_KING) {
        for (const [dr, dc] of dirs) {
            const mr = r + dr;
            const mc = c + dc;
            const lr = r + 2 * dr;
            const lc = c + 2 * dc;
            if (isInside(lr, lc) && !board[lr][lc]) {
                const target = board[mr][mc];
                if (target && target.color !== piece.color) {
                    // Una pedina semplice non può catturare una Dama o un Re
                    if (piece.type === PIECE_NORMAL && target.type !== PIECE_NORMAL) {
                        continue;
                    }
                    captures.push({
                        from: { r, c },
                        to: { r: lr, c: lc },
                        captures: [{ r: mr, c: mc }]
                    });
                }
            }
        }
    } else if (piece.type === PIECE_DAMA) {
        // Cattura lunga della Dama lungo le diagonali
        for (const [dr, dc] of dirs) {
            let nr = r + dr;
            let nc = c + dc;
            let enemyPos = null;

            while (isInside(nr, nc)) {
                const cell = board[nr][nc];
                if (!cell) {
                    if (enemyPos) {
                        captures.push({
                            from: { r, c },
                            to: { r: nr, c: nc },
                            captures: [enemyPos]
                        });
                    }
                } else if (cell.color === piece.color) {
                    break;
                } else {
                    if (enemyPos) break; // Due pezzi consecutivi bloccano
                    enemyPos = { r: nr, c: nc };
                }
                nr += dr;
                nc += dc;
            }
        }
    }

    return captures;
}

function isInside(r, c) {
    return r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE;
}

// --- INTELLIGENZA ARTIFICIALE ---

function makeAiMove() {
    if (gameOver || turn !== aiColor) return;
    const moves = getAllLegalMoves(aiColor);
    if (moves.length === 0) return;

    let chosen = moves[Math.floor(Math.random() * moves.length)];

    if (aiDifficulty !== 'easy') {
        // Preferisce catture di Re o Dame e promozioni
        moves.sort((a, b) => scoreMove(b) - scoreMove(a));
        chosen = moves[0];
    }

    applyMove(chosen, false);
}

function scoreMove(move) {
    let score = 0;
    if (move.captures && move.captures.length > 0) {
        for (const cap of move.captures) {
            const target = board[cap.r][cap.c];
            if (target) {
                if (target.type === PIECE_KING) score += 100;
                else if (target.type === PIECE_DAMA) score += 15;
                else score += 5;
            }
        }
    }
    if (move.to.r === BOARD_SIZE - 1 || move.to.r === 0) {
        score += 8;
    }
    return score;
}

function updateStatus(customMsg = null) {
    if (!statusEl) return;
    if (customMsg) {
        statusEl.textContent = customMsg;
        return;
    }
    const turnName = turn === PLAYER_WHITE ? 'Bianco' : 'Nero';
    if (gameMode === 'online' && myOnlineColor) {
        const myTurn = turn === myOnlineColor;
        statusEl.textContent = myTurn
            ? `Tocca a te (${turnName})`
            : `Turno dell'avversario (${turnName})`;
    } else {
        statusEl.textContent = `Turno: ${turnName}`;
    }
}
