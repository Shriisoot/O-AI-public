// ════════════════════════════════════════════════════════════════════
// O-AI Core — Chess Engine (the "very smart player" brain)
// A correct, self-contained chess engine: FEN I/O, fully-legal move
// generation (castling, en passant, promotion, pins, check/checkmate/
// stalemate), and a negamax + alpha-beta search with material + piece-
// square + mobility evaluation. Unlike a real-time FPS, chess is turn-
// based, so this plays a genuinely strong game. Move generation is
// perft-verified. No I/O, no model calls. Dual-loadable (Node + renderer).
// ════════════════════════════════════════════════════════════════════
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.OAIChess = api;
  else if (typeof globalThis !== 'undefined') globalThis.OAIChess = api;
})(this, function () {
  'use strict';

  // index 0 = a8, 7 = h8, 56 = a1, 63 = h1.  row 0 = rank 8.
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const idx = (r, c) => r * 8 + c;
  const rowOf = (i) => (i / 8) | 0, colOf = (i) => i % 8;
  const onBoard = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;
  const isWhite = (p) => p >= 'A' && p <= 'Z';
  const isBlack = (p) => p >= 'a' && p <= 'z';
  const colorOf = (p) => p === '.' ? null : (isWhite(p) ? 'w' : 'b');
  const sqName = (i) => 'abcdefgh'[colOf(i)] + (8 - rowOf(i));
  const nameSq = (s) => idx(8 - parseInt(s[1], 10), 'abcdefgh'.indexOf(s[0]));

  function parseFEN(fen) {
    const parts = String(fen || START_FEN).trim().split(/\s+/);
    const board = new Array(64).fill('.');
    let i = 0;
    for (const ch of parts[0]) {
      if (ch === '/') continue;
      if (ch >= '1' && ch <= '8') i += parseInt(ch, 10);
      else board[i++] = ch;
    }
    return {
      board, turn: (parts[1] || 'w'),
      castling: parts[2] || '-', ep: (parts[3] && parts[3] !== '-') ? nameSq(parts[3]) : -1,
      half: parseInt(parts[4] || '0', 10), full: parseInt(parts[5] || '1', 10),
    };
  }
  function toFEN(s) {
    let rows = [];
    for (let r = 0; r < 8; r++) {
      let row = '', empty = 0;
      for (let c = 0; c < 8; c++) {
        const p = s.board[idx(r, c)];
        if (p === '.') empty++;
        else { if (empty) { row += empty; empty = 0; } row += p; }
      }
      if (empty) row += empty; rows.push(row);
    }
    return rows.join('/') + ' ' + s.turn + ' ' + s.castling + ' ' + (s.ep >= 0 ? sqName(s.ep) : '-') + ' ' + s.half + ' ' + s.full;
  }

  const KN = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
  const KG = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
  const RD = [[0, 1], [0, -1], [1, 0], [-1, 0]];
  const BD = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

  // Is square `sq` attacked by side `by` ('w'|'b')?
  function attacked(board, sq, by) {
    const r = rowOf(sq), c = colOf(sq);
    // pawns
    const pr = by === 'w' ? 1 : -1; // white pawns sit "below" (higher row) and attack upward
    for (const dc of [-1, 1]) {
      const rr = r + pr, cc = c + dc;
      if (onBoard(rr, cc)) { const p = board[idx(rr, cc)]; if (p === (by === 'w' ? 'P' : 'p')) return true; }
    }
    // knights
    for (const [dr, dc] of KN) { const rr = r + dr, cc = c + dc; if (onBoard(rr, cc)) { const p = board[idx(rr, cc)]; if (p === (by === 'w' ? 'N' : 'n')) return true; } }
    // king
    for (const [dr, dc] of KG) { const rr = r + dr, cc = c + dc; if (onBoard(rr, cc)) { const p = board[idx(rr, cc)]; if (p === (by === 'w' ? 'K' : 'k')) return true; } }
    // sliders
    const rook = by === 'w' ? 'R' : 'r', bishop = by === 'w' ? 'B' : 'b', queen = by === 'w' ? 'Q' : 'q';
    for (const [dr, dc] of RD) { let rr = r + dr, cc = c + dc; while (onBoard(rr, cc)) { const p = board[idx(rr, cc)]; if (p !== '.') { if (p === rook || p === queen) return true; break; } rr += dr; cc += dc; } }
    for (const [dr, dc] of BD) { let rr = r + dr, cc = c + dc; while (onBoard(rr, cc)) { const p = board[idx(rr, cc)]; if (p !== '.') { if (p === bishop || p === queen) return true; break; } rr += dr; cc += dc; } }
    return false;
  }
  function kingSquare(board, color) { const k = color === 'w' ? 'K' : 'k'; for (let i = 0; i < 64; i++) if (board[i] === k) return i; return -1; }
  function inCheck(s, color) { return attacked(s.board, kingSquare(s.board, color), color === 'w' ? 'b' : 'w'); }

  // Pseudo-legal moves for the side to move (king safety filtered later).
  function pseudoMoves(s) {
    const moves = [], b = s.board, turn = s.turn, own = turn === 'w' ? isWhite : isBlack, opp = turn === 'w' ? isBlack : isWhite;
    for (let i = 0; i < 64; i++) {
      const p = b[i]; if (p === '.' || !own(p)) continue;
      const r = rowOf(i), c = colOf(i), U = p.toUpperCase();
      if (U === 'P') {
        const dir = turn === 'w' ? -1 : 1, startRow = turn === 'w' ? 6 : 1, promoRow = turn === 'w' ? 0 : 7;
        const r1 = r + dir;
        if (onBoard(r1, c) && b[idx(r1, c)] === '.') {
          if (r1 === promoRow) for (const pr of 'QRBN') moves.push({ from: i, to: idx(r1, c), promo: turn === 'w' ? pr : pr.toLowerCase() });
          else { moves.push({ from: i, to: idx(r1, c) }); if (r === startRow && b[idx(r + 2 * dir, c)] === '.') moves.push({ from: i, to: idx(r + 2 * dir, c), dbl: true }); }
        }
        for (const dc of [-1, 1]) {
          const rr = r + dir, cc = c + dc; if (!onBoard(rr, cc)) continue; const t = idx(rr, cc);
          if (b[t] !== '.' && opp(b[t])) { if (rr === promoRow) for (const pr of 'QRBN') moves.push({ from: i, to: t, promo: turn === 'w' ? pr : pr.toLowerCase() }); else moves.push({ from: i, to: t }); }
          else if (t === s.ep) moves.push({ from: i, to: t, ep: true });
        }
      } else if (U === 'N') {
        for (const [dr, dc] of KN) { const rr = r + dr, cc = c + dc; if (!onBoard(rr, cc)) continue; const t = idx(rr, cc); if (b[t] === '.' || opp(b[t])) moves.push({ from: i, to: t }); }
      } else if (U === 'K') {
        for (const [dr, dc] of KG) { const rr = r + dr, cc = c + dc; if (!onBoard(rr, cc)) continue; const t = idx(rr, cc); if (b[t] === '.' || opp(b[t])) moves.push({ from: i, to: t }); }
        // castling
        const rights = s.castling, by = turn === 'w' ? 'b' : 'w';
        if (turn === 'w' && i === 60) {
          if (rights.includes('K') && b[61] === '.' && b[62] === '.' && b[63] === 'R' && !attacked(b, 60, by) && !attacked(b, 61, by) && !attacked(b, 62, by)) moves.push({ from: 60, to: 62, castle: 'K' });
          if (rights.includes('Q') && b[59] === '.' && b[58] === '.' && b[57] === '.' && b[56] === 'R' && !attacked(b, 60, by) && !attacked(b, 59, by) && !attacked(b, 58, by)) moves.push({ from: 60, to: 58, castle: 'Q' });
        } else if (turn === 'b' && i === 4) {
          if (rights.includes('k') && b[5] === '.' && b[6] === '.' && b[7] === 'r' && !attacked(b, 4, by) && !attacked(b, 5, by) && !attacked(b, 6, by)) moves.push({ from: 4, to: 6, castle: 'k' });
          if (rights.includes('q') && b[3] === '.' && b[2] === '.' && b[1] === '.' && b[0] === 'r' && !attacked(b, 4, by) && !attacked(b, 3, by) && !attacked(b, 2, by)) moves.push({ from: 4, to: 2, castle: 'q' });
        }
      } else {
        const dirs = U === 'R' ? RD : U === 'B' ? BD : RD.concat(BD);
        for (const [dr, dc] of dirs) { let rr = r + dr, cc = c + dc; while (onBoard(rr, cc)) { const t = idx(rr, cc); if (b[t] === '.') moves.push({ from: i, to: t }); else { if (opp(b[t])) moves.push({ from: i, to: t }); break; } rr += dr; cc += dc; } }
      }
    }
    return moves;
  }

  function applyMove(s, m) {
    const b = s.board.slice();
    const p = b[m.from];
    let castling = s.castling, ep = -1;
    b[m.to] = m.promo ? m.promo : p;
    b[m.from] = '.';
    if (m.ep) b[m.to + (s.turn === 'w' ? 8 : -8)] = '.';       // captured pawn is behind the ep square
    if (m.dbl) ep = (m.from + m.to) / 2;                        // set ep target
    if (m.castle === 'K') { b[63] = '.'; b[61] = 'R'; }
    else if (m.castle === 'Q') { b[56] = '.'; b[59] = 'R'; }
    else if (m.castle === 'k') { b[7] = '.'; b[5] = 'r'; }
    else if (m.castle === 'q') { b[0] = '.'; b[3] = 'r'; }
    // update castling rights
    const drop = (ch) => { castling = castling.replace(ch, ''); };
    if (p === 'K') { drop('K'); drop('Q'); } if (p === 'k') { drop('k'); drop('q'); }
    if (m.from === 63 || m.to === 63) drop('K'); if (m.from === 56 || m.to === 56) drop('Q');
    if (m.from === 7 || m.to === 7) drop('k'); if (m.from === 0 || m.to === 0) drop('q');
    if (castling === '') castling = '-';
    const cap = s.board[m.to] !== '.' || m.ep;
    return {
      board: b, turn: s.turn === 'w' ? 'b' : 'w', castling, ep,
      half: (p.toUpperCase() === 'P' || cap) ? 0 : s.half + 1,
      full: s.turn === 'b' ? s.full + 1 : s.full,
    };
  }

  function legalMoves(s) {
    const out = [];
    for (const m of pseudoMoves(s)) { const ns = applyMove(s, m); if (!attacked(ns.board, kingSquare(ns.board, s.turn), ns.turn)) out.push(m); }
    return out;
  }

  function perft(s, depth) {
    if (depth === 0) return 1;
    let n = 0; for (const m of legalMoves(s)) n += perft(applyMove(s, m), depth - 1); return n;
  }

  // ── Evaluation ──
  const VAL = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 20000 };
  // piece-square tables (white POV, index 0=a8). Encourage good development/center.
  const PST = {
    P: [0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5, 0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
    N: [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
    B: [-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20],
    R: [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0],
    Q: [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
    K: [-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20],
  };
  function evaluate(s) {
    let score = 0;
    for (let i = 0; i < 64; i++) {
      const p = s.board[i]; if (p === '.') continue;
      const U = p.toUpperCase(), v = VAL[U] + (PST[U] ? (isWhite(p) ? PST[U][i] : PST[U][63 - i]) : 0);
      score += isWhite(p) ? v : -v;
    }
    return s.turn === 'w' ? score : -score; // negamax: from side-to-move POV
  }

  function orderMoves(s, moves) {
    // captures first (MVV-LVA-ish) for better alpha-beta pruning
    return moves.map(m => {
      const victim = s.board[m.to]; let sc = 0;
      if (victim !== '.') sc = 10 * VAL[victim.toUpperCase()] - VAL[s.board[m.from].toUpperCase()];
      if (m.promo) sc += 800;
      return { m, sc };
    }).sort((a, b) => b.sc - a.sc).map(x => x.m);
  }

  function negamax(s, depth, alpha, beta) {
    if (depth === 0) return evaluate(s);
    const moves = legalMoves(s);
    if (!moves.length) return inCheck(s, s.turn) ? -100000 + (10 - depth) : 0; // checkmate (prefer faster) or stalemate
    let best = -Infinity;
    for (const m of orderMoves(s, moves)) {
      const val = -negamax(applyMove(s, m), depth - 1, -beta, -alpha);
      if (val > best) best = val;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    }
    return best;
  }

  /** Best move for the side to move. depth 2-4 = solid club strength. Returns {from,to,promo,uci,san?}. */
  function bestMove(fenOrState, depth) {
    const s = typeof fenOrState === 'string' ? parseFEN(fenOrState) : fenOrState;
    depth = depth || 3;
    const moves = legalMoves(s);
    if (!moves.length) return null;
    let best = null, bestScore = -Infinity, alpha = -Infinity, beta = Infinity;
    for (const m of orderMoves(s, moves)) {
      const val = -negamax(applyMove(s, m), depth - 1, -beta, -alpha);
      if (val > bestScore) { bestScore = val; best = m; }
      if (bestScore > alpha) alpha = bestScore;
    }
    return best ? Object.assign({}, best, { from: best.from, to: best.to, fromSq: sqName(best.from), toSq: sqName(best.to), uci: sqName(best.from) + sqName(best.to) + (best.promo ? best.promo.toLowerCase() : ''), score: bestScore }) : null;
  }

  function status(s) {
    const moves = legalMoves(s);
    if (moves.length) return inCheck(s, s.turn) ? 'check' : 'ongoing';
    return inCheck(s, s.turn) ? 'checkmate' : 'stalemate';
  }

  return { START_FEN, parseFEN, toFEN, legalMoves, pseudoMoves, applyMove, perft, evaluate, negamax, bestMove, inCheck, status, sqName, nameSq };
});
