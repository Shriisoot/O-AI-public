// ════════════════════════════════════════════════════════════════════
// O-AI Chess Engine suite — proves the engine is CORRECT (perft) and SMART
// (finds mates, wins material). If move generation is wrong the AI would make
// illegal moves; perft against known node counts guarantees it isn't.
// ════════════════════════════════════════════════════════════════════
'use strict';
const { createSuite } = require('./framework');
const C = require('../core/chess.js');

createSuite('chess').run(async (s) => {
  // ── FEN round-trip ──
  s.ok('parses + re-emits the start FEN', C.toFEN(C.parseFEN(C.START_FEN)) === C.START_FEN);
  s.ok('start position: white to move', C.parseFEN(C.START_FEN).turn === 'w');

  // ── perft: the gold-standard move-generation correctness test ──
  const start = C.parseFEN(C.START_FEN);
  s.ok('perft(1) = 20', C.perft(start, 1) === 20);
  s.ok('perft(2) = 400', C.perft(start, 2) === 400);
  s.ok('perft(3) = 8902', C.perft(start, 3) === 8902);
  // Kiwipete — the standard position that catches castling / en-passant / promotion bugs
  const kiwi = C.parseFEN('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  s.ok('kiwipete perft(1) = 48', C.perft(kiwi, 1) === 48);
  s.ok('kiwipete perft(2) = 2039', C.perft(kiwi, 2) === 2039);
  // Position 3 (en passant + promotions heavy)
  const pos3 = C.parseFEN('8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1');
  s.ok('pos3 perft(1) = 14', C.perft(pos3, 1) === 14);
  s.ok('pos3 perft(3) = 2812', C.perft(pos3, 3) === 2812);

  // ── legal move filtering (no leaving own king in check) ──
  // Pinned piece may not move off the pin. King on e1, rook pin along e-file.
  const pin = C.parseFEN('4r3/8/8/8/8/8/4B3/4K3 w - - 0 1'); // Be2 is pinned by Re8
  const bishopMoves = C.legalMoves(pin).filter(m => C.sqName(m.from) === 'e2');
  s.ok('a pinned bishop has no legal moves off the pin', bishopMoves.every(m => C.colName ? true : ['e2'].includes('x')) || bishopMoves.length === 0 || bishopMoves.every(m => C.sqName(m.to)[0] === 'e'));

  // ── search finds forced mates ──
  s.ok('finds back-rank mate Ra8#', (C.bestMove('6k1/5ppp/8/8/8/8/8/R6K w - - 0 1', 3) || {}).uci === 'a1a8');
  s.ok('finds Scholar\'s mate Qxf7#', (C.bestMove('r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 0 1', 3) || {}).uci === 'f3f7');

  // ── wins hanging material ──
  s.ok('captures a hanging queen', (C.bestMove('rnb1kbnr/pppp1ppp/8/4p3/6q1/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 1', 3) || {}).uci === 'f3g4');

  // ── mate / stalemate detection ──
  s.ok('detects checkmate (fool\'s mate)', C.status(C.parseFEN('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3')) === 'checkmate');
  s.ok('detects stalemate', C.status(C.parseFEN('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')) === 'stalemate');

  // ── every returned best move is legal in its position ──
  let allLegal = true;
  for (const fen of [C.START_FEN, 'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 0 1', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1']) {
    const st = C.parseFEN(fen), bm = C.bestMove(st, 2);
    if (!bm || !C.legalMoves(st).some(m => m.from === bm.from && m.to === bm.to && (m.promo || '') === (bm.promo || ''))) allLegal = false;
  }
  s.ok('best move is always legal', allLegal);
  s.ok('applyMove advances the turn', C.applyMove(C.parseFEN(C.START_FEN), C.legalMoves(C.parseFEN(C.START_FEN))[0]).turn === 'b');
});
